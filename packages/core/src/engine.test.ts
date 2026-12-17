import { describe, it, expect } from 'vitest';
import { assess, advance, rankAlternatives, istToEpoch, phi, DEFAULT_PARAMS as P, type Leg, type Assessment } from './engine';
const T0 = Date.UTC(2026, 11, 17, 0, 0);
const at = (h: number, m = 0) => T0 + (h * 60 + m) * 60000;
const now = at(17, 0);
const A = (d: number, obs = at(16, 58)): Leg => ({ scheduled: at(18, 0), delayMin: d, observedAt: obs });
const B: Leg = { scheduled: at(18, 40), delayMin: 0, observedAt: at(16, 55) };

describe('phi', () => { it('known values', () => { expect(phi(0)).toBeCloseTo(0.5, 6); expect(phi(1.96)).toBeCloseTo(0.975, 4); }); });
describe('istToEpoch', () => {
  it('IST is UTC+5:30', () => { expect(istToEpoch('2026-12-17', '08:00')).toBe(Date.UTC(2026, 11, 17, 2, 30)); });
  it('overnight offset', () => { expect(istToEpoch('2026-12-17', '01:00', 1)).toBe(Date.UTC(2026, 11, 17, 19, 30)); });
});
describe('assess', () => {
  it('P is monotonically non-increasing in Train 1 delay (when expected to connect)', () => {
    let prev = 1.01;
    for (let d = 0; d <= 40; d += 2) { const r = assess(A(d), B, 10, now); expect(r.prob).toBeLessThanOrEqual(prev + 1e-9); prev = r.prob; }
  });
  it('P is in [0,1] and finite for wild inputs', () => {
    for (const d of [-500, -1, 0, 1, 999]) for (const o of [at(0), at(16, 59), at(23)]) { const r = assess(A(d, o), B, 10, now); expect(Number.isFinite(r.prob)).toBe(true); expect(r.prob).toBeGreaterThanOrEqual(0); expect(r.prob).toBeLessThanOrEqual(1); }
  });
  it('staleness widens sigma', () => { expect(assess(A(5, at(16, 0)), B, 10, now).sigmaA).toBeGreaterThan(assess(A(5, at(16, 58)), B, 10, now).sigmaA); });
  it('blind data can never be SAFE unless P >= blindSafeMin', () => {
    const r = assess(A(10, at(16, 15)), B, 10, now);
    expect(r.qualityA).toBe('blind');
    expect(r.prob).toBeGreaterThanOrEqual(P.safeMin);
    expect(r.prob).toBeLessThan(P.blindSafeMin);
    expect(r.raw).toBe('WATCH');
  });
  it('Train 2 never departs early', () => { expect(assess(A(5), { ...B, delayMin: -10 }, 10, now).predictedDeparture).toBeGreaterThanOrEqual(B.scheduled); });
  it('predictions never in the past', () => { expect(assess(A(0, at(17, 50)), B, 10, at(18, 30)).predictedArrival).toBeGreaterThanOrEqual(at(18, 30)); });
  it('disruption => BROKEN', () => { expect(assess({ ...A(0), disruption: 'CANCELLED' }, B, 10, now).raw).toBe('BROKEN'); expect(assess(A(0), { ...B, disruption: 'SKIPS_STATION' }, 10, now).raw).toBe('BROKEN'); });
  it('Train 2 left, Train 1 not here => MISSED', () => { expect(assess(A(30, at(18, 40)), { scheduled: at(18, 40), actual: at(18, 41) }, 10, at(18, 45)).raw).toBe('MISSED'); });
  it('Train 2 left after feasible connection => DONE', () => { expect(assess({ scheduled: at(18, 0), actual: at(18, 20) }, { scheduled: at(18, 40), actual: at(18, 41) }, 10, at(18, 45)).raw).toBe('DONE'); });
  it('dense fog lowers P', () => { expect(assess(A(15), B, 10, now, { ...P, fog: 1.6 }).prob).toBeLessThan(assess(A(15), B, 10, now).prob); });
  it('deterministic', () => { expect(assess(A(12), B, 10, now)).toEqual(assess(A(12), B, 10, now)); });
});
describe('advance (hysteresis)', () => {
  const mk = (raw: Assessment['raw'], prob: number) => ({ raw, prob } as Assessment);
  it('first eval AT_RISK notifies', () => { expect(advance(undefined, mk('AT_RISK', 0.4)).notify).toBe(true); });
  it('first eval SAFE does not notify', () => { expect(advance(undefined, mk('SAFE', 0.99)).notify).toBe(false); });
  it('worsening is immediate and notifies', () => { const t = advance({ state: 'SAFE', improveStreak: 0 }, mk('AT_RISK', 0.4)); expect(t.state).toBe('AT_RISK'); expect(t.notify).toBe(true); });
  it('improving needs margin and streak', () => {
    let m = { state: 'AT_RISK' as const, improveStreak: 0 } as any;
    let t = advance(m, mk('WATCH', 0.61)); expect(t.state).toBe('AT_RISK'); // below floor+margin
    t = advance(m, mk('WATCH', 0.70)); expect(t.state).toBe('AT_RISK'); expect(t.improveStreak).toBe(1);
    t = advance({ state: 'AT_RISK', improveStreak: 1 }, mk('WATCH', 0.70)); expect(t.state).toBe('WATCH'); expect(t.improved).toBe(true);
  });
  it('flapping around a threshold produces no repeated alerts', () => {
    let m: any = { state: 'WATCH', improveStreak: 0 }; let notifies = 0;
    for (const p of [0.58, 0.62, 0.59, 0.63, 0.57, 0.61, 0.58]) { const t = advance(m, mk(p >= 0.6 ? 'WATCH' : 'AT_RISK', p)); if (t.notify) notifies++; m = { state: t.state, improveStreak: t.improveStreak }; }
    expect(notifies).toBe(1);
  });
  it('MISSED is final', () => { const t = advance({ state: 'MISSED', improveStreak: 0 }, mk('SAFE', 1)); expect(t.state).toBe('MISSED'); expect(t.changed).toBe(false); });
  it('MISSED notifies once', () => { expect(advance({ state: 'AT_RISK', improveStreak: 0 }, mk('MISSED', 0)).notify).toBe(true); });
});
describe('rankAlternatives', () => {
  it('returns only catchable, earliest first, skips disrupted', () => {
    const a = assess(A(25), B, 10, now);
    const c = [
      { id: 'x', label: 'X', scheduledDeparture: at(18, 45) },
      { id: 'y', label: 'Y', scheduledDeparture: at(19, 30) },
      { id: 'z', label: 'Z', scheduledDeparture: at(19, 0), disruption: 'CANCELLED' as const },
      { id: 'w', label: 'W', scheduledDeparture: at(21, 0) },
    ];
    const r = rankAlternatives(c, a, 10, now);
    expect(r.find(x => x.id === 'z')).toBeUndefined();
    expect(r.map(x => x.predictedDeparture)).toEqual([...r.map(x => x.predictedDeparture)].sort((p, q) => p - q));
    expect(r.every(x => x.prob >= 0.6)).toBe(true);
  });
});
