/**
 * RailRadar live data -> the same Observation shape the simulator returns ({ delayMin, observedAt, actual?, disruption? }).
 *
 * Not wired into the checker or the deployed API: TrainProvider.observe() is synchronous and a live call is async,
 * so that needs an interface change (ask first, AGENTS.md). Today it backs the local dev route GET /dev/live/:train.
 *
 * Rules for the data (RailRadar terms, checked 19-20 Dec 2026): free tier 500 calls/month and 30/min, non-commercial,
 * no bulk redistribution. Look up what a trip needs; do not build a stored dataset without written permission.
 * The key comes from RAILRADAR_API_KEY (git-ignored .env locally). Never send it to the browser.
 */
import type { Disruption, Observation } from '@fog/core';

export const RAILRADAR_BASE = 'https://api.railradar.in';

// Only the fields we read. See https://railradar.in/docs/live-train-status
export interface RRStop {
  sequence: number;
  stationCode: string;
  stationName?: string;
  isHalt?: boolean;
  status?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
  actualArrival?: string;
  actualDeparture?: string;
  delayArrival?: number | null;
  delayDeparture?: number | null;
  provenance?: 'observed' | 'predicted';
  platform?: string;
}

export interface RRException {
  type: 'CANCELLED' | 'PARTIALLY_CANCELLED' | 'DIVERTED' | 'RESCHEDULED' | 'UNKNOWN';
  message: string;
  diverted?: { cancelledStationCodes?: string[]; skippedStations?: { code?: string; stationCode?: string }[] } | null;
  partiallyCancelled?: {
    changeType: 'SOURCE' | 'DESTINATION';
    originalStation?: { code?: string };
    newStation?: { code?: string };
  } | null;
}

export interface RRLive {
  trainNumber: string;
  trainName?: string;
  startDate?: string;
  lastUpdatedAt?: string | null;
  status?: 'running' | 'not-started' | 'completed' | 'cancelled';
  isLive?: boolean;
  trackingMode?: 'real-time' | 'simulated' | 'none';
  delayMinutes?: number | null;
  currentLocation?: { stationCode: string; status?: string; delayMinutes?: number | null } | null;
  exceptions?: RRException[] | null;
  route: RRStop[];
}

export type Side = 'arrival' | 'departure';

export interface StationRow {
  station: string;
  name?: string;
  scheduled?: string;
  actual?: string;
  delayMin?: number;
  kind: 'observed' | 'predicted' | 'none';
}

export interface LiveObservation {
  provider: 'railradar' | 'railcore' | 'datameet';
  train: string;
  trainName?: string;
  runDate?: string;
  transferStation: string;
  side: Side;
  /** What the engine gets: exactly the simulator's Observation shape (epoch ms UTC). */
  observation: Observation;
  /** Scheduled time at the transfer station (arrival or departure per `side`), epoch ms UTC: the engine's `scheduled`. */
  scheduledAt?: number;
  /** The same times as readable IST strings, for people. */
  readable: { observedAt?: string; actual?: string; scheduledAtTransfer?: string };
  /** Station the last real report came from (for engine v2's chain key `<station>><transfer>`). */
  reportStation?: string;
  /** gps: RailRadar real-time fix. feed: RailCore's live-feed report. station: last stop with a reported time. */
  reportKind: 'gps' | 'feed' | 'station' | 'none';
  trainStatus?: string;
  trackingMode?: string;
  /** The provider's own forecast for the transfer station. Shown for comparison only; the engine does not use it. */
  providerForecast?: { time?: string; delayMin?: number };
  exceptions: string[];
  /** Caveats about this answer, e.g. "timetable only, no live data". */
  warnings?: string[];
  /** Halts up to and including the transfer station: the per-station pattern (station, scheduled, actual, delay). */
  stations: StationRow[];
}

export const ms = (iso?: string | null): number | undefined => {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : undefined;
};

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function servedCodes(e: RRException): string[] {
  const d = e.diverted;
  if (!d) return [];
  return [...(d.cancelledStationCodes ?? []), ...(d.skippedStations ?? []).map((s) => s.code ?? s.stationCode ?? '')].filter(Boolean);
}

/** Map RailRadar's exceptions to our three disruptions, for one transfer station. */
export function disruptionFor(live: RRLive, transfer: string, side: Side): { disruption?: Disruption; notes: string[] } {
  const notes = (live.exceptions ?? []).map((e) => `${e.type}: ${e.message}`);
  if (live.status === 'cancelled') return { disruption: 'CANCELLED', notes };
  const seqOf = (code?: string) => live.route.find((s) => s.stationCode === code)?.sequence;
  const tSeq = seqOf(transfer);
  for (const e of live.exceptions ?? []) {
    if (e.type === 'CANCELLED') return { disruption: 'CANCELLED', notes };
    if (e.type === 'DIVERTED' && servedCodes(e).includes(transfer)) return { disruption: 'SKIPS_STATION', notes };
    if (e.type === 'PARTIALLY_CANCELLED' && e.partiallyCancelled && tSeq !== undefined) {
      const newSeq = seqOf(e.partiallyCancelled.newStation?.code);
      if (newSeq === undefined) continue;
      const pc = e.partiallyCancelled.changeType;
      // New destination before the transfer station: the feeder never gets there.
      if (pc === 'DESTINATION' && newSeq < tSeq) return { disruption: 'TERMINATED_SHORT', notes };
      // A new destination AT the transfer station still lets the feeder arrive, but the onward train can't leave from there.
      if (pc === 'DESTINATION' && newSeq === tSeq && side === 'departure') return { disruption: 'TERMINATED_SHORT', notes };
      // New source after the transfer station: the train does not call there.
      if (pc === 'SOURCE' && newSeq > tSeq) return { disruption: 'SKIPS_STATION', notes };
      if (pc === 'SOURCE' && newSeq === tSeq && side === 'arrival') return { disruption: 'SKIPS_STATION', notes };
    }
  }
  return { notes };
}

const IST = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
});
export const ist = (t?: number) => (t === undefined ? undefined : `${IST.format(t)} IST`);

/**
 * Pure: RailRadar live payload -> LiveObservation.
 *
 * - delayMin / observedAt: the latest REAL report. A real-time GPS fix (trackingMode 'real-time') uses
 *   currentLocation.delayMinutes at lastUpdatedAt; otherwise the last stop whose times are 'observed'.
 *   RailRadar's 'predicted' times and 'simulated' tracking are forecasts, not reports, so they are never used:
 *   forecasting is the engine's job.
 * - actual: the transfer station's observed arrival (side 'arrival') or departure (side 'departure').
 * - disruption: from status and exceptions (see disruptionFor).
 */
export function railRadarToObservation(live: RRLive, transferStation: string, side: Side): LiveObservation {
  const transfer = transferStation.toUpperCase();
  const route = [...live.route].sort((a, b) => a.sequence - b.sequence);
  const tStop = route.find((s) => s.stationCode === transfer);
  if (!tStop) throw new Error(`Station ${transfer} is not on train ${live.trainNumber}'s route`);

  const obs: Observation = {};
  let reportStation: string | undefined;
  let reportKind: LiveObservation['reportKind'] = 'none';

  // Last stop with observed times, up to the transfer station.
  let lastObs: { stop: RRStop; t: number; delay: number } | undefined;
  for (const s of route) {
    if (s.sequence > tStop.sequence) break;
    if (s.provenance !== 'observed') continue;
    const dep = ms(s.actualDeparture);
    const arr = ms(s.actualArrival);
    if (dep !== undefined && isNum(s.delayDeparture)) lastObs = { stop: s, t: dep, delay: s.delayDeparture };
    else if (arr !== undefined && isNum(s.delayArrival)) lastObs = { stop: s, t: arr, delay: s.delayArrival };
  }

  const gpsAt = ms(live.lastUpdatedAt);
  const gpsDelay = live.currentLocation?.delayMinutes ?? live.delayMinutes;
  if (live.trackingMode === 'real-time' && gpsAt !== undefined && isNum(gpsDelay) && (!lastObs || gpsAt >= lastObs.t)) {
    obs.delayMin = gpsDelay;
    obs.observedAt = gpsAt;
    reportStation = live.currentLocation?.stationCode;
    reportKind = 'gps';
  } else if (lastObs) {
    obs.delayMin = lastObs.delay;
    obs.observedAt = lastObs.t;
    reportStation = lastObs.stop.stationCode;
    reportKind = 'station';
  }

  if (tStop.provenance === 'observed') {
    const a = side === 'arrival' ? ms(tStop.actualArrival) : ms(tStop.actualDeparture);
    if (a !== undefined) obs.actual = a;
  }

  const { disruption, notes } = disruptionFor(live, transfer, side);
  if (disruption) obs.disruption = disruption;

  const schedT = side === 'arrival' ? tStop.scheduledArrival ?? tStop.scheduledDeparture : tStop.scheduledDeparture ?? tStop.scheduledArrival;
  const fcT = side === 'arrival' ? tStop.actualArrival : tStop.actualDeparture;
  const fcD = side === 'arrival' ? tStop.delayArrival : tStop.delayDeparture;

  const stations: StationRow[] = route
    .filter((s) => s.sequence <= tStop.sequence && (s.isHalt ?? true))
    .map((s) => {
      const useDep = s.stationCode !== transfer || side === 'departure';
      const sched = useDep ? s.scheduledDeparture ?? s.scheduledArrival : s.scheduledArrival ?? s.scheduledDeparture;
      const act = useDep ? s.actualDeparture ?? s.actualArrival : s.actualArrival ?? s.actualDeparture;
      const d = useDep ? s.delayDeparture ?? s.delayArrival : s.delayArrival ?? s.delayDeparture;
      const row: StationRow = { station: s.stationCode, name: s.stationName, scheduled: ist(ms(sched)), actual: ist(ms(act)), kind: act ? s.provenance ?? 'none' : 'none' };
      if (isNum(d)) row.delayMin = d;
      return row;
    });

  const out: LiveObservation = {
    provider: 'railradar',
    train: live.trainNumber,
    trainName: live.trainName,
    runDate: live.startDate,
    transferStation: transfer,
    side,
    observation: obs,
    scheduledAt: ms(schedT),
    readable: { observedAt: ist(obs.observedAt), actual: ist(obs.actual), scheduledAtTransfer: ist(ms(schedT)) },
    reportKind,
    trainStatus: live.status,
    trackingMode: live.trackingMode,
    exceptions: notes,
    stations,
  };
  if (reportStation) out.reportStation = reportStation;
  if (tStop.provenance === 'predicted') out.providerForecast = { time: ist(ms(fcT)), delayMin: isNum(fcD) ? fcD : undefined };
  return out;
}

export interface FetchResult {
  live: RRLive;
  quota: { monthRemaining?: number; minuteRemaining?: number };
}

/** One HTTP call to RailRadar's live endpoint. Throws with the API's error code on failure. */
export async function fetchRailRadarLive(train: string, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<FetchResult> {
  if (!/^[0-9A-Za-z -]{3,12}$/.test(train)) throw new Error('Bad train number');
  const res = await fetchImpl(`${RAILRADAR_BASE}/v1/trains/${encodeURIComponent(train)}/live`, {
    headers: { 'X-Api-Key': apiKey, accept: 'application/json' },
  });
  const num = (h: string) => {
    const v = res.headers.get(h);
    return v === null ? undefined : Number(v);
  };
  const quota = { monthRemaining: num('x-ratelimit-remaining-month'), minuteRemaining: num('x-ratelimit-remaining-min') };
  const body = (await res.json().catch(() => null)) as { success?: boolean; data?: RRLive; error?: unknown } | null;
  if (!res.ok || !body?.success || !body.data) {
    const err = body?.error;
    const msg = typeof err === 'string' ? err : err && typeof err === 'object' ? JSON.stringify(err) : res.statusText;
    throw Object.assign(new Error(`RailRadar ${res.status}: ${msg}`), { status: res.status });
  }
  return { live: body.data, quota };
}
