import { describe, expect, it } from 'vitest';
import { createLiveRouter, type LiveSource, type SourceName } from './provider/liveRouter';
import type { LiveObservation } from './provider/railradar';
import { timetableToObservation, type TimetableIndex } from './provider/datameet';

// Fake sources: each answers from `behaviour`, so the tests never touch the network.
type Behaviour = 'ok' | 'http401' | 'http429' | 'http500' | 'timeout' | 'not-on-route' | 'no-key';

function fakeSource(name: SourceName, behaviour: () => Behaviour, calls: Record<string, number>): LiveSource {
  return {
    name,
    live: name !== 'datameet',
    unavailable: () => (behaviour() === 'no-key' ? `${name} key not set` : null),
    async fetch() {
      calls[name] = (calls[name] ?? 0) + 1;
      const b = behaviour();
      if (b === 'http401') throw Object.assign(new Error('401: bad key'), { status: 401 });
      if (b === 'http429') throw Object.assign(new Error('429: quota'), { status: 429 });
      if (b === 'http500') throw Object.assign(new Error('500: upstream'), { status: 500 });
      if (b === 'timeout') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
      return { raw: { b }, quota: { monthRemaining: 1 } };
    },
    map(raw, q) {
      if ((raw as { b: Behaviour }).b === 'not-on-route') throw new Error(`Station ${q.station} is not on train ${q.train}'s route`);
      const data: LiveObservation = {
        provider: name,
        train: q.train,
        transferStation: q.station,
        side: q.side,
        observation: name === 'datameet' ? {} : { delayMin: 5, observedAt: 1 },
        readable: {},
        reportKind: name === 'datameet' ? 'none' : 'feed',
        exceptions: [],
        stations: [],
      };
      return data;
    },
    cacheKey: (q) => q.train,
  };
}

function setup(b: Partial<Record<SourceName, Behaviour>>, clock = { t: 0 }) {
  const state: Record<SourceName, Behaviour> = { railradar: 'ok', railcore: 'ok', datameet: 'ok', ...b };
  const calls: Record<string, number> = {};
  const sources = {
    railradar: fakeSource('railradar', () => state.railradar, calls),
    railcore: fakeSource('railcore', () => state.railcore, calls),
    datameet: fakeSource('datameet', () => state.datameet, calls),
  };
  const router = createLiveRouter({ sources, now: () => clock.t, cacheMs: 60_000, authCooldownMs: 600_000, errorCooldownMs: 60_000 });
  return { router, state, calls, clock };
}

const Q = { train: '12004', station: 'cnb', side: 'arrival' as const };

describe('live router', () => {
  it('uses the first source when it works', async () => {
    const { router } = setup({});
    const r = await router.lookup(Q);
    expect(r).toMatchObject({ ok: true, source: 'railradar', live: true, query: { station: 'CNB' } });
    expect(r.data?.observation).toEqual({ delayMin: 5, observedAt: 1 });
    expect(r.attempts).toEqual([{ source: 'railradar', outcome: 'ok', ms: 0 }]);
  });

  it('falls through to the next source on failure, same envelope', async () => {
    const { router } = setup({ railradar: 'http500' });
    const r = await router.lookup(Q);
    expect(r.source).toBe('railcore');
    expect(r.attempts.map((a) => [a.source, a.outcome])).toEqual([['railradar', 'failed'], ['railcore', 'ok']]);
    expect(Object.keys(r).sort()).toEqual(['attempts', 'data', 'live', 'ok', 'query', 'quota', 'source']);
  });

  it('skips a source with no key and handles a station missing from one source', async () => {
    const { router } = setup({ railradar: 'no-key', railcore: 'not-on-route' });
    const r = await router.lookup(Q);
    expect(r.source).toBe('datameet');
    expect(r.live).toBe(false);
    expect(r.attempts.map((a) => a.outcome)).toEqual(['skipped', 'failed', 'ok']);
  });

  it('a timeout falls through and the source cools down for a minute', async () => {
    const { router, state, calls, clock } = setup({ railradar: 'timeout' });
    expect((await router.lookup(Q)).attempts[0]).toMatchObject({ outcome: 'failed', error: expect.stringContaining('timed out') });
    state.railradar = 'ok';
    clock.t = 30_000;
    expect((await router.lookup({ ...Q, train: '12003' })).attempts[0].outcome).toBe('cooling-down');
    clock.t = 61_000;
    expect((await router.lookup({ ...Q, train: '12003' })).source).toBe('railradar');
    expect(calls.railradar).toBe(2);
  });

  it('401/403/429 cool the source down for 10 minutes (protects quota and avoids hammering)', async () => {
    const { router, state, clock } = setup({ railradar: 'http429' });
    await router.lookup(Q);
    state.railradar = 'ok';
    clock.t = 5 * 60_000;
    const r = await router.lookup({ ...Q, train: '12003' });
    expect(r.attempts[0].outcome).toBe('cooling-down');
    expect(router.health()[0]).toMatchObject({ source: 'railradar', usable: false });
  });

  it('caches one upstream answer for a minute, shared by arrival and departure', async () => {
    const { router, calls, clock } = setup({});
    await router.lookup(Q);
    clock.t = 30_000;
    const r = await router.lookup({ ...Q, side: 'departure' });
    expect(r.attempts[0].outcome).toBe('cached');
    expect(calls.railradar).toBe(1);
    clock.t = 91_000;
    await router.lookup(Q);
    expect(calls.railradar).toBe(2);
  });

  it('all sources failing still returns the envelope with every attempt', async () => {
    const { router } = setup({ railradar: 'http401', railcore: 'http500', datameet: 'not-on-route' });
    const r = await router.lookup(Q);
    expect(r).toMatchObject({ ok: false, source: null, data: null, error: { code: 'ALL_SOURCES_FAILED' } });
    expect(r.attempts).toHaveLength(3);
    expect(Object.keys(r)).toEqual(['ok', 'query', 'source', 'live', 'data', 'attempts', 'error']);
  });

  it('station unknown to every source is NOT_FOUND, not a source failure', async () => {
    const { router } = setup({ railradar: 'not-on-route', railcore: 'no-key', datameet: 'not-on-route' });
    expect((await router.lookup(Q)).error?.code).toBe('NOT_FOUND');
  });

  it('bad input is rejected before any source is called', async () => {
    const { router, calls } = setup({});
    expect((await router.lookup({ ...Q, station: 'C1!' })).error?.code).toBe('BAD_REQUEST');
    expect((await router.lookup({ ...Q, date: '20-12-2026' })).error?.code).toBe('BAD_REQUEST');
    expect((await router.lookup(Q, ['railradar', 'nope' as SourceName])).error?.code).toBe('BAD_REQUEST');
    expect(calls).toEqual({});
  });

  it('a custom order is respected', async () => {
    const { router } = setup({});
    expect((await router.lookup(Q, ['railcore', 'railradar'])).source).toBe('railcore');
  });
});

describe('timetable fallback (datameet shape)', () => {
  const index: TimetableIndex = {
    source: 'test timetable',
    trains: {
      '12004': {
        name: 'Test Shatabdi',
        stops: [
          ['NDLS', 'NEW DELHI', null, '06:15:00', 1],
          ['CNB', 'KANPUR CENTRAL', '11:20:00', '11:25:00', 1],
          ['LJN', 'LUCKNOW JN', '12:30:00', null, 1],
        ],
      },
      '12312': { name: 'Overnight', stops: [['HWH', 'HOWRAH', null, '21:55:00', 1], ['CNB', 'KANPUR CENTRAL', '10:05:00', '10:10:00', 2]] },
    },
  };

  it('gives scheduled times, no report, and says so', () => {
    const r = timetableToObservation(index, '12004', 'CNB', 'arrival', '2026-12-20');
    expect(r.observation).toEqual({});
    expect(r.readable.scheduledAtTransfer).toContain('11:20');
    expect(r.scheduledAt).toBe(Date.parse('2026-12-20T11:20:00+05:30'));
    expect(r.stations.map((s) => s.station)).toEqual(['NDLS', 'CNB']);
    expect(r.warnings?.join(' ')).toMatch(/no live report/);
  });

  it('uses the departure time for side=departure and handles day 2', () => {
    expect(timetableToObservation(index, '12004', 'CNB', 'departure', '2026-12-20').readable.scheduledAtTransfer).toContain('11:25');
    expect(timetableToObservation(index, '12312', 'CNB', 'arrival', '2026-12-20').readable.scheduledAtTransfer).toContain('21 Dec');
  });

  it('unknown train or station throws (so the router moves on)', () => {
    expect(() => timetableToObservation(index, '99999', 'CNB', 'arrival')).toThrow(/not in the timetable/);
    expect(() => timetableToObservation(index, '12004', 'BSB', 'arrival')).toThrow(/not on train/);
  });
});
