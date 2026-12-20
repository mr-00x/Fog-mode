import { describe, expect, it } from 'vitest';
import { createLiveRouter, type Fetched, type LiveSource, type SharedStore, type SourceName } from './provider/liveRouter';
import type { LiveObservation } from './provider/railradar';
import { emitMetrics } from './provider/awsLive';
import { createAppHandler } from './api';

// In-memory SharedStore standing in for DynamoDB: two routers sharing it behave like two Lambda containers.
function memoryShared(caps: Partial<Record<SourceName, number>> = {}) {
  const cache = new Map<string, { at: number; value: Fetched }>();
  const cool = new Map<SourceName, { until: number; reason: string }>();
  const calls = new Map<SourceName, number>();
  const store: SharedStore = {
    getCache: async (k) => cache.get(k),
    putCache: async (k, e) => { cache.set(k, e); },
    getCooldown: async (n) => cool.get(n),
    putCooldown: async (n, e) => { cool.set(n, e); },
    takeCall: async (n) => {
      const used = calls.get(n) ?? 0;
      if (caps[n] !== undefined && used >= (caps[n] as number)) return false;
      calls.set(n, used + 1);
      return true;
    },
  };
  return { store, cache, cool, calls };
}

function source(name: SourceName, mode: { v: 'ok' | 'http429' }, upstream: Record<string, number>): LiveSource {
  return {
    name,
    live: name !== 'datameet',
    unavailable: () => null,
    async fetch() {
      upstream[name] = (upstream[name] ?? 0) + 1;
      if (mode.v === 'http429') throw Object.assign(new Error('429: quota'), { status: 429 });
      return { raw: { ok: true }, quota: { monthRemaining: 42 } };
    },
    map(_raw, q) {
      const data: LiveObservation = {
        provider: name, train: q.train, transferStation: q.station, side: q.side,
        observation: name === 'datameet' ? {} : { delayMin: 3, observedAt: 1 },
        readable: {}, reportKind: name === 'datameet' ? 'none' : 'feed', exceptions: [], stations: [],
      };
      return data;
    },
    cacheKey: (q) => q.train,
  };
}

function routers(shared: SharedStore, modes: Partial<Record<SourceName, { v: 'ok' | 'http429' }>> = {}) {
  const upstream: Record<string, number> = {};
  const m = { railradar: { v: 'ok' as const }, railcore: { v: 'ok' as const }, datameet: { v: 'ok' as const }, ...modes };
  const make = () => createLiveRouter({
    sources: { railradar: source('railradar', m.railradar, upstream), railcore: source('railcore', m.railcore, upstream), datameet: source('datameet', m.datameet, upstream) },
    shared,
    now: () => 1_000,
    cacheMs: 600_000,
  });
  return { a: make(), b: make(), upstream };
}

const Q = { train: '12004', station: 'CNB', side: 'arrival' as const };

describe('live router with a shared store (as in Lambda)', () => {
  it('a second instance answers from the shared cache without calling upstream', async () => {
    const { store } = memoryShared();
    const { a, b, upstream } = routers(store);
    expect((await a.lookup(Q)).attempts[0].outcome).toBe('ok');
    const r = await b.lookup(Q);
    expect(r.attempts).toEqual([{ source: 'railradar', outcome: 'cached', ms: 0 }]);
    expect(upstream.railradar).toBe(1);
  });

  it('a cooldown set by one instance is honoured by another', async () => {
    const { store } = memoryShared();
    const { a, b, upstream } = routers(store, { railradar: { v: 'http429' } });
    expect((await a.lookup(Q)).source).toBe('railcore');
    const r = await b.lookup({ ...Q, train: '12003' });
    expect(r.attempts.map((x) => [x.source, x.outcome])).toEqual([['railradar', 'cooling-down'], ['railcore', 'ok']]);
    expect(upstream.railradar).toBe(1);
  });

  it('skips a source whose daily cap is used up and moves on', async () => {
    const { store } = memoryShared({ railradar: 0 });
    const { a, upstream } = routers(store);
    const r = await a.lookup(Q);
    expect(r.attempts[0]).toEqual({ source: 'railradar', outcome: 'skipped', error: 'daily call cap reached' });
    expect(r.source).toBe('railcore');
    expect(upstream.railradar).toBeUndefined();
  });

  it('never writes the timetable source to the shared store', async () => {
    const { store, cache, calls } = memoryShared({ railradar: 0, railcore: 0 });
    const { a } = routers(store);
    const r = await a.lookup(Q);
    expect(r.source).toBe('datameet');
    expect([...cache.keys()]).toEqual([]);
    expect(calls.has('datameet')).toBe(false);
  });

  it('keeps answering when the shared store itself fails', async () => {
    const broken: SharedStore = {
      getCache: async () => { throw new Error('ddb down'); },
      putCache: async () => { throw new Error('ddb down'); },
      getCooldown: async () => { throw new Error('ddb down'); },
      putCooldown: async () => { throw new Error('ddb down'); },
      takeCall: async () => { throw new Error('ddb down'); },
    };
    const { a } = routers(broken);
    const r = await a.lookup(Q);
    expect(r).toMatchObject({ ok: true, source: 'railradar' });
  });
});

describe('emitMetrics', () => {
  it('writes one EMF line per source that ran, quota, and a lookup-failed counter', async () => {
    const lines: string[] = [];
    const { store } = memoryShared();
    const { a } = routers(store, { railradar: { v: 'http429' } });
    emitMetrics(await a.lookup(Q), (l) => lines.push(l));
    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed.map((p) => p.Source ?? 'all')).toEqual(['railradar', 'railcore', 'railcore', 'all']);
    expect(parsed[0]).toMatchObject({ Failures: 1, Answers: 0, HttpStatus: 429 });
    expect(parsed[1]).toMatchObject({ Failures: 0, Answers: 1 });
    expect(parsed[2]).toMatchObject({ QuotaMonthRemaining: 42 });
    expect(parsed[3]).toMatchObject({ LookupFailed: 0 });
    expect(parsed[0]._aws.CloudWatchMetrics[0].Namespace).toBe('FogMode/Live');
  });
});

describe('GET /live/{train}', () => {
  const base = { store: {} as never, provider: {} as never, notifier: {} as never };
  const ev = (path: string, qs?: Record<string, string>) => ({
    rawPath: path,
    requestContext: { http: { method: 'GET' } },
    queryStringParameters: qs,
  }) as never;

  it('passes the query to the router and maps error codes to HTTP status', async () => {
    const seen: unknown[] = [];
    const app = createAppHandler({
      ...base,
      live: async (q) => {
        seen.push(q);
        return q.station === 'XXX'
          ? { ok: false, query: q, source: null, live: false, data: null, attempts: [], error: { code: 'NOT_FOUND', message: 'no' } }
          : { ok: true, query: q, source: 'railradar', live: true, data: null, attempts: [] };
      },
    });
    const ok = await app(ev('/live/12004', { station: 'CNB', side: 'departure', date: '2026-12-20' }));
    expect(ok.statusCode).toBe(200);
    expect(seen[0]).toEqual({ train: '12004', station: 'CNB', side: 'departure', date: '2026-12-20' });
    expect((await app(ev('/live/12004', { station: 'XXX' }))).statusCode).toBe(404);
    expect(seen[1]).toMatchObject({ side: 'arrival' });
  });

  it('answers 501 when no live lookup is configured', async () => {
    const app = createAppHandler(base);
    const r = await app(ev('/live/12004', { station: 'CNB' }));
    expect(r.statusCode).toBe(501);
  });
});
