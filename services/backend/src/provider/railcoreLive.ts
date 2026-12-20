/**
 * RailCore live data -> the same Observation shape as the simulator and RailRadar (see railradar.ts).
 * The live-data router's RailCore adapter (liveRouter.ts, /dev/live and GET /live/{train}).
 * Live-mode trips use the separate RailCoreClient in railcore.ts.
 * Free plan (checked 20 Dec 2026): 500 requests/month, 100/day, 60/min, "evaluation and personal projects only";
 * commercial use needs a paid plan. Their terms forbid scraping/harvesting beyond what the API permits.
 * The key comes from RAILCORE_API_KEY (git-ignored .env locally). Never send it to the browser.
 * API reference: https://railcore.tech/docs (OpenAPI: /railcore-developer-api-v1.openapi.yaml)
 */
import type { Disruption, Observation } from '@fog/core';
import { isNum, ist, ms, type LiveObservation, type Side, type StationRow } from './railradar';

export const RAILCORE_BASE = 'https://ir.railcore.tech/v1';

// Only the fields we read.
export interface RCStop {
  sequence: number;
  station_code: string;
  station_name?: string;
  is_stopping?: boolean;
  is_diverted?: boolean;
  stop_type?: string;
  scheduled_arrival?: string;
  scheduled_departure?: string;
  eta?: string;
  etd?: string;
  actual_arrival?: string;
  actual_departure?: string;
  delay_arrival_minutes?: number;
  delay_departure_minutes?: number;
  timing_basis?: 'reported' | 'predicted' | 'estimated' | 'scheduled' | 'cancelled';
}

export interface RCLive {
  train_number: string;
  train_name?: string;
  journey_date?: string;
  status?: 'NOT_STARTED' | 'RUNNING' | 'AT_STATION' | 'COMPLETED' | 'CANCELLED' | 'DIVERTED' | 'UNKNOWN';
  current_station_code?: string;
  delay_minutes?: number;
  last_reported_at?: string;
  confidence?: 'high' | 'medium' | 'low';
  cancellation?: {
    status: 'NOT_CANCELLED' | 'PARTIALLY_CANCELLED' | 'CANCELLED';
    fully_cancelled?: boolean;
    message?: string;
    from_station_code?: string;
    to_station_code?: string;
  };
  freshness?: { state?: string; age_seconds?: number };
  stations: RCStop[];
}

/** Map RailCore's cancellation/diversion info to our three disruptions, for one transfer station. */
export function railCoreDisruption(live: RCLive, stops: RCStop[], tStop: RCStop | undefined, side: Side): Disruption | undefined {
  const c = live.cancellation;
  if (live.status === 'CANCELLED' || c?.status === 'CANCELLED' || c?.fully_cancelled) return 'CANCELLED';
  if (!tStop) return live.status === 'DIVERTED' ? 'SKIPS_STATION' : undefined;
  if (tStop.timing_basis === 'cancelled') return 'SKIPS_STATION';
  if (c?.status === 'PARTIALLY_CANCELLED') {
    const seq = (code?: string) => stops.find((s) => s.station_code === code)?.sequence;
    const f = seq(c.from_station_code);
    const t = seq(c.to_station_code);
    if (f !== undefined && t !== undefined) {
      // "The section between from and to does not run": the train still reaches `from` and leaves again from `to`.
      const ts = tStop.sequence;
      const blocked = side === 'arrival' ? f < ts && ts <= t : f <= ts && ts < t;
      if (blocked) return t === stops[stops.length - 1].sequence ? 'TERMINATED_SHORT' : 'SKIPS_STATION';
    }
  }
  return undefined;
}

/**
 * Pure: RailCore live payload -> LiveObservation.
 * - delayMin / observedAt: the live feed's report (delay_minutes at last_reported_at); otherwise the last stop
 *   with timing_basis 'reported'. 'predicted' and 'estimated' times are forecasts or interpolations and are not used.
 * - actual: a 'reported' time at the transfer station.
 */
export function railCoreToObservation(live: RCLive, transferStation: string, side: Side): LiveObservation {
  const transfer = transferStation.toUpperCase();
  const stops = [...live.stations].sort((a, b) => a.sequence - b.sequence);
  const tStop = stops.find((s) => s.station_code === transfer);
  const disruption = railCoreDisruption(live, stops, tStop, side);
  if (!tStop && !disruption) throw new Error(`Station ${transfer} is not on train ${live.train_number}'s route`);

  const obs: Observation = {};
  let reportStation: string | undefined;
  let reportKind: LiveObservation['reportKind'] = 'none';

  let lastRep: { stop: RCStop; t: number; delay: number } | undefined;
  for (const s of stops) {
    if (tStop && s.sequence > tStop.sequence) break;
    if (s.timing_basis !== 'reported') continue;
    const dep = ms(s.actual_departure);
    const arr = ms(s.actual_arrival);
    if (dep !== undefined && isNum(s.delay_departure_minutes)) lastRep = { stop: s, t: dep, delay: s.delay_departure_minutes };
    else if (arr !== undefined && isNum(s.delay_arrival_minutes)) lastRep = { stop: s, t: arr, delay: s.delay_arrival_minutes };
  }

  const feedAt = ms(live.last_reported_at);
  if (live.status !== 'NOT_STARTED' && feedAt !== undefined && isNum(live.delay_minutes) && (!lastRep || feedAt >= lastRep.t)) {
    obs.delayMin = live.delay_minutes;
    obs.observedAt = feedAt;
    reportStation = live.current_station_code;
    reportKind = 'feed';
  } else if (lastRep) {
    obs.delayMin = lastRep.delay;
    obs.observedAt = lastRep.t;
    reportStation = lastRep.stop.station_code;
    reportKind = 'station';
  }

  if (tStop?.timing_basis === 'reported') {
    const a = side === 'arrival' ? ms(tStop.actual_arrival) : ms(tStop.actual_departure);
    if (a !== undefined) obs.actual = a;
  }
  if (disruption) obs.disruption = disruption;

  const pick = (s: RCStop, dep: boolean) => ({
    sched: dep ? s.scheduled_departure ?? s.scheduled_arrival : s.scheduled_arrival ?? s.scheduled_departure,
    exp: dep ? s.etd ?? s.eta : s.eta ?? s.etd,
    delay: dep ? s.delay_departure_minutes ?? s.delay_arrival_minutes : s.delay_arrival_minutes ?? s.delay_departure_minutes,
  });
  const kindOf = (b?: RCStop['timing_basis']): StationRow['kind'] =>
    b === 'reported' ? 'observed' : b === 'predicted' || b === 'estimated' ? 'predicted' : 'none';

  const stations: StationRow[] = stops
    .filter((s) => (!tStop || s.sequence <= tStop.sequence) && (s.is_stopping ?? true))
    .map((s) => {
      const v = pick(s, s.station_code !== transfer || side === 'departure');
      const row: StationRow = { station: s.station_code, name: s.station_name, scheduled: ist(ms(v.sched)), actual: ist(ms(v.exp)), kind: v.exp ? kindOf(s.timing_basis) : 'none' };
      if (isNum(v.delay)) row.delayMin = v.delay;
      return row;
    });

  const t = tStop ? pick(tStop, side === 'departure') : undefined;
  const out: LiveObservation = {
    provider: 'railcore',
    train: live.train_number,
    trainName: live.train_name,
    runDate: live.journey_date,
    transferStation: transfer,
    side,
    observation: obs,
    scheduledAt: ms(t?.sched),
    readable: { observedAt: ist(obs.observedAt), actual: ist(obs.actual), scheduledAtTransfer: ist(ms(t?.sched)) },
    reportKind,
    trainStatus: live.status,
    trackingMode: live.freshness?.state,
    exceptions: live.cancellation && live.cancellation.status !== 'NOT_CANCELLED' ? [`${live.cancellation.status}: ${live.cancellation.message ?? ''}`] : [],
    stations,
  };
  if (reportStation) out.reportStation = reportStation;
  if (tStop && t && (tStop.timing_basis === 'predicted' || tStop.timing_basis === 'estimated')) {
    out.providerForecast = { time: ist(ms(t.exp)), delayMin: isNum(t.delay) ? t.delay : undefined };
  }
  return out;
}

export interface RCFetchResult {
  live: RCLive;
  quota: { monthRemaining?: number; dayRemaining?: number; minuteRemaining?: number };
}

/** One HTTP call to RailCore's live endpoint (counts as 1 request; failed requests are free). */
export async function fetchRailCoreLive(train: string, apiKey: string, date?: string, fetchImpl: typeof fetch = fetch): Promise<RCFetchResult> {
  if (!/^[0-9A-Za-z -]{3,12}$/.test(train)) throw new Error('Bad train number');
  if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Bad date, use YYYY-MM-DD');
  const q = date ? `?date=${date}` : '';
  const res = await fetchImpl(`${RAILCORE_BASE}/trains/${encodeURIComponent(train)}/live${q}`, {
    headers: { 'X-RailCore-Key': apiKey, accept: 'application/json' },
  });
  const num = (h: string) => {
    const v = res.headers.get(h);
    return v === null ? undefined : Number(v);
  };
  const quota = {
    monthRemaining: num('x-railcore-credits-remaining'),
    dayRemaining: num('x-railcore-ratelimit-day-remaining'),
    minuteRemaining: num('x-railcore-ratelimit-remaining'),
  };
  const body = (await res.json().catch(() => null)) as { success?: boolean; data?: RCLive; error?: { code?: string; message?: string } | string } | null;
  if (!res.ok || !body?.success || !body.data) {
    const e = body?.error;
    const msg = typeof e === 'string' ? e : e ? `${e.code ?? ''} ${e.message ?? ''}`.trim() : res.statusText;
    throw Object.assign(new Error(`RailCore ${res.status}: ${msg}`), { status: res.status });
  }
  return { live: body.data, quota };
}
