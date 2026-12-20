/**
 * FOG MODE: RISK ENGINE v2 (fitted parameters). NOT USED BY THE LIVE SYSTEM YET.
 *
 * v1 (`engine.ts`) stays the source of truth for the checker, API and UI. v2 is an additive module
 * with the same assess() shape, so the two can be compared and later switched behind a flag.
 * Background, data and backtest: ENGINE_V2.md, MODEL_PLAN.md section 3 and MODEL_V2_BRIEF.md.
 *
 * Model, per leg, from the last report (delay x, made at observedAt). Δ = minutes from that report
 * to the event (arrival/departure at the transfer station):
 *   mean  = intercept + delayCoef·x + deltaCoef·fog·Δ        (floored at min(0, x); departures at 0)
 *   sigma = fog · e^logScale · Δ^deltaExp · (1 + max(0, x))^delayExp
 * Local chain correction (report station > transfer station), partial pooling, when Δ ≥ localMinDeltaMin
 * (0 in the shipped params: chosen on the 2024-25 validation winter, so local corrections always apply):
 *   mean  += offset·sigma
 *   sigma *= √(scale² + (1 − λ)·τ²)
 * Otherwise (unknown chain or below the threshold): sigma *= √(1 + (1 − λ)·τ²), with λ = 0 for unknown chains.
 * No report: feeder gets the historical prior (quantile-matched centre and sd); onward train is assumed on time.
 * Connection: slack ~ N(μB − μA − transfer, σA² + σB² − 2ρσAσB), P(holds) = Φ(slack/σ).
 * fog (default 1) is NOT fitted: it scales drift and sigma like v1 so the trip's fog setting still has an effect,
 * and paramSource says "not fitted" whenever it is not 1.
 *
 * Fitted on winters 2021-22..2024-25 for trains through Kanpur Central (CNB); tested on 2025-26.
 * Outside that corridor and season these values are an extrapolation. paramSource only flags it partly:
 * unknown chains show "global", and only Δ beyond the fitted range is marked explicitly.
 * Not fitted yet: a per-train no-data prior, ρ (0 until fitted from real two-train pairs), fog.
 */

import {
  DEFAULT_PARAMS,
  phi,
  type Alternative,
  type Assessment,
  type Candidate,
  type Disruption,
  type Leg,
  type Params,
  type Quality,
  type State,
} from './engine';
import fitted from './paramsV2.json';

const MIN = 60_000;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export interface ChainParamsV2 {
  n: number; // training runs for this chain
  lambda: number; // weight on the local correction, 0..1 (partial pooling)
  offset: number; // local mean correction, already multiplied by lambda, in units of sigma
  scale: number; // local sigma multiplier, already shrunk toward 1
}

export interface ParamsV2 {
  version: string;
  mean: { intercept: number; delayCoef: number; deltaCoef: number };
  sigma: { logScale: number; deltaExp: number; delayExp: number };
  deltaRangeMin: [number, number]; // Δ range seen in the fit; Δ is clamped to it and flagged outside it
  tau: number; // how much chains differ from global, in units of sigma
  localMinDeltaMin: number; // local corrections only at or beyond this horizon (min); shipped value chosen on a validation winter
  noData: { mean: number; sd: number }; // historical delay at the transfer station (quantile-matched), used when the feeder has no report
  fog: number; // trip fog multiplier as in v1 (1 = as fitted on winter data). NOT fitted: scales drift and sigma like v1
  chains: Record<string, ChainParamsV2>; // key: `${reportStation}>${transferStation}`, e.g. "ALJN>CNB"
  rho: number; // correlation between the two legs' errors; 0 until fitted from real two-train pairs
  states: Pick<Params, 'freshMaxMin' | 'blindAfterMin' | 'staleCapMin' | 'noObsStaleMin' | 'safeMin' | 'watchMin' | 'riskMin' | 'blindSafeMin'>;
}

export const DEFAULT_PARAMS_V2: ParamsV2 = {
  version: fitted.version,
  mean: fitted.mean,
  sigma: fitted.sigma,
  deltaRangeMin: [fitted.deltaRangeMin[0], fitted.deltaRangeMin[1]],
  tau: fitted.tau,
  localMinDeltaMin: fitted.localMinDeltaMin,
  noData: { mean: fitted.noData.mean, sd: fitted.noData.sd },
  fog: 1,
  chains: fitted.chains as Record<string, ChainParamsV2>,
  rho: 0,
  states: {
    freshMaxMin: DEFAULT_PARAMS.freshMaxMin,
    blindAfterMin: DEFAULT_PARAMS.blindAfterMin,
    staleCapMin: DEFAULT_PARAMS.staleCapMin,
    noObsStaleMin: DEFAULT_PARAMS.noObsStaleMin,
    safeMin: DEFAULT_PARAMS.safeMin,
    watchMin: DEFAULT_PARAMS.watchMin,
    riskMin: DEFAULT_PARAMS.riskMin,
    blindSafeMin: DEFAULT_PARAMS.blindSafeMin,
  },
};

/** A v1 leg plus the station the last report came from, for the local chain lookup. */
export type LegV2 = Leg & { chain?: string };

/** Chain key used in ParamsV2.chains, e.g. chainKey('ALJN', 'CNB') === 'ALJN>CNB'. */
export function chainKey(reportStation: string, transferStation: string): string {
  return `${reportStation.trim().toUpperCase()}>${transferStation.trim().toUpperCase()}`;
}

export interface AssessmentV2 extends Assessment {
  model: 'v2';
  paramsVersion: string;
  paramSourceA: string; // e.g. "local ALJN>CNB (λ=0.99)", "global", "history (no live report)"
  paramSourceB: string;
}

interface ProjV2 {
  time: number;
  sigma: number;
  staleMin: number;
  quality: Quality;
  source: string;
}

function classifyV2(hasObs: boolean, staleMin: number, p: ParamsV2): Quality {
  if (!hasObs) return 'none';
  if (staleMin <= p.states.freshMaxMin) return 'fresh';
  if (staleMin <= p.states.blindAfterMin) return 'stale';
  return 'blind';
}

/** Predicted delay distribution for one leg at the transfer station. Pure. */
export function projectV2(leg: LegV2, now: number, isDeparture: boolean, p: ParamsV2 = DEFAULT_PARAMS_V2): ProjV2 {
  const has = leg.delayMin !== undefined && leg.observedAt !== undefined;
  const floorDep = (d: number): number => (isDeparture ? Math.max(0, d) : d);

  if (!has) {
    // Feeder (arrival): historical prior. Onward train (departure): assume on time. A later onward train would
    // add slack and make the connection look safer than we know it is, so that side gets no benefit of the doubt.
    const delay = isDeparture ? 0 : p.noData.mean;
    return {
      time: Math.max(leg.scheduled + delay * MIN, now),
      sigma: p.noData.sd * p.fog,
      staleMin: p.states.noObsStaleMin,
      quality: 'none',
      source: (isDeparture ? 'no live report (assumed on time)' : 'history (no live report)') + (p.fog !== 1 ? `, fog ×${p.fog} (not fitted)` : ''),
    };
  }

  const x = leg.delayMin as number;
  const obsAt = leg.observedAt as number;
  const staleMin = clamp((now - obsAt) / MIN, 0, p.states.staleCapMin);
  // Δ: from the report to the expected event, but never less than the time already elapsed since the report.
  const rawDelta = Math.max((leg.scheduled + floorDep(x) * MIN - obsAt) / MIN, (now - obsAt) / MIN);
  const [lo, hi] = p.deltaRangeMin;
  const delta = clamp(rawDelta, lo, hi);
  const outside = rawDelta > hi;

  let mean = p.mean.intercept + p.mean.delayCoef * x + p.mean.deltaCoef * p.fog * delta;
  const base = p.fog * Math.exp(p.sigma.logScale) * delta ** p.sigma.deltaExp * (1 + Math.max(0, x)) ** p.sigma.delayExp;

  const local = leg.chain ? p.chains[leg.chain] : undefined;
  let sigma: number;
  let source: string;
  if (local && delta >= p.localMinDeltaMin) {
    mean += local.offset * base;
    sigma = base * Math.sqrt(local.scale ** 2 + (1 - local.lambda) * p.tau ** 2);
    source = `local ${leg.chain} (λ=${local.lambda.toFixed(2)})`;
  } else {
    const lambda = local ? local.lambda : 0;
    sigma = base * Math.sqrt(1 + (1 - lambda) * p.tau ** 2);
    source = local ? `global (${leg.chain}: under ${p.localMinDeltaMin} min, local not used)` : leg.chain ? `global (${leg.chain} has no history)` : 'global';
  }
  // Floor once, after the local correction (matches the backtest). Training data records early arrivals as 0,
  // so the fit cannot see below 0: never predict earlier than that. Departures never early (as in v1).
  mean = floorDep(Math.max(mean, Math.min(0, x)));
  if (outside) source += `, beyond fitted range (${hi} min)`;
  if (p.fog !== 1) source += `, fog ×${p.fog} (not fitted)`;

  return {
    time: Math.max(leg.scheduled + mean * MIN, now),
    sigma,
    staleMin,
    quality: classifyV2(true, staleMin, p),
    source,
  };
}

function fixedV2(time: number): ProjV2 {
  return { time, sigma: 0, staleMin: 0, quality: 'fresh', source: 'actual time' };
}

const DISRUPTION_TEXT_V2: Record<Disruption, string> = {
  CANCELLED: 'is cancelled',
  SKIPS_STATION: 'will not stop at the transfer station',
  TERMINATED_SHORT: 'terminates before the transfer station',
};

function makeV2(raw: State, prob: number, slackMin: number, sigmaMin: number, A: ProjV2, B: ProjV2, reasons: string[], p: ParamsV2): AssessmentV2 {
  return {
    raw,
    prob,
    slackMin,
    sigmaMin,
    sigmaA: A.sigma,
    sigmaB: B.sigma,
    predictedArrival: A.time,
    predictedDeparture: B.time,
    qualityA: A.quality,
    qualityB: B.quality,
    staleMinA: A.staleMin,
    staleMinB: B.staleMin,
    reasons,
    model: 'v2',
    paramsVersion: p.version,
    paramSourceA: A.source,
    paramSourceB: B.source,
  };
}

/**
 * Evaluate one trip at time `now` with the fitted v2 parameters. Pure.
 * Same inputs and output shape as v1 assess(), so advance() and the UI types work unchanged.
 */
export function assessV2(a: LegV2, b: LegV2, transferMin: number, now: number, p: ParamsV2 = DEFAULT_PARAMS_V2): AssessmentV2 {
  const A = a.actual !== undefined ? fixedV2(a.actual) : projectV2(a, now, false, p);

  if (a.disruption || b.disruption) {
    const B = projectV2(b, now, true, p);
    const why = a.disruption ? `Train 1 ${DISRUPTION_TEXT_V2[a.disruption]}` : `Train 2 ${DISRUPTION_TEXT_V2[b.disruption as Disruption]}`;
    return makeV2('BROKEN', 0, 0, Math.hypot(A.sigma, B.sigma), A, B, [why], p);
  }

  if (b.actual !== undefined) {
    const B = fixedV2(b.actual);
    const slack = (B.time - A.time) / MIN - transferMin;
    return slack >= 0
      ? makeV2('DONE', 1, slack, A.sigma, A, B, ['Train 2 has left and the connection was feasible'], p)
      : makeV2('MISSED', 0, slack, A.sigma, A, B, ['Train 2 has left before Train 1 could connect'], p);
  }

  const B = projectV2(b, now, true, p);
  const slackMin = (B.time - A.time) / MIN - transferMin;
  const variance = A.sigma ** 2 + B.sigma ** 2 - 2 * p.rho * A.sigma * B.sigma;
  const sigma = Math.sqrt(Math.max(0, variance));
  const prob = sigma < 1e-9 ? (slackMin >= 0 ? 1 : 0) : phi(slackMin / sigma);

  const reasons: string[] = [];
  const lateA = Math.round((A.time - a.scheduled) / MIN);
  const lateB = Math.round((B.time - b.scheduled) / MIN);
  reasons.push(lateA > 0 ? `Train 1 expected ${lateA} min late at the transfer station` : 'Train 1 expected on time');
  if (lateB > 0) reasons.push(`Train 2 expected ${lateB} min late`);
  reasons.push(`${Math.round((B.time - A.time) / MIN)} min between the trains, ${transferMin} min needed`);
  if (A.quality !== 'fresh') reasons.push(A.quality === 'none' ? 'No live data for Train 1 yet' : `Last update for Train 1 was ${Math.round(A.staleMin)} min ago`);
  if (B.quality !== 'fresh') reasons.push(B.quality === 'none' ? 'No live data for Train 2 yet' : `Last update for Train 2 was ${Math.round(B.staleMin)} min ago`);
  reasons.push(`Fitted model ${p.version}: Train 1 ${A.source}; Train 2 ${B.source}`);

  const s = p.states;
  const blind = (q: Quality): boolean => q === 'blind' || q === 'none';
  let raw: State = prob >= s.safeMin ? 'SAFE' : prob >= s.watchMin ? 'WATCH' : prob >= s.riskMin ? 'AT_RISK' : 'LIKELY_MISSED';
  if (raw === 'SAFE' && (blind(A.quality) || blind(B.quality)) && prob < s.blindSafeMin) {
    raw = 'WATCH';
    reasons.push('Live data is too old to call this safe');
  }
  return makeV2(raw, prob, slackMin, sigma, A, B, reasons, p);
}

/**
 * v2 of "next services you could take": same inputs and output as v1 rankAlternatives(), but each candidate's
 * departure is projected with the fitted model (projectV2) and combined with the feeder's v2 sigma.
 * A candidate with no live report is assumed to leave on time, the same conservative rule as for Train 2.
 */
export function rankAlternativesV2(
  cands: Candidate[],
  a: Assessment,
  transferMin: number,
  now: number,
  p: ParamsV2 = DEFAULT_PARAMS_V2,
  opts: { minProb?: number; limit?: number } = {},
): Alternative[] {
  const minProb = opts.minProb ?? 0.6;
  const limit = opts.limit ?? 3;
  const out: Alternative[] = [];
  for (const c of cands) {
    if (c.disruption) continue;
    const proj = projectV2({ scheduled: c.scheduledDeparture, delayMin: c.delayMin, observedAt: c.observedAt }, now, true, p);
    const slack = (proj.time - a.predictedArrival) / MIN - transferMin;
    const sigma = Math.sqrt(Math.max(0, a.sigmaA ** 2 + proj.sigma ** 2 - 2 * p.rho * a.sigmaA * proj.sigma));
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
