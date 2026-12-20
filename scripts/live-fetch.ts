import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assess, DEFAULT_PARAMS, istToEpoch, type LiveLegRecord } from '@fog/core';
import { DEFAULT_QUOTA_FILE, LiveProvider, recordToLegObservation, RailCoreClient } from '../services/backend/src/provider';

function loadEnvFile(envPath: string): void {
  let content: string;
  try {
    content = readFileSync(envPath, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function formatIst(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'n/a';
  return (
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms)) + ' IST'
  );
}

function usage(): never {
  console.error('Usage: npm run live:fetch -- <trainNo> <runDate YYYY-MM-DD> <stationCode>');
  console.error('Example: npm run live:fetch -- 12301 2026-12-19 CNB');
  process.exit(1);
}

function printSlimRecord(
  record: LiveLegRecord,
  estimatedArrivalMs: number | null,
  remainingCalls: number,
  cap: number,
): void {
  const scheduledIso = record.transfer.scheduled_arrival ?? record.transfer.scheduled_departure;
  const scheduledLabel = scheduledIso ? formatIst(Date.parse(scheduledIso)) : 'n/a';

  console.log(`Train:              ${record.train}`);
  console.log(`Run date:           ${record.runStartDate}`);
  console.log(`Status:             ${record.status}`);
  if (record.final) {
    console.log(`FINAL: arrived at ${formatIst(record.actualTime)}`);
  } else if (record.status === 'NOT_STARTED') {
    console.log('Note:               Train has NOT_STARTED yet.');
  }
  console.log(`Transfer station:   ${record.transfer.station_code} (day ${record.transfer.day}, seq ${record.transfer.sequence})`);
  console.log(`Scheduled time:     ${scheduledLabel}`);
  if (!record.final) {
    const estimatedLabel = estimatedArrivalMs !== null ? formatIst(estimatedArrivalMs) : 'n/a';
    console.log(`Our estimated time: ${estimatedLabel}`);
  }

  if (record.reported) {
    const repTime = record.reported.observedAt !== null ? formatIst(record.reported.observedAt) : 'n/a';
    const repDelay = record.reported.delayMin !== null ? `${record.reported.delayMin} min` : 'n/a';
    console.log(`Last reported:      ${record.reported.station_code} (delay ${repDelay}, at ${repTime})`);
  } else {
    console.log('Last reported:      none (no reported station upstream yet)');
  }

  console.log(`Freshness state:    ${record.top.freshness_state ?? 'unknown'}`);
  console.log(`Daily calls left: ${remainingCalls}/${cap}`);
}

async function main(): Promise<void> {
  loadEnvFile(resolve(process.cwd(), '.env'));

  const [trainArg, runDateArg, stationArg] = process.argv.slice(2);
  if (!trainArg || !runDateArg || !stationArg) usage();

  const train = trainArg.trim();
  const runDate = runDateArg.trim();
  const station = stationArg.trim().toUpperCase();

  if (!/^\d{3,6}$/.test(train)) {
    console.error(`Error: invalid train number "${train}" (expected 3-6 digits).`);
    process.exit(1);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(runDate)) {
    console.error(`Error: invalid run date "${runDate}" (expected YYYY-MM-DD).`);
    process.exit(1);
  }
  if (!/^[A-Z0-9]{2,10}$/.test(station)) {
    console.error(`Error: invalid station code "${station}".`);
    process.exit(1);
  }

  const apiKey = process.env.RAILCORE_API_KEY?.trim();
  if (!apiKey) {
    console.error('Error: RAILCORE_API_KEY is missing. Set it in .env or your environment.');
    process.exit(1);
  }

  const quotaFilePath = resolve(process.cwd(), process.env.RAILCORE_QUOTA_FILE ?? DEFAULT_QUOTA_FILE);
  const client = new RailCoreClient({ apiKey, quotaFilePath });
  const provider = new LiveProvider(client);
  const now = Date.now();
  const placeholderScheduled = istToEpoch(runDate, '12:00');

  const outcome = await provider.fetchLegOutcome(
    {
      legA: { train, station, schedTime: `${runDate}T12:00:00+05:30`, scheduled: placeholderScheduled },
      legB: { train, station, schedTime: `${runDate}T12:00:00+05:30`, scheduled: placeholderScheduled },
      runStartDateA: runDate,
    },
    'A',
    { bypassCache: true },
  );

  const usageInfo = client.getDailyUsage(now);
  const remaining = Math.max(0, usageInfo.cap - usageInfo.count);

  if (outcome.status !== 'ok') {
    if (outcome.status === 'not_on_route') {
      console.error(`Error: Train ${outcome.train} does not stop at or pass through ${outcome.station} (NOT_ON_ROUTE).`);
    } else if (outcome.status === 'date_mismatch') {
      console.error(`Error: ${outcome.message}`);
    } else if (outcome.status === 'quota_reached') {
      console.error('Error: live quota reached today.');
    } else {
      console.error(`Error: live fetch failed (${outcome.reason}).`);
    }
    console.error(`Daily calls left: ${remaining}/${usageInfo.cap}`);
    process.exit(1);
  }

  let estimatedArrivalMs: number | null = null;
  if (!outcome.record.final) {
    const converted = recordToLegObservation(outcome.record, 'arrival', placeholderScheduled, outcome.record.fetchedAt);
    const asmt = assess(
      converted.leg,
      { scheduled: converted.leg.scheduled + 60 * 60_000 },
      10,
      outcome.record.fetchedAt,
      DEFAULT_PARAMS,
    );
    estimatedArrivalMs = asmt.predictedArrival;
  }

  printSlimRecord(outcome.record, estimatedArrivalMs, remaining, usageInfo.cap);
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : 'Unexpected error';
  console.error(`Error: ${msg}`);
  process.exit(1);
});
