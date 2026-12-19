import { describe, it, expect } from 'vitest';
import { advance, assess, istToEpoch, phi, type Leg } from './engine';
import { assessV2, chainKey, projectV2, DEFAULT_PARAMS_V2 as P, type LegV2, type ParamsV2 } from './engineV2';

const MIN = 60_000;
const at = (h: number, m = 0): number => istToEpoch('2026-12-18', `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
const baseSigma = (delta: number, x: number): number =>
  Math.exp(P.sigma.logScale) * delta ** P.sigma.deltaExp * (1 + Math.max(0, x)) ** P.sigma.delayExp;
const meanOf = (delta: number, x: number): number => P.mean.intercept + P.mean.delayCoef * x + P.mean.deltaCoef * delta;
const [knownChain, known] = Object.entries(P.chains).sort((a, b) => b[1].n - a[1].n)[0];

describe('engineV2 parameters', () => {
  it('loads the fitted set from paramsV2.json', () => {
    expect(P.version).toMatch(/^v2-/);
    expect(Object.keys(P.chains).length).toBeGreaterThan(400);
    expect(P.localMinDeltaMin).toBe(120);
    expect(P.mean.delayCoef).toBeCloseTo(1.06, 2);
    expect(P.rho).toBe(0);
  });

  it('builds chain keys as REPORT>TRANSFER', () => {
    expect(chainKey(' aljn', 'CNB ')).toBe('ALJN>CNB');
  });
});

describe('projectV2 formulas', () => {
  it('global: mean and sigma match the fitted formula (unknown chain gets sqrt(1 + tau^2))', () => {
    const leg: LegV2 = { scheduled: at(10), delayMin: 30, observedAt: at(8) };
    const pr = projectV2(leg, at(8), false);
    const delta = 150; // report 08:00 -> expected arrival 10:30
    expect((pr.time - leg.scheduled) / MIN).toBeCloseTo(meanOf(delta, 30), 6);
    expect(pr.sigma).toBeCloseTo(baseSigma(delta, 30) * Math.sqrt(1 + P.tau ** 2), 6);
    expect(pr.source).toBe('global');
  });

  it('local: used for a known chain at or beyond 120 min', () => {
    const leg: LegV2 = { scheduled: at(10), delayMin: 30, observedAt: at(8), chain: knownChain };
    const pr = projectV2(leg, at(8), false);
    const b = baseSigma(150, 30);
    expect(pr.sigma).toBeCloseTo(b * Math.sqrt(known.scale ** 2 + (1 - known.lambda) * P.tau ** 2), 6);
    expect((pr.time - leg.scheduled) / MIN).toBeCloseTo(meanOf(150, 30) + known.offset * b, 6);
    expect(pr.source).toContain(`local ${knownChain}`);
  });

  it('local: not used under 120 min (it hurt accuracy there in the backtest)', () => {
    const leg: LegV2 = { scheduled: at(10), delayMin: 30, observedAt: at(9, 30), chain: knownChain };
    const pr = projectV2(leg, at(9, 30), false); // delta = 60
    expect(pr.sigma).toBeCloseTo(baseSigma(60, 30) * Math.sqrt(1 + (1 - known.lambda) * P.tau ** 2), 6);
    expect(pr.source).toContain('local not used');
  });

  it('staleness is part of delta: an older report gives a wider sigma', () => {
    const fresh = projectV2({ scheduled: at(10), delayMin: 20, observedAt: at(9) }, at(9), false);
    const old = projectV2({ scheduled: at(10), delayMin: 20, observedAt: at(7) }, at(9), false);
    expect(old.sigma).toBeGreaterThan(fresh.sigma);
    expect(old.quality).toBe('blind');
  });

  it('no report: uses the historical prior and quality none', () => {
    const pr = projectV2({ scheduled: at(10) }, at(8), false);
    expect(pr.sigma).toBe(P.noData.sd);
    expect(pr.quality).toBe('none');
    expect(pr.source).toContain('history');
  });

  it('never predicts earlier than the data can see (floor at min(0, x)); departures never early', () => {
    const arr = projectV2({ scheduled: at(10), delayMin: 0, observedAt: at(9, 50) }, at(9, 50), false);
    expect(arr.time).toBeGreaterThanOrEqual(at(10)); // fitted mean is about -20 here
    const dep = projectV2({ scheduled: at(10), delayMin: 0, observedAt: at(9, 50) }, at(9, 50), true);
    expect(dep.time).toBeGreaterThanOrEqual(at(10));
  });

  it('never predicts in the past', () => {
    const pr = projectV2({ scheduled: at(9), delayMin: 10, observedAt: at(8, 30) }, at(11), false);
    expect(pr.time).toBeGreaterThanOrEqual(at(11));
  });

  it('flags horizons beyond the fitted range', () => {
    const pr = projectV2({ scheduled: at(23), delayMin: 0, observedAt: at(8) }, at(8), false);
    expect(pr.source).toContain('beyond fitted range');
  });
});

describe('assessV2', () => {
  const A: LegV2 = { scheduled: at(10), delayMin: 30, observedAt: at(8) };
  const B: LegV2 = { scheduled: at(11, 30), delayMin: 0, observedAt: at(8) };

  it('probability = Phi(slack / sqrt(sigmaA^2 + sigmaB^2 - 2 rho sigmaA sigmaB))', () => {
    const r = assessV2(A, B, 10, at(8));
    const slack = (r.predictedDeparture - r.predictedArrival) / MIN - 10;
    expect(r.slackMin).toBeCloseTo(slack, 9);
    expect(r.prob).toBeCloseTo(phi(slack / Math.hypot(r.sigmaA, r.sigmaB)), 9);
    expect(r.model).toBe('v2');
    expect(r.reasons.some((s) => s.startsWith('Fitted model v2-'))).toBe(true);
  });

  it('positive correlation between the legs narrows the slack uncertainty', () => {
    const correlated: ParamsV2 = { ...P, rho: 0.5 };
    expect(assessV2(A, B, 10, at(8), correlated).sigmaMin).toBeLessThan(assessV2(A, B, 10, at(8)).sigmaMin);
  });

  it('more slack never lowers the probability', () => {
    const tight = assessV2(A, { ...B, scheduled: at(10, 50) }, 10, at(8));
    const loose = assessV2(A, { ...B, scheduled: at(12, 30) }, 10, at(8));
    expect(loose.prob).toBeGreaterThan(tight.prob);
  });

  it('is far less confident than v1 at long horizons (the backtest finding)', () => {
    const a: Leg = { scheduled: at(11, 30), delayMin: 30, observedAt: at(8) };
    const b: Leg = { scheduled: at(12, 30), delayMin: 0, observedAt: at(8) };
    expect(assessV2(a, b, 10, at(8)).sigmaA).toBeGreaterThan(3 * assess(a, b, 10, at(8)).sigmaA);
  });

  it('never SAFE on blind or missing data unless P >= blindSafeMin', () => {
    const r = assessV2({ scheduled: at(10) }, { scheduled: at(23) }, 10, at(8));
    expect(r.qualityA).toBe('none');
    if (r.prob < P.states.blindSafeMin) expect(r.raw).not.toBe('SAFE');
  });

  it('keeps v1 final-state behaviour: BROKEN, DONE, MISSED', () => {
    expect(assessV2({ ...A, disruption: 'CANCELLED' }, B, 10, at(8)).raw).toBe('BROKEN');
    expect(assessV2({ ...A, actual: at(10, 20) }, { ...B, actual: at(11, 30) }, 10, at(11, 31)).raw).toBe('DONE');
    expect(assessV2(A, { ...B, actual: at(10, 5) }, 10, at(10, 6)).raw).toBe('MISSED');
  });

  it('works with v1 advance() (same Assessment shape)', () => {
    const t = advance(undefined, assessV2(A, B, 10, at(8)));
    expect(['SAFE', 'WATCH', 'AT_RISK', 'LIKELY_MISSED']).toContain(t.state);
  });
});
