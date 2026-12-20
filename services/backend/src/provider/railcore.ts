import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  chainKey,
  type Leg,
  type LegDebugSummary,
  type LegSourceInfo,
  type LiveLegRecord,
  type Observation,
} from '@fog/core';

export const LIVE_MODE_LABEL = 'Live trains (beta)';
export const RAILCORE_BASE_URL = 'https://ir.railcore.tech/v1';
export const ASSUMED_AGE_MIN = 31;
export const DAILY_CALL_CAP = 80;
export const REQUEST_TIMEOUT_MS = 4_000;
export const MAX_RETRIES = 1;
export const BREAKER_FAILURE_THRESHOLD = 3;
export const BREAKER_OPEN_MS = 5 * 60_000;
export const MANUAL_REFRESH_COOLDOWN_MS = 2 * 60_000;

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const IST_OFFSET_MS = 330 * MIN_MS;

export type NotOnRouteError = {
  error: 'NOT_ON_ROUTE';
  train: string;
  station: string;
};

export interface ParsedRailcoreLive {
  record: LiveLegRecord;
  leg: Leg & { chain?: string };
  obs: Observation;
  source: LegSourceInfo;
  debug: LegDebugSummary;
}

export type FetchLiveOutcome =
  | { status: 'ok'; record: LiveLegRecord; fromCache: boolean }
  | { status: 'not_on_route'; train: string; station: string }
  | { status: 'date_mismatch'; train: string; message: string }
  | { status: 'quota_reached' }
  | { status: 'unavailable'; reason: string };

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v : null;
}

function asFiniteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function parseEpochMs(iso: string | null | undefined): number | null {
  if (!iso || typeof iso !== 'string') return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** Extract YYYY-MM-DD in IST (+05:30) from an epoch ms timestamp. */
export function epochToIstDate(epochMs: number): string {
  return new Date(epochMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Extract YYYY-MM-DD in IST (+05:30) from an ISO string. */
export function istDateOfIso(iso: string | null | undefined): string | null {
  const ms = parseEpochMs(iso);
  return ms === null ? null : epochToIstDate(ms);
}

/** Shift a YYYY-MM-DD calendar date by deltaDays using UTC arithmetic. */
export function shiftDateYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

/**
 * Adaptive cache lifetime per (train, runStartDate) based on time until the transfer event:
 *   > 6 h  -> 60 min
 *   1-6 h  -> 15 min
 *   < 1 h  -> 5 min
 */
export function cacheTtlMsForTransfer(transferEventEpoch: number, now: number): number {
  const remainingMs = transferEventEpoch - now;
  if (remainingMs > 6 * HOUR_MS) return 60 * MIN_MS;
  if (remainingMs >= HOUR_MS) return 15 * MIN_MS;
  return 5 * MIN_MS;
}

/**
 * Immediately parse a raw RailCore live response into the slim LiveLegRecord (~1 KB).
 * Never retains, returns, caches, or logs the raw response body.
 */
export function parseLiveLegRecord(
  raw: unknown,
  opts: {
    train: string;
    runStartDate: string;
    transferStation: string;
    fetchedAt: number;
  },
): LiveLegRecord | NotOnRouteError | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const env = raw as Record<string, unknown>;
  if (env.success !== true) return undefined;
  if (!env.data || typeof env.data !== 'object') return undefined;

  const data = env.data as Record<string, unknown>;
  if (!Array.isArray(data.stations)) return undefined;

  const targetCode = opts.transferStation.trim().toUpperCase();
  let transferRaw: Record<string, unknown> | undefined;
  for (const s of data.stations) {
    if (s && typeof s === 'object') {
      const code = (s as Record<string, unknown>).station_code;
      if (typeof code === 'string' && code.trim().toUpperCase() === targetCode) {
        transferRaw = s as Record<string, unknown>;
        break;
      }
    }
  }

  if (!transferRaw) {
    return {
      error: 'NOT_ON_ROUTE',
      train: opts.train,
      station: targetCode,
    };
  }

  const transferSeq = asFiniteNumber(transferRaw.sequence) ?? 0;
  const transferDay = asFiniteNumber(transferRaw.day) ?? 1;

  // Choose the highest-sequence station strictly below transfer.sequence with timing_basis === 'reported'.
  // NEVER use top-level delay_minutes / last_reported_at or 'estimated' / 'predicted' stations.
  let bestReported: Record<string, unknown> | undefined;
  let bestSeq = -Infinity;
  for (const s of data.stations) {
    if (!s || typeof s !== 'object') continue;
    const st = s as Record<string, unknown>;
    if (st.timing_basis !== 'reported') continue;
    const seq = asFiniteNumber(st.sequence);
    if (seq === null || seq >= transferSeq) continue;
    if (seq > bestSeq) {
      bestSeq = seq;
      bestReported = st;
    }
  }

  let reported: LiveLegRecord['reported'] = null;
  if (bestReported) {
    const code = asString(bestReported.station_code)?.toUpperCase() ?? '';
    const hasDeparted = bestReported.has_departed === true;
    const depDelay = asFiniteNumber(bestReported.delay_departure_minutes);
    const arrDelay = asFiniteNumber(bestReported.delay_arrival_minutes);
    const delayMin = hasDeparted ? (depDelay ?? arrDelay) : (arrDelay ?? depDelay);
    const observedAt =
      parseEpochMs(asString(bestReported.last_reported_at)) ??
      parseEpochMs(asString(bestReported.actual_departure)) ??
      parseEpochMs(asString(bestReported.actual_arrival));

    reported = {
      station_code: code,
      sequence: bestSeq,
      delayMin,
      observedAt,
    };
  }

  const cancelRaw =
    data.cancellation && typeof data.cancellation === 'object'
      ? (data.cancellation as Record<string, unknown>)
      : null;

  const freshnessRaw =
    data.freshness && typeof data.freshness === 'object'
      ? (data.freshness as Record<string, unknown>)
      : null;

  const actualArrivalStr = asString(transferRaw.actual_arrival);
  const actualTime = parseEpochMs(actualArrivalStr);
  const hasArrived = transferRaw.has_arrived === true;
  const isFinal = hasArrived || actualArrivalStr !== null;

  const record: LiveLegRecord = {
    train: opts.train,
    runStartDate: asString(data.journey_date) ?? asString(data.start_date) ?? opts.runStartDate,
    fetchedAt: opts.fetchedAt,
    status: asString(data.status) ?? 'UNKNOWN',
    final: isFinal,
    actualTime,
    cancellation: cancelRaw
      ? {
          status: asString(cancelRaw.status) ?? 'UNKNOWN',
          fully_cancelled: cancelRaw.fully_cancelled === true,
        }
      : null,
    transfer: {
      station_code: targetCode,
      sequence: transferSeq,
      day: transferDay,
      scheduled_arrival: asString(transferRaw.scheduled_arrival),
      scheduled_departure: asString(transferRaw.scheduled_departure),
      actual_arrival: actualArrivalStr,
      actual_departure: asString(transferRaw.actual_departure),
      has_arrived: hasArrived,
      has_departed: transferRaw.has_departed === true,
      is_stopping: transferRaw.is_stopping !== false,
      is_diverted: transferRaw.is_diverted === true,
      platform_number: asString(transferRaw.platform_number),
    },
    reported,
    top: {
      delay_minutes: asFiniteNumber(data.delay_minutes),
      last_reported_at: asString(data.last_reported_at),
      freshness_state: asString(freshnessRaw?.state),
      confidence: asString(data.confidence),
      status_text: asString(data.status_text),
      current_station_code: asString(data.current_station_code),
    },
  };

  return record;
}

/**
 * Convert a slim LiveLegRecord into engine Leg + Observation + UI source/debug summaries.
 */
export function recordToLegObservation(
  record: LiveLegRecord,
  role: 'arrival' | 'departure',
  fallbackScheduled: number,
  now: number,
): { leg: Leg & { chain?: string }; obs: Observation; source: LegSourceInfo; debug: LegDebugSummary } {
  const scheduled =
    parseEpochMs(role === 'arrival' ? record.transfer.scheduled_arrival : record.transfer.scheduled_departure) ??
    fallbackScheduled;

  let actual: number | undefined;
  if (role === 'arrival' && record.final) {
    actual = record.actualTime ?? parseEpochMs(record.transfer.actual_arrival) ?? undefined;
  } else if (role === 'departure' && record.transfer.has_departed && record.transfer.actual_departure) {
    actual = parseEpochMs(record.transfer.actual_departure) ?? undefined;
  }

  const extraReasons: string[] = [];
  let disruption: Observation['disruption'];
  if (record.cancellation?.fully_cancelled === true) {
    disruption = 'CANCELLED';
  } else if (record.transfer.is_stopping === false) {
    disruption = 'SKIPS_STATION';
  }
  if (
    record.cancellation &&
    record.cancellation.status !== 'NOT_CANCELLED' &&
    !record.cancellation.fully_cancelled
  ) {
    extraReasons.push(`Cancellation status reported: ${record.cancellation.status}`);
  }

  const leg: Leg & { chain?: string } = { scheduled };
  const obs: Observation = { liveRecord: record };
  if (actual !== undefined) {
    leg.actual = actual;
    obs.actual = actual;
  }
  if (disruption !== undefined) {
    leg.disruption = disruption;
    obs.disruption = disruption;
  }

  let source: LegSourceInfo;
  let assumed = false;

  if (record.reported && record.reported.delayMin !== null && record.reported.observedAt !== null) {
    leg.delayMin = record.reported.delayMin;
    leg.observedAt = record.reported.observedAt;
    const chain = chainKey(record.reported.station_code, record.transfer.station_code);
    leg.chain = chain;

    obs.delayMin = record.reported.delayMin;
    obs.observedAt = record.reported.observedAt;
    obs.chain = chain;

    source = {
      dataSource: 'live',
      observedAt: record.reported.observedAt,
      ageMin: Math.max(0, Math.round((now - record.reported.observedAt) / MIN_MS)),
      station: record.reported.station_code,
      delayMin: record.reported.delayMin,
      estimated: false,
    };
  } else if (role === 'departure') {
    // Onward train assumption (see docs/LIVE_RAILCORE.md):
    // when Train 2 has no reported station, assume on time with age ASSUMED_AGE_MIN (31 min)
    // so the engine marks it 'blind' and blocks SAFE unless P >= 0.98.
    const observedAt = record.fetchedAt - ASSUMED_AGE_MIN * MIN_MS;
    leg.delayMin = 0;
    leg.observedAt = observedAt;
    obs.delayMin = 0;
    obs.observedAt = observedAt;
    assumed = true;
    extraReasons.push('No live report for Train 2: assuming it runs on time (low confidence)');

    source = {
      dataSource: 'live',
      observedAt,
      ageMin: ASSUMED_AGE_MIN,
      estimated: false,
      assumed: true,
      noReport: true,
    };
  } else {
    // Arriving train keeps the engine's no-data behaviour
    source = {
      dataSource: 'live',
      estimated: false,
      noReport: true,
    };
  }

  const debug: LegDebugSummary = {
    topDelayMin: record.top.delay_minutes,
    topLastReportedAt: record.top.last_reported_at,
    freshnessState: record.top.freshness_state,
    confidence: record.top.confidence,
    status: record.status,
    statusText: record.top.status_text,
    currentStationCode: record.top.current_station_code,
    cancellationStatus: record.cancellation?.status ?? null,
    fullyCancelled: record.cancellation?.fully_cancelled === true,
    runStartDate: record.runStartDate,
    platformNumber: record.transfer.platform_number,
    isDiverted: record.transfer.is_diverted,
    ...(assumed ? { assumed: true } : {}),
    ...(extraReasons.length > 0 ? { extraReasons } : {}),
  };

  obs.source = source;
  obs.debug = debug;

  return { leg, obs, source, debug };
}

/**
 * Pure parser matching docs/LIVE_RAILCORE.md.
 * Immediately strips the raw response down to LiveLegRecord.
 */
export function parseRailcoreLive(
  raw: unknown,
  opts: {
    train?: string;
    runStartDate?: string;
    transferStation: string;
    role: 'arrival' | 'departure';
    fetchedAt: number;
    fallbackScheduled?: number;
  },
): ParsedRailcoreLive | NotOnRouteError | undefined {
  const train =
    opts.train ??
    (raw && typeof raw === 'object' && (raw as { data?: { train_number?: string } }).data?.train_number
      ? String((raw as { data: { train_number: string } }).data.train_number)
      : '');
  const runStartDate =
    opts.runStartDate ??
    (raw && typeof raw === 'object' && (raw as { data?: { journey_date?: string } }).data?.journey_date
      ? String((raw as { data: { journey_date: string } }).data.journey_date)
      : epochToIstDate(opts.fetchedAt));

  const parsed = parseLiveLegRecord(raw, {
    train,
    runStartDate,
    transferStation: opts.transferStation,
    fetchedAt: opts.fetchedAt,
  });
  if (!parsed) return undefined;
  if ('error' in parsed) return parsed;

  const converted = recordToLegObservation(
    parsed,
    opts.role,
    opts.fallbackScheduled ?? opts.fetchedAt,
    opts.fetchedAt,
  );
  return { record: parsed, ...converted };
}

export interface RailCoreClientOptions {
  apiKey?: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  dailyCap?: number;
  timeoutMs?: number;
  maxRetries?: number;
  breakerThreshold?: number;
  breakerOpenMs?: number;
  /** Path to persist daily quota counter as JSON. Pass false to disable disk persistence. */
  quotaFilePath?: string | false;
}

export const DEFAULT_QUOTA_FILE = '.data/railcore-quota.json';

interface CacheEntry {
  record: LiveLegRecord;
  expiresAt: number;
}

/**
 * HTTP client for RailCore with:
 * - Slim LiveLegRecord caching keyed by (train, runStartDate)
 * - Adaptive TTL (>6h: 60m, 1-6h: 15m, <1h: 5m)
 * - In-flight coalescing + single-request queue (one request at a time)
 * - 4 s timeout + at most 1 retry
 * - Circuit breaker (3 failures -> open for 5 min)
 * - Daily cap (80 calls -> stops live calls)
 * - Never logs API keys or raw response bodies
 */
export class RailCoreClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly dailyCap: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly breakerThreshold: number;
  private readonly breakerOpenMs: number;
  private readonly apiKeyOverride?: string;
  private readonly quotaFilePath: string | null;

  private readonly cache = new Map<string, CacheEntry>();
  /** Cache of (train, station) -> transfer station day offset so repeat lookups skip the extra probe. */
  private readonly stationDayCache = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<FetchLiveOutcome>>();
  private queue: Promise<void> = Promise.resolve();

  private consecutiveFailures = 0;
  private breakerOpenUntil = 0;
  private counterDay = '';
  private dailyCount = 0;

  constructor(opts: RailCoreClientOptions = {}) {
    this.apiKeyOverride = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? process.env.RAILCORE_BASE_URL ?? RAILCORE_BASE_URL).replace(/\/+$/, '');
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
    this.nowFn = opts.nowFn ?? Date.now;
    this.dailyCap = opts.dailyCap ?? DAILY_CALL_CAP;
    this.timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.maxRetries = opts.maxRetries ?? MAX_RETRIES;
    this.breakerThreshold = opts.breakerThreshold ?? BREAKER_FAILURE_THRESHOLD;
    this.breakerOpenMs = opts.breakerOpenMs ?? BREAKER_OPEN_MS;

    if (opts.quotaFilePath === false) {
      this.quotaFilePath = null;
    } else if (typeof opts.quotaFilePath === 'string') {
      this.quotaFilePath = opts.quotaFilePath;
    } else if (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') {
      this.quotaFilePath = null;
    } else {
      this.quotaFilePath = resolve(process.cwd(), process.env.RAILCORE_QUOTA_FILE ?? DEFAULT_QUOTA_FILE);
    }
  }

  private getApiKey(): string | undefined {
    const key = this.apiKeyOverride ?? process.env.RAILCORE_API_KEY;
    return key && key.trim().length > 0 ? key.trim() : undefined;
  }

  private readQuotaFile(): { day: string; count: number } | null {
    if (!this.quotaFilePath) return null;
    try {
      const raw = readFileSync(this.quotaFilePath, 'utf8');
      const parsed = JSON.parse(raw) as { day?: unknown; count?: unknown };
      if (typeof parsed.day === 'string' && typeof parsed.count === 'number' && Number.isFinite(parsed.count) && parsed.count >= 0) {
        return { day: parsed.day, count: Math.floor(parsed.count) };
      }
      return null;
    } catch {
      return null;
    }
  }

  private writeQuotaFile(day: string, count: number): void {
    if (!this.quotaFilePath) return;
    try {
      mkdirSync(dirname(this.quotaFilePath), { recursive: true });
      writeFileSync(this.quotaFilePath, JSON.stringify({ day, count }, null, 2) + '\n', 'utf8');
    } catch {
      // Ignore read-only filesystem errors (e.g. Lambda outside /tmp)
    }
  }

  private rolloverDailyCounter(now: number): void {
    const day = epochToIstDate(now);
    const persisted = this.readQuotaFile();
    if (persisted && persisted.day === day) {
      this.counterDay = day;
      this.dailyCount = Math.max(this.counterDay === day ? this.dailyCount : 0, persisted.count);
      return;
    }
    if (this.counterDay !== day) {
      this.counterDay = day;
      this.dailyCount = 0;
      if (persisted && persisted.day !== day) {
        this.writeQuotaFile(day, 0);
      }
    }
  }

  private incrementDailyCount(now: number): void {
    this.rolloverDailyCounter(now);
    this.dailyCount++;
    this.writeQuotaFile(this.counterDay, this.dailyCount);
  }

  public getDailyUsage(now: number = this.nowFn()): { day: string; count: number; cap: number } {
    this.rolloverDailyCounter(now);
    return { day: this.counterDay, count: this.dailyCount, cap: this.dailyCap };
  }

  public getCacheEntry(train: string, runStartDate: string, now: number = this.nowFn()): LiveLegRecord | undefined {
    const key = `${train}#${runStartDate}`;
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.cache.delete(key);
      return undefined;
    }
    return entry.record;
  }

  /**
   * Perform a single authenticated GET request to RailCore counted against the shared
   * daily cap (used by both /trains/{train}/live and /stations/{code}/live).
   * Never logs the API key or raw response body.
   */
  public async fetchEndpointJson(pathWithQuery: string): Promise<
    | { status: 'ok'; body: unknown; fetchedAt: number }
    | { status: 'quota_reached' }
    | { status: 'unavailable'; reason: string }
  > {
    const tNow = this.nowFn();
    if (tNow < this.breakerOpenUntil) {
      return { status: 'unavailable', reason: 'Circuit breaker open' };
    }
    this.rolloverDailyCounter(tNow);
    if (this.dailyCount >= this.dailyCap) {
      return { status: 'quota_reached' };
    }
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { status: 'unavailable', reason: 'RAILCORE_API_KEY not configured' };
    }

    const url = `${this.baseUrl}${pathWithQuery.startsWith('/') ? '' : '/'}${pathWithQuery}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      this.incrementDailyCount(this.nowFn());
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: { 'X-RailCore-Key': apiKey },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        this.recordFailure();
        return { status: 'unavailable', reason: `HTTP ${res.status}` };
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        this.recordFailure();
        return { status: 'unavailable', reason: 'Invalid JSON response' };
      }
      this.consecutiveFailures = 0;
      return { status: 'ok', body, fetchedAt: this.nowFn() };
    } catch (err) {
      clearTimeout(timer);
      this.recordFailure();
      return {
        status: 'unavailable',
        reason: err instanceof Error && err.name === 'AbortError' ? 'Timeout' : 'Network error',
      };
    }
  }

  public getCachedStationDay(train: string, station: string): number | undefined {
    return this.stationDayCache.get(`${train}#${station.trim().toUpperCase()}`);
  }

  private setCachedStationDay(train: string, station: string, day: number): void {
    if (Number.isFinite(day) && day >= 1) {
      this.stationDayCache.set(`${train}#${station.trim().toUpperCase()}`, Math.floor(day));
    }
  }

  private setCacheEntry(requestedDate: string, record: LiveLegRecord, transferEventEpoch: number, now: number): void {
    const ttlMs = cacheTtlMsForTransfer(transferEventEpoch, now);
    const entry: CacheEntry = { record, expiresAt: now + ttlMs };
    this.cache.set(`${record.train}#${record.runStartDate}`, entry);
    if (requestedDate !== record.runStartDate) {
      this.cache.set(`${record.train}#${requestedDate}`, entry);
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async fetchSingleDate(opts: {
    train: string;
    runStartDate: string;
    transferStation: string;
    transferEventEpoch: number;
    bypassCache: boolean;
  }): Promise<FetchLiveOutcome> {
    const now = this.nowFn();
    const cacheKey = `${opts.train}#${opts.runStartDate}`;

    if (!opts.bypassCache) {
      const cached = this.getCacheEntry(opts.train, opts.runStartDate, now);
      if (cached) {
        return { status: 'ok', record: cached, fromCache: true };
      }
    }

    const existing = this.inFlight.get(cacheKey);
    if (existing) {
      return existing;
    }

    const promise = this.enqueue(async (): Promise<FetchLiveOutcome> => {
      const tNow = this.nowFn();
      if (!opts.bypassCache) {
        const cached = this.getCacheEntry(opts.train, opts.runStartDate, tNow);
        if (cached) return { status: 'ok', record: cached, fromCache: true };
      }

      if (tNow < this.breakerOpenUntil) {
        return { status: 'unavailable', reason: 'Circuit breaker open' };
      }

      this.rolloverDailyCounter(tNow);
      if (this.dailyCount >= this.dailyCap) {
        return { status: 'quota_reached' };
      }

      const apiKey = this.getApiKey();
      if (!apiKey) {
        return { status: 'unavailable', reason: 'RAILCORE_API_KEY not configured' };
      }

      // Note: intentionally do NOT pass max_age
      const url = `${this.baseUrl}/trains/${encodeURIComponent(opts.train)}/live?date=${encodeURIComponent(opts.runStartDate)}`;

      let lastErr = 'Request failed';
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        this.rolloverDailyCounter(this.nowFn());
        if (this.dailyCount >= this.dailyCap) {
          return { status: 'quota_reached' };
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          this.incrementDailyCount(this.nowFn());
          const res = await this.fetchFn(url, {
            method: 'GET',
            headers: { 'X-RailCore-Key': apiKey },
            signal: controller.signal,
          });
          clearTimeout(timer);

          if (res.status === 404) {
            this.consecutiveFailures = 0;
            return { status: 'date_mismatch', train: opts.train, message: `No run found for train ${opts.train} on ${opts.runStartDate}` };
          }
          if (res.status >= 400 && res.status < 500) {
            this.recordFailure();
            return { status: 'unavailable', reason: `HTTP ${res.status}` };
          }
          if (!res.ok) {
            lastErr = `HTTP ${res.status}`;
            if (attempt < this.maxRetries) continue;
            this.recordFailure();
            return { status: 'unavailable', reason: lastErr };
          }

          let raw: unknown;
          try {
            raw = await res.json();
          } catch {
            this.recordFailure();
            return { status: 'unavailable', reason: 'Invalid JSON response' };
          }

          const fetchedAt = this.nowFn();
          // Immediately parse into slim LiveLegRecord; raw goes out of scope immediately.
          const parsed = parseLiveLegRecord(raw, {
            train: opts.train,
            runStartDate: opts.runStartDate,
            transferStation: opts.transferStation,
            fetchedAt,
          });

          if (!parsed) {
            this.recordFailure();
            return { status: 'unavailable', reason: 'Malformed RailCore payload' };
          }
          if ('error' in parsed) {
            this.consecutiveFailures = 0;
            return { status: 'not_on_route', train: parsed.train, station: parsed.station };
          }

          this.consecutiveFailures = 0;
          this.setCachedStationDay(opts.train, opts.transferStation, parsed.transfer.day);
          this.setCacheEntry(opts.runStartDate, parsed, opts.transferEventEpoch, fetchedAt);
          return { status: 'ok', record: parsed, fromCache: false };
        } catch (err) {
          clearTimeout(timer);
          lastErr = err instanceof Error && err.name === 'AbortError' ? 'Timeout' : 'Network error';
          if (attempt < this.maxRetries) continue;
          this.recordFailure();
          return { status: 'unavailable', reason: lastErr };
        }
      }

      this.recordFailure();
      return { status: 'unavailable', reason: lastErr };
    }).finally(() => {
      this.inFlight.delete(cacheKey);
    });

    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  private recordFailure(): void {
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.breakerThreshold) {
      this.breakerOpenUntil = this.nowFn() + this.breakerOpenMs;
    }
  }

  /**
   * Fetch live status for a train at its transfer station with run-date resolution:
   * 1. Check cached (train, station) -> day to jump straight to D - (day - 1) if known.
   * 2. Otherwise start with D (the transfer date).
   * 3. If the call says "no run found" (404 / date_mismatch), try D - 1, then D - 2.
   * 4. Read transfer.day from the response; if day > 1 and the transfer entry's scheduled IST date
   *    doesn't match D, refetch with D - (day - 1) and validate.
   */
  public async fetchTrainLive(opts: {
    train: string;
    transferStation: string;
    role: 'arrival' | 'departure';
    tripTransferDateYmd: string;
    transferEventEpoch: number;
    runStartDate?: string;
    bypassCache?: boolean;
  }): Promise<FetchLiveOutcome> {
    const D = opts.tripTransferDateYmd;
    const tried = new Set<string>();

    const cachedDay = this.getCachedStationDay(opts.train, opts.transferStation);
    const derivedInitial =
      opts.runStartDate ??
      (cachedDay && cachedDay > 1 ? shiftDateYmd(D, -(cachedDay - 1)) : D);

    const tryDate = async (date: string): Promise<FetchLiveOutcome> => {
      tried.add(date);
      return this.fetchSingleDate({
        train: opts.train,
        runStartDate: date,
        transferStation: opts.transferStation,
        transferEventEpoch: opts.transferEventEpoch,
        bypassCache: opts.bypassCache === true,
      });
    };

    let current = await tryDate(derivedInitial);

    // If "no run found" (date_mismatch / 404), try D - 1, then D - 2
    if (current.status === 'date_mismatch' && !opts.runStartDate) {
      for (const offset of [-1, -2]) {
        const fallbackDate = shiftDateYmd(D, offset);
        if (tried.has(fallbackDate)) continue;
        const attempt = await tryDate(fallbackDate);
        if (attempt.status !== 'date_mismatch') {
          current = attempt;
          break;
        }
      }
    }

    if (current.status !== 'ok') return current;

    const record = current.record;
    const schedIso = opts.role === 'arrival' ? record.transfer.scheduled_arrival : record.transfer.scheduled_departure;
    const schedDate = istDateOfIso(schedIso);

    if (!opts.runStartDate && record.transfer.day > 1 && schedDate !== D) {
      const correctedDate = shiftDateYmd(D, -(record.transfer.day - 1));
      if (!tried.has(correctedDate)) {
        const second = await tryDate(correctedDate);
        if (second.status !== 'ok') return second;

        const secondSchedIso =
          opts.role === 'arrival'
            ? second.record.transfer.scheduled_arrival
            : second.record.transfer.scheduled_departure;
        const secondSchedDate = istDateOfIso(secondSchedIso);
        if (secondSchedDate !== D) {
          return {
            status: 'date_mismatch',
            train: opts.train,
            message: `Train ${opts.train} run starting ${correctedDate} does not reach ${opts.transferStation} on ${D}`,
          };
        }
        return second;
      }
    }

    return current;
  }
}

export function buildUnavailableObservation(
  quotaReached: boolean,
  train: string,
): { obs: Observation; source: LegSourceInfo; debug: LegDebugSummary } {
  const reason = quotaReached ? 'live quota reached today' : `Live feed unavailable for Train ${train}`;
  const source: LegSourceInfo = {
    dataSource: 'live',
    estimated: false,
    unavailable: true,
    ...(quotaReached ? { quotaReached: true } : {}),
  };
  const debug: LegDebugSummary = {
    topDelayMin: null,
    topLastReportedAt: null,
    freshnessState: null,
    confidence: null,
    status: quotaReached ? 'QUOTA_REACHED' : 'UNAVAILABLE',
    statusText: reason,
    currentStationCode: null,
    cancellationStatus: null,
    fullyCancelled: false,
    extraReasons: [reason],
  };
  const obs: Observation = { source, debug };
  return { obs, source, debug };
}
