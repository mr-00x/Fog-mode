/**
 * Live-data router: one question ("where is train X relative to station S?"), several sources, one answer format.
 *
 * Sources are tried in order (default railradar -> railcore -> datameet). The first one that answers wins; if it
 * fails (no key, HTTP error, timeout, quota, station not on its route), the next one is tried. Whatever happens,
 * the caller gets the same envelope (RouterResponse): `data` always has the LiveObservation shape, and
 * `attempts` says what each source did.
 *
 * Guide: LIVE_DATA_ROUTER.md. Served locally at /dev/live and in AWS at GET /live/{train} (provider/awsLive.ts).
 * Not wired into the checker: trips still use the simulator.
 */
import { fetchRailCoreLive, railCoreToObservation, type RCLive } from './railcoreLive';
import { fetchRailRadarLive, railRadarToObservation, type LiveObservation, type RRLive, type Side } from './railradar';
import { istDate, loadTimetableIndex, timetableToObservation } from './datameet';

export type SourceName = 'railradar' | 'railcore' | 'datameet';
export const DEFAULT_ORDER: SourceName[] = ['railradar', 'railcore', 'datameet'];

export interface LiveQuery {
  train: string;
  station: string;
  side: Side;
  /** Run start date YYYY-MM-DD (IST). RailCore and the timetable use it; RailRadar always returns the current run. */
  date?: string;
}

export interface Attempt {
  source: SourceName;
  outcome: 'ok' | 'cached' | 'failed' | 'skipped' | 'cooling-down';
  ms?: number;
  status?: number;
  error?: string;
}

export interface RouterResponse {
  ok: boolean;
  query: LiveQuery;
  /** Which source answered, or null when none did. */
  source: SourceName | null;
  /** true when the answer came from a live source (it may still have no report yet, e.g. a train not started). */
  live: boolean;
  data: LiveObservation | null;
  quota?: Record<string, number | undefined>;
  attempts: Attempt[];
  error?: { code: 'BAD_REQUEST' | 'NOT_FOUND' | 'ALL_SOURCES_FAILED'; message: string };
}

export interface Fetched {
  raw: unknown;
  quota?: Record<string, number | undefined>;
}

/**
 * Optional store shared by every router instance (e.g. DynamoDB, so all Lambda containers share one cache,
 * one cooldown list and one daily call budget). Used for live sources only. Any error it throws is logged and
 * ignored: the router then behaves as if there were no shared store.
 */
export interface SharedStore {
  getCache(key: string): Promise<{ at: number; value: Fetched } | undefined>;
  putCache(key: string, entry: { at: number; value: Fetched }): Promise<void>;
  getCooldown(name: SourceName): Promise<{ until: number; reason: string } | undefined>;
  putCooldown(name: SourceName, entry: { until: number; reason: string }): Promise<void>;
  /** Count one upstream call; false = the daily cap is reached, do not call. */
  takeCall(name: SourceName): Promise<boolean>;
}

export interface LiveSource {
  name: SourceName;
  live: boolean;
  /** Reason the source cannot be used right now (e.g. missing key), or null. */
  unavailable(): string | null;
  fetch(q: LiveQuery, fetchImpl: typeof fetch): Promise<Fetched>;
  map(raw: unknown, q: LiveQuery): LiveObservation;
  /** Cache key: what identifies one upstream answer. */
  cacheKey(q: LiveQuery): string;
}

export function defaultSources(env: Record<string, string | undefined> = process.env): Record<SourceName, LiveSource> {
  return {
    railradar: {
      name: 'railradar',
      live: true,
      unavailable: () => (env.RAILRADAR_API_KEY ? null : 'RAILRADAR_API_KEY not set'),
      fetch: async (q, f) => {
        const r = await fetchRailRadarLive(q.train, env.RAILRADAR_API_KEY as string, f);
        return { raw: r.live, quota: r.quota };
      },
      map: (raw, q) => railRadarToObservation(raw as RRLive, q.station, q.side),
      cacheKey: (q) => q.train,
    },
    railcore: {
      name: 'railcore',
      live: true,
      unavailable: () => (env.RAILCORE_API_KEY ? null : 'RAILCORE_API_KEY not set'),
      fetch: async (q, f) => {
        const r = await fetchRailCoreLive(q.train, env.RAILCORE_API_KEY as string, q.date, f);
        return { raw: r.live, quota: r.quota };
      },
      map: (raw, q) => railCoreToObservation(raw as RCLive, q.station, q.side),
      cacheKey: (q) => `${q.train}:${q.date ?? ''}`,
    },
    datameet: {
      name: 'datameet',
      live: false,
      unavailable: () => (loadTimetableIndex() ? null : 'timetable index missing: run `npm run timetable:index`'),
      fetch: async () => ({ raw: loadTimetableIndex() }),
      map: (raw, q) => timetableToObservation(raw as NonNullable<ReturnType<typeof loadTimetableIndex>>, q.train, q.station, q.side, q.date ?? istDate()),
      cacheKey: () => 'index',
    },
  };
}

export interface RouterOptions {
  sources?: Record<SourceName, LiveSource>;
  order?: SourceName[];
  /** Per-source time limit for one upstream call. */
  timeoutMs?: number;
  /** How long one upstream answer is reused (protects the small free quotas). */
  cacheMs?: number;
  /** After 401/403/429 (key, plan or quota problem) the source is skipped this long. */
  authCooldownMs?: number;
  /** After a timeout, network error or 5xx the source is skipped this long. */
  errorCooldownMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Shared cache, cooldowns and daily call caps across instances (live sources only). */
  shared?: SharedStore;
}

async function safely<T>(what: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    console.warn(JSON.stringify({ warn: 'live_shared_store_failed', what, message: String(err) }));
    return undefined;
  }
}

const TRAIN_RE = /^[0-9A-Za-z -]{3,12}$/;
const STATION_RE = /^[A-Za-z]{1,5}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function createLiveRouter(opts: RouterOptions = {}) {
  const sources = opts.sources ?? defaultSources();
  const defaultOrder = opts.order ?? DEFAULT_ORDER;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const cacheMs = opts.cacheMs ?? 60_000;
  const authCooldownMs = opts.authCooldownMs ?? 10 * 60_000;
  const errorCooldownMs = opts.errorCooldownMs ?? 60_000;
  const baseFetch = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const shared = opts.shared;

  const cache = new Map<string, { at: number; value: Fetched }>();
  const cooldownUntil = new Map<SourceName, { until: number; reason: string }>();

  const timedFetch: typeof fetch = (input, init) => baseFetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });

  async function lookup(input: LiveQuery, order: SourceName[] = defaultOrder): Promise<RouterResponse> {
    const q: LiveQuery = {
      train: String(input.train ?? '').trim(),
      station: String(input.station ?? '').trim().toUpperCase(),
      side: input.side,
      ...(input.date ? { date: input.date } : {}),
    };
    // Same key order on every answer, success or failure.
    const fail = (attempts: Attempt[], code: NonNullable<RouterResponse['error']>['code'], message: string): RouterResponse => ({
      ok: false, query: q, source: null, live: false, data: null, attempts, error: { code, message },
    });
    const bad =
      !TRAIN_RE.test(q.train) ? 'train must be a train number' :
      !STATION_RE.test(q.station) ? 'station must be a station code like CNB' :
      q.side !== 'arrival' && q.side !== 'departure' ? 'side must be arrival or departure' :
      q.date !== undefined && !DATE_RE.test(q.date) ? 'date must be YYYY-MM-DD' :
      order.some((s) => !sources[s]) ? `unknown source in ${order.join(',')}` : null;
    if (bad) return fail([], 'BAD_REQUEST', bad);

    const attempts: Attempt[] = [];
    for (const name of order) {
      const src = sources[name];
      const why = src.unavailable();
      if (why) {
        attempts.push({ source: name, outcome: 'skipped', error: why });
        continue;
      }
      const useShared = shared && src.live ? shared : undefined;
      if (useShared) {
        const c = await safely('getCooldown', () => useShared.getCooldown(name));
        if (c && c.until > now()) cooldownUntil.set(name, c);
      }
      const cool = cooldownUntil.get(name);
      if (cool && cool.until > now()) {
        attempts.push({ source: name, outcome: 'cooling-down', error: `${cool.reason} (retry after ${new Date(cool.until).toISOString()})` });
        continue;
      }
      const key = `${name}:${src.cacheKey(q)}`;
      let hit = cache.get(key);
      if (useShared && !(hit && now() - hit.at < cacheMs)) {
        const h = await safely('getCache', () => useShared.getCache(key));
        if (h) {
          hit = h;
          cache.set(key, h);
        }
      }
      const t0 = now();
      try {
        let fetched: Fetched;
        let outcome: Attempt['outcome'] = 'ok';
        if (hit && now() - hit.at < cacheMs) {
          fetched = hit.value;
          outcome = 'cached';
        } else {
          if (useShared && (await safely('takeCall', () => useShared.takeCall(name))) === false) {
            attempts.push({ source: name, outcome: 'skipped', error: 'daily call cap reached' });
            continue;
          }
          fetched = await src.fetch(q, timedFetch);
          const entry = { at: now(), value: fetched };
          cache.set(key, entry);
          cooldownUntil.delete(name);
          if (useShared) await safely('putCache', () => useShared.putCache(key, entry));
        }
        const data = src.map(fetched.raw, q); // may throw, e.g. station not on this source's route
        attempts.push({ source: name, outcome, ms: now() - t0 });
        return { ok: true, query: q, source: name, live: src.live, data, quota: fetched.quota, attempts };
      } catch (err) {
        const status = (err as { status?: number }).status;
        const e = err as Error;
        const message = e.name === 'TimeoutError' || e.name === 'AbortError' ? `timed out after ${timeoutMs} ms` : e.message;
        attempts.push({ source: name, outcome: 'failed', ms: now() - t0, ...(status ? { status } : {}), error: message });
        let cooldown: { until: number; reason: string } | undefined;
        if (status === 401 || status === 403 || status === 429) cooldown = { until: now() + authCooldownMs, reason: `HTTP ${status}` };
        else if (status === undefined ? /timed out|fetch failed|ECONN|ENOTFOUND/i.test(message) : status >= 500) {
          cooldown = { until: now() + errorCooldownMs, reason: message };
        }
        if (cooldown) {
          const cd = cooldown;
          cooldownUntil.set(name, cd);
          if (useShared) await safely('putCooldown', () => useShared.putCooldown(name, cd));
        }
      }
    }
    const ran = attempts.filter((a) => a.outcome === 'failed');
    if (ran.length > 0 && ran.every((a) => a.status === undefined && /not on train|not in the timetable/.test(a.error ?? ''))) {
      return fail(attempts, 'NOT_FOUND', `No source knows train ${q.train} calling at ${q.station}; see attempts.`);
    }
    return fail(attempts, 'ALL_SOURCES_FAILED', 'No source could answer; see attempts.');
  }

  /** Which sources are usable right now, without calling them. */
  function health(): { source: SourceName; live: boolean; usable: boolean; reason?: string }[] {
    return defaultOrder.map((name) => {
      const why = sources[name].unavailable();
      const cool = cooldownUntil.get(name);
      const reason = why ?? (cool && cool.until > now() ? `cooling down: ${cool.reason}` : undefined);
      return { source: name, live: sources[name].live, usable: !reason, ...(reason ? { reason } : {}) };
    });
  }

  return { lookup, health };
}

export type LiveRouter = ReturnType<typeof createLiveRouter>;
