import { describe, it, expect } from 'vitest';
import {
  assess,
  advance,
  istToEpoch,
  DEFAULT_PARAMS,
  virtualNow,
  getScenario,
  listScenarioMeta,
  timetableCandidates,
  epochToIstDate,
  type Leg,
} from './index';

describe('virtualClock', () => {
  it('computes simStart + (realNow - createdAt) * simSpeed', () => {
    const trip = { simStart: 1_000_000, createdAt: 500_000, simSpeed: 60 };
    expect(virtualNow(trip, 500_000)).toBe(1_000_000);
    expect(virtualNow(trip, 501_000)).toBe(1_060_000);
    expect(virtualNow(trip, 510_000)).toBe(1_600_000);
  });

  it('clamps negative elapsed real time to simStart', () => {
    const trip = { simStart: 1_000_000, createdAt: 500_000, simSpeed: 60 };
    expect(virtualNow(trip, 490_000)).toBe(1_000_000);
  });
});

describe('timetable & scenarios', () => {
  it('ships all 5 required scenarios', () => {
    const ids = listScenarioMeta().map((s) => s.id);
    expect(ids).toEqual(['dense-fog', 'quiet-night', 'tight-squeak', 'feeder-cancelled', 'silent-feed']);
  });

  it('formats IST date and produces onward candidates after legA', () => {
    const schedA = istToEpoch('2026-12-17', '18:00');
    expect(epochToIstDate(schedA)).toBe('2026-12-17');
    const cands = timetableCandidates('CNB', '22434', schedA, schedA - 30 * 60_000);
    expect(cands.length).toBeGreaterThan(0);
    expect(cands.every((c) => c.scheduledDeparture >= schedA)).toBe(true);
    expect(cands.find((c) => c.id.startsWith('22434@'))).toBeUndefined();
  });

  it('silent-feed keeps feeder without data and avoids SAFE', () => {
    const scenario = getScenario('silent-feed');
    expect(scenario.feederReports).toHaveLength(0);
    const schedA = istToEpoch('2026-12-17', '18:00');
    const schedB = istToEpoch('2026-12-17', '18:35');
    const now = schedA - 60 * 60_000;
    const legA: Leg = { scheduled: schedA };
    const legB: Leg = { scheduled: schedB, delayMin: 0, observedAt: now };
    const res = assess(legA, legB, 10, now, { ...DEFAULT_PARAMS, fog: scenario.defaultFog });
    expect(res.qualityA).toBe('none');
    expect(res.raw).not.toBe('SAFE');
    expect(advance(undefined, res).state).not.toBe('SAFE');
  });
});
