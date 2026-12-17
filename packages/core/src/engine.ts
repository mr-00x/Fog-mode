/**
 * FOG MODE: RISK ENGINE (source of truth for connection-risk logic)
 *
 * Pure, deterministic, dependency-free. No I/O, no Date.now(), no randomness: `now` is always an argument.
 * Runs in the Lambda checker AND in the browser (Scenario Lab what-if).
 * Time = epoch milliseconds (UTC). Durations = minutes unless the name ends in Ms.
 *
 * Model:
 *   Train 1 (feeder) must ARRIVE at the transfer station at least `transferMin` before Train 2 DEPARTS.
 *   Each event time is a Normal estimate:
 *     mean  = schedule + last reported delay + small "fog drift" for the distance still to run
 *     sigma = fog * sqrt(sigma0^2 + stalenessCoef^2 * minutesSinceLastUpdate + horizonCoef^2 * minutesStillToRun)
 *   Legs are independent, so slack ~ N(mu, sigmaA^2 + sigmaB^2) and P(connection holds) = Phi(mu / sigma).
 *   Stale or missing data widens sigma and can never produce SAFE on its own.
 *
 * Deliberate behaviours (do not "fix"):
 *   - Trains never depart early: Train 2's delay is floored at 0. Train 1 may arrive early.
 *   - A train that has not arrived/departed can never be predicted to do so in the past (clamped to `now`).
 *   - When mu < 0 (already looks missed), MORE uncertainty raises P slightly. That is honest uncertainty.
 *   - Worsening is applied immediately; improving needs a margin AND consecutive confirmations (no flapping).
 *   - MISSED, BROKEN and DONE are final.
 */

export type State = 'SAFE' | 'WATCH' | 'AT_RISK' | 'LIKELY_MISSED' | 'MISSED' | 'BROKEN' | 'DONE';
export type Quality = 'fresh' | 'stale' | 'blind' | 'none';
export type Disruption = 'CANCELLED' | 'SKIPS_STATION' | 'TERMINATED_SHORT';

export interface Params {
  sigma0: number; // base uncertainty in minutes, even with perfect data
  stalenessCoef: number; // sigma growth per sqrt(minute) since the last update
  horizonCoef: number; // sigma growth per sqrt(minute) still to run before the event
  driftPerMin: number; // expected extra delay per minute still to run (fog tends to make delays grow)
  fog: number; // global multiplier on drift and sigma (1 = normal, 1.5 = dense fog)
  freshMaxMin: number; // update age <= this => 'fresh'
  blindAfterMin: number; // update age > this => 'blind' (between => 'stale')
  staleCapMin: number; // staleness is capped at this many minutes
  noObsStaleMin: number; // a leg with no observation is treated as this stale
  safeMin: number; // P >= this => SAFE
  watchMin: number; // P >= this => WATCH
  riskMin: number; // P >= this => AT_RISK, else LIKELY_MISSED
  blindSafeMin: number; // with a blind/none leg, SAFE needs at least this P
  upgradeMargin: number; // to improve a state, P must exceed that state's floor by this much
  upgradeStreak: number; // ...for this many consecutive evaluations
}

export const DEFAULT_PARAMS: Params = {
  sigma0: 3,
  stalenessCoef: 1.2,
  horizonCoef: 0.5,
  driftPerMin: 0.02,
  fog: 1,
  freshMaxMin: 10,
  blindAfterMin: 30,
  staleCapMin: 240,
  noObsStaleMin: 120,
  safeMin: 0.85,
  watchMin: 0.6,
  riskMin: 0.25,
  blindSafeMin: 0.98,
  upgradeMargin: 0.05,
  upgradeStreak: 2,
};

export interface Leg {
  scheduled: number; // epoch ms: Train 1 = arrival at transfer station, Train 2 = departure from it
  delayMin?: number; // last reported delay in minutes (may be negative)
  observedAt?: number; // epoch ms when the SOURCE made that observation (not when we fetched it)
  actual?: number; // epoch ms the arrival/departure at the transfer station actually happened
  disruption?: Disruption;
}

export interface Assessment {
  raw: State; // state implied by this evaluation alone (before hysteresis)
  prob: number; // P(connection holds), 0..1
  slackMin: number; // expected spare minutes after the transfer time (negative = expected miss)
  sigmaMin: number; // combined uncertainty (minutes)
  sigmaA: number;
  sigmaB: number;
  predictedArrival: number; // epoch ms, Train 1 at the transfer station
  predictedDeparture: number; // epoch ms, Train 2 from the transfer station
  qualityA: Quality;
  qualityB: Quality;
  staleMinA: number;
  staleMinB: number;
  reasons: string[]; // short human-readable explanation for the UI and alerts
}

const MIN = 60_000;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

// Abramowitz & Stegun 7.1.26, max error ~1.5e-7
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-ax * ax);
  return sign * y;
}

/** Standard normal CDF. */
export function phi(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

export const IST_OFFSET_MIN = 330;

/** Convert an IST wall-clock time on a journey date (plus day offset for overnight trains) to epoch ms. Never use local Date getters on the server (Lambda runs in UTC). */
export function istToEpoch(date: string, hhmm: string, dayOffset = 0): number {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return Date.UTC(y, m - 1, d + dayOffset, hh, mm) - IST_OFFSET_MIN * MIN;
}

interface Proj {
  time: number; // predicted epoch ms
  sigma: number; // minutes
  staleMin: number;
  quality: Quality;
}

function classify(hasObs: boolean, staleMin: number, p: Params): Quality {
  if (!hasObs) return 'none';
  if (staleMin <= p.freshMaxMin) return 'fresh';
  if (staleMin <= p.blindAfterMin) return 'stale';
  return 'blind';
}

function fixed(time: number): Proj {
  return { time, sigma: 0, staleMin: 0, quality: 'fresh' };
}

function project(leg: Leg, now: number, isDeparture: boolean, p: Params): Proj {
  const has = leg.delayMin !== undefined && leg.observedAt !== undefined;
  const staleMin = has ? clamp((now - (leg.observedAt as number)) / MIN, 0, p.staleCapMin) : p.noObsStaleMin;
  const observed = has ? (leg.delayMin as number) : 0;
  const floor = (d: number): number => (isDeparture ? Math.max(0, d) : d);
  const minsLeft = Math.max(0, (leg.scheduled + floor(observed) * MIN - now) / MIN);
  const delay = floor(observed + p.driftPerMin * p.fog * minsLeft);
  const sigma =
    p.fog * Math.sqrt(p.sigma0 ** 2 + p.stalenessCoef ** 2 * staleMin + p.horizonCoef ** 2 * minsLeft);
  return {
    time: Math.max(leg.scheduled + delay * MIN, now),
    sigma,
    staleMin,
    quality: classify(has, staleMin, p),
  };
}

function make(raw: State, prob: number, slackMin: number, A: Proj, B: Proj, reasons: string[]): Assessment {
  return {
    raw,
    prob,
    slackMin,
    sigmaMin: Math.hypot(A.sigma, B.sigma),
    sigmaA: A.sigma,
    sigmaB: B.sigma,
    predictedArrival: A.time,
    predictedDeparture: B.time,
    qualityA: A.quality,
    qualityB: B.quality,
    staleMinA: A.staleMin,
    staleMinB: B.staleMin,
    reasons,
  };
}

const DISRUPTION_TEXT: Record<Disruption, string> = {
  CANCELLED: 'is cancelled',
  SKIPS_STATION: 'will not stop at the transfer station',
  TERMINATED_SHORT: 'terminates before the transfer station',
};

function describeQuality(name: string, q: Proj): string {
  return q.quality === 'none'
    ? `No live data for ${name} yet`
    : `Last update for ${name} was ${Math.round(q.staleMin)} min ago`;
}

/** Evaluate one trip at time `now`. Pure. */
export function assess(a: Leg, b: Leg, transferMin: number, now: number, p: Params = DEFAULT_PARAMS): Assessment {
  const A = a.actual !== undefined ? fixed(a.actual) : project(a, now, false, p);

  if (a.disruption || b.disruption) {
    const B = project(b, now, true, p);
    const why = a.disruption ? `Train 1 ${DISRUPTION_TEXT[a.disruption]}` : `Train 2 ${DISRUPTION_TEXT[b.disruption as Disruption]}`;
    return make('BROKEN', 0, 0, A, B, [why]);
  }

  if (b.actual !== undefined) {
    // Train 2 has already left. If Train 1 has not arrived by now, A.time >= now >= b.actual, so this is a miss.
    const B = fixed(b.actual);
    const slack = (B.time - A.time) / MIN - transferMin;
    return slack >= 0
      ? make('DONE', 1, slack, A, B, ['Train 2 has left and the connection was feasible'])
      : make('MISSED', 0, slack, A, B, ['Train 2 has left before Train 1 could connect']);
  }

  const B = project(b, now, true, p);
  const slackMin = (B.time - A.time) / MIN - transferMin;
  const sigma = Math.hypot(A.sigma, B.sigma);
  const prob = sigma < 1e-9 ? (slackMin >= 0 ? 1 : 0) : phi(slackMin / sigma);

  const reasons: string[] = [];
  const lateA = Math.round((A.time - a.scheduled) / MIN);
  const lateB = Math.round((B.time - b.scheduled) / MIN);
  reasons.push(lateA > 0 ? `Train 1 expected ${lateA} min late at the transfer station` : 'Train 1 expected on time');
  if (lateB > 0) reasons.push(`Train 2 expected ${lateB} min late`);
  reasons.push(`${Math.round((B.time - A.time) / MIN)} min between the trains, ${transferMin} min needed`);
  if (A.quality !== 'fresh') reasons.push(describeQuality('Train 1', A));
  if (B.quality !== 'fresh') reasons.push(describeQuality('Train 2', B));

  const blind = (q: Quality): boolean => q === 'blind' || q === 'none';
  let raw: State = prob >= p.safeMin ? 'SAFE' : prob >= p.watchMin ? 'WATCH' : prob >= p.riskMin ? 'AT_RISK' : 'LIKELY_MISSED';
  if (raw === 'SAFE' && (blind(A.quality) || blind(B.quality)) && prob < p.blindSafeMin) {
    raw = 'WATCH';
    reasons.push('Live data is too old to call this safe');
  }
  return make(raw, prob, slackMin, A, B, reasons);
}

export interface Memory {
  state: State;
  improveStreak: number;
}
export interface Transition {
  state: State; // state to persist
  improveStreak: number; // persist
  changed: boolean; // write an event
  worsened: boolean;
  improved: boolean;
  notify: boolean; // send an alert
}

export const SEVERITY: Record<State, number> = {
  DONE: 0,
  SAFE: 0,
  WATCH: 1,
  AT_RISK: 2,
  LIKELY_MISSED: 3,
  MISSED: 4,
  BROKEN: 4,
};
const FINAL: ReadonlySet<State> = new Set<State>(['DONE', 'MISSED', 'BROKEN']);

/** Apply hysteresis: worsen immediately, improve only with margin and consecutive confirmations. */
export function advance(prev: Memory | undefined, a: Assessment, p: Params = DEFAULT_PARAMS): Transition {
  const next = a.raw;
  const none = { changed: false, worsened: false, improved: false, notify: false };

  if (!prev) {
    return { state: next, improveStreak: 0, changed: true, worsened: SEVERITY[next] > 0, improved: false, notify: SEVERITY[next] >= 2 };
  }
  if (FINAL.has(prev.state)) return { state: prev.state, improveStreak: 0, ...none };
  if (FINAL.has(next)) {
    return {
      state: next,
      improveStreak: 0,
      changed: true,
      worsened: next !== 'DONE',
      improved: next === 'DONE',
      notify: next === 'MISSED' || next === 'BROKEN',
    };
  }

  const s0 = SEVERITY[prev.state];
  const s1 = SEVERITY[next];
  if (s1 > s0) return { state: next, improveStreak: 0, changed: true, worsened: true, improved: false, notify: true };
  if (s1 === s0) return { state: prev.state, improveStreak: 0, ...none };

  const floor = next === 'SAFE' ? p.safeMin : next === 'WATCH' ? p.watchMin : p.riskMin;
  const streak = a.prob >= floor + p.upgradeMargin ? prev.improveStreak + 1 : 0;
  if (streak >= p.upgradeStreak) {
    return { state: next, improveStreak: 0, changed: true, worsened: false, improved: true, notify: next === 'SAFE' };
  }
  return { state: prev.state, improveStreak: streak, ...none };
}

export interface Candidate {
  id: string; // e.g. "12002@2026-12-17"
  label: string; // e.g. "12002 Shatabdi"
  scheduledDeparture: number; // epoch ms from the transfer station
  delayMin?: number;
  observedAt?: number;
  disruption?: Disruption;
}
export interface Alternative {
  id: string;
  label: string;
  predictedDeparture: number;
  waitMin: number; // minutes between predicted arrival of Train 1 and this departure
  prob: number; // P(you can catch it)
  quality: Quality;
}

/** "Next service you could take": candidates catchable with at least minProb, earliest first. */
export function rankAlternatives(
  cands: Candidate[],
  a: Assessment,
  transferMin: number,
  now: number,
  p: Params = DEFAULT_PARAMS,
  opts: { minProb?: number; limit?: number } = {},
): Alternative[] {
  const minProb = opts.minProb ?? 0.6;
  const limit = opts.limit ?? 3;
  const out: Alternative[] = [];
  for (const c of cands) {
    if (c.disruption) continue;
    const proj = project({ scheduled: c.scheduledDeparture, delayMin: c.delayMin, observedAt: c.observedAt }, now, true, p);
    const slack = (proj.time - a.predictedArrival) / MIN - transferMin;
    const sigma = Math.hypot(a.sigmaA, proj.sigma);
    const prob = sigma < 1e-9 ? (slack >= 0 ? 1 : 0) : phi(slack / sigma);
    if (prob >= minProb) {
      out.push({
        id: c.id,
        label: c.label,
        predictedDeparture: proj.time,
        waitMin: Math.round((proj.time - a.predictedArrival) / MIN),
        prob,
        quality: proj.quality,
      });
    }
  }
  return out.sort((x, y) => x.predictedDeparture - y.predictedDeparture).slice(0, limit);
}
