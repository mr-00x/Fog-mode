import type { LiveAlternative } from '@fog/core';
import type { RailCoreClient } from './railcore';

export const BOARD_CACHE_TTL_MS = 10 * 60_000;
const MIN_MS = 60_000;
const EIGHT_HOURS_MS = 8 * 60 * MIN_MS;

export interface BoardTrainSlim {
  train_number: string;
  train_name: string;
  scheduled_departure: string | null;
  estimated_departure: string | null;
  departure_delay_minutes: number | null;
  timing_basis: string | null;
  last_reported_at: string | null;
  platform_number: string | null;
  status: string;
  cancelled: boolean;
  destination_station_name: string | null;
  stop_type: string | null;
  current_station_code: string | null;
  departed_current_station: boolean;
}

export interface BoardCacheEntry {
  stationCode: string;
  fetchedAt: number;
  expiresAt: number;
  trains: BoardTrainSlim[];
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v : null;
}

function asFiniteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function parseEpochMs(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Immediately parse a raw RailCore GET /v1/stations/{code}/live?window_hours=8 response
 * into slim BoardTrainSlim entries. Never retains, caches, or logs the raw body.
 */
export function parseRailcoreBoard(raw: unknown): BoardTrainSlim[] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const env = raw as Record<string, unknown>;
  if (env.success !== true || !env.data || typeof env.data !== 'object') return undefined;
  const data = env.data as Record<string, unknown>;
  if (!Array.isArray(data.trains)) return undefined;

  const slim: BoardTrainSlim[] = [];
  for (const item of data.trains) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    const trainNumber = asString(t.train_number);
    if (!trainNumber) continue;

    const cancelObj =
      t.cancellation && typeof t.cancellation === 'object'
        ? (t.cancellation as Record<string, unknown>)
        : null;
    const status = asString(t.status) ?? 'UNKNOWN';
    const cancelled =
      cancelObj?.fully_cancelled === true ||
      cancelObj?.status === 'CANCELLED' ||
      status.toUpperCase() === 'CANCELLED';

    slim.push({
      train_number: trainNumber,
      train_name: asString(t.extended_train_name) ?? asString(t.train_name) ?? trainNumber,
      scheduled_departure: asString(t.scheduled_departure),
      estimated_departure: asString(t.estimated_departure),
      departure_delay_minutes: asFiniteNumber(t.departure_delay_minutes),
      timing_basis: asString(t.timing_basis),
      last_reported_at: asString(t.last_reported_at),
      platform_number: asString(t.platform_number),
      status,
      cancelled,
      destination_station_name: asString(t.destination_station_name),
      stop_type: asString(t.stop_type),
      current_station_code: asString(t.current_station_code),
      departed_current_station: t.departed_current_station === true,
    });
  }

  return slim;
}

/**
 * Pick the next `limit` (default 3) catchable onward trains from the slim station board.
 * Excludes cancelled trains, trains that terminate here (no departure), the user's own Train 2,
 * and trains that have already departed.
 * Never attaches a catch probability — times are strictly labeled "RailCore estimate".
 */
export function selectLiveAlternatives(
  trains: BoardTrainSlim[],
  opts: {
    stationCode: string;
    excludeTrain: string;
    predictedArrivalMs: number;
    transferMin: number;
    now: number;
    limit?: number;
  },
): LiveAlternative[] {
  const station = opts.stationCode.trim().toUpperCase();
  const minDepMs = opts.predictedArrivalMs + opts.transferMin * MIN_MS;
  const limit = opts.limit ?? 3;

  const eligible: Array<{ depMs: number; item: LiveAlternative }> = [];

  for (const t of trains) {
    if (t.cancelled) continue;
    if (t.train_number === opts.excludeTrain) continue;
    if (t.stop_type === 'DESTINATION') continue;

    // Exclude trains that have already left this station
    if (t.status.toUpperCase() === 'DEPARTED') continue;
    if (
      t.current_station_code &&
      t.current_station_code.trim().toUpperCase() === station &&
      t.departed_current_station
    ) {
      continue;
    }

    const depIso = t.estimated_departure ?? t.scheduled_departure;
    const depMs = parseEpochMs(depIso);
    if (depMs === null) continue;
    if (depMs < opts.now) continue; // already departed by clock
    if (depMs < minDepMs) continue; // cannot make transfer window

    const reportedMs = parseEpochMs(t.last_reported_at);
    const ageMin = reportedMs !== null ? Math.max(0, Math.round((opts.now - reportedMs) / MIN_MS)) : null;

    eligible.push({
      depMs,
      item: {
        train_number: t.train_number,
        train_name: t.train_name,
        scheduled_departure: t.scheduled_departure,
        estimated_departure: t.estimated_departure,
        departure_delay_minutes: t.departure_delay_minutes,
        timing_basis: t.timing_basis,
        last_reported_at: t.last_reported_at,
        platform_number: t.platform_number,
        status: t.status,
        cancelled: false,
        destination_station_name: t.destination_station_name,
        sourceLabel: 'RailCore estimate',
        ageMin,
      },
    });
  }

  eligible.sort((a, b) => a.depMs - b.depMs);
  return eligible.slice(0, limit).map((e) => e.item);
}

/**
 * Shared 10-minute cache for GET /v1/stations/{code}/live?window_hours=8.
 * Reuses RailCoreClient's API key, timeout, circuit breaker, and daily quota counter.
 */
export class RailCoreBoardService {
  private readonly cache = new Map<string, BoardCacheEntry>();

  constructor(private readonly client: RailCoreClient) {}

  public async getBoard(
    stationCode: string,
    now: number = Date.now(),
  ): Promise<
    | { status: 'ok'; trains: BoardTrainSlim[]; fromCache: boolean }
    | { status: 'quota_reached' }
    | { status: 'unavailable'; reason: string }
  > {
    const code = stationCode.trim().toUpperCase();
    const cached = this.cache.get(code);
    if (cached && cached.expiresAt > now) {
      return { status: 'ok', trains: cached.trains, fromCache: true };
    }

    const res = await this.client.fetchEndpointJson(
      `/stations/${encodeURIComponent(code)}/live?window_hours=8`,
    );
    if (res.status !== 'ok') return res;

    const slim = parseRailcoreBoard(res.body);
    if (!slim) {
      return { status: 'unavailable', reason: 'Malformed station board payload' };
    }

    this.cache.set(code, {
      stationCode: code,
      fetchedAt: res.fetchedAt,
      expiresAt: res.fetchedAt + BOARD_CACHE_TTL_MS,
      trains: slim,
    });
    return { status: 'ok', trains: slim, fromCache: false };
  }

  public async getAlternativesForTrip(opts: {
    stationCode: string;
    excludeTrain: string;
    predictedArrivalMs: number;
    transferMin: number;
    now: number;
  }): Promise<{ alternatives: LiveAlternative[]; note?: string }> {
    if (opts.predictedArrivalMs - opts.now > EIGHT_HOURS_MS) {
      return { alternatives: [], note: 'Alternatives appear within 8 hours of arrival' };
    }

    const board = await this.getBoard(opts.stationCode, opts.now);
    if (board.status === 'quota_reached') {
      return { alternatives: [], note: 'live quota reached today' };
    }
    if (board.status === 'unavailable') {
      return { alternatives: [], note: `Station board unavailable for ${opts.stationCode}` };
    }

    const alternatives = selectLiveAlternatives(board.trains, opts);
    if (alternatives.length === 0) {
      return { alternatives: [], note: 'No catchable alternatives found on the station board right now' };
    }
    return { alternatives };
  }
}
