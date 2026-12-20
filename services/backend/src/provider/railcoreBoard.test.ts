import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RailCoreClient } from './railcore';
import {
  BOARD_CACHE_TTL_MS,
  parseRailcoreBoard,
  RailCoreBoardService,
  selectLiveAlternatives,
} from './railcoreBoard';

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;

function makeBoardResponse(trains: unknown[]) {
  return {
    success: true,
    data: {
      station_code: 'CNB',
      window_hours: 8,
      trains,
    },
    meta: { api_version: 'v1' },
  };
}

describe('parseRailcoreBoard & selectLiveAlternatives', () => {
  // Raw RailCore responses are not committed (RailCore terms; fixtures/raw/ was deleted). Runs only where it exists locally.
  it.skipIf(!existsSync(resolve(__dirname, '../../../../fixtures/raw/sample_board_cnb.json')))('parses real sample_board_cnb.json into slim entries with no raw fields', () => {
    const raw = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../fixtures/raw/sample_board_cnb.json'), 'utf8'),
    );
    const slim = parseRailcoreBoard(raw);
    expect(slim).toBeDefined();
    expect(slim!.length).toBeGreaterThan(0);
    expect(slim![0]).not.toHaveProperty('notes');
    expect(slim![0]).not.toHaveProperty('cancellation');
  });

  it('excludes cancelled, departed, terminating, and Train 2; returns top 3 sorted with no catch probability', () => {
    const now = Date.parse('2026-12-20T12:00:00+05:30');
    const predictedArrival = Date.parse('2026-12-20T13:00:00+05:30');
    const raw = makeBoardResponse([
      // Terminates at CNB -> excluded
      {
        train_number: '64630',
        train_name: 'MEMU',
        scheduled_arrival: '2026-12-20T13:20:00+05:30',
        stop_type: 'DESTINATION',
        status: 'ON_ROUTE',
        cancellation: { status: 'NOT_CANCELLED', fully_cancelled: false },
      },
      // Cancelled -> excluded
      {
        train_number: '15483',
        train_name: 'SIKKIM EXP',
        scheduled_departure: '2026-12-20T13:30:00+05:30',
        estimated_departure: '2026-12-20T13:30:00+05:30',
        status: 'CANCELLED',
        cancellation: { status: 'CANCELLED', fully_cancelled: true },
      },
      // Already departed -> excluded
      {
        train_number: '11111',
        train_name: 'LEFT EXP',
        scheduled_departure: '2026-12-20T13:25:00+05:30',
        estimated_departure: '2026-12-20T13:25:00+05:30',
        current_station_code: 'CNB',
        departed_current_station: true,
        status: 'ON_ROUTE',
        cancellation: { status: 'NOT_CANCELLED', fully_cancelled: false },
      },
      // User's own Train 2 -> excluded
      {
        train_number: '12307',
        train_name: 'JODHPUR EXP',
        scheduled_departure: '2026-12-20T13:35:00+05:30',
        estimated_departure: '2026-12-20T13:35:00+05:30',
        status: 'ON_ROUTE',
        cancellation: { status: 'NOT_CANCELLED', fully_cancelled: false },
      },
      // Too tight (13:05 < 13:00 + 10 min) -> excluded
      {
        train_number: '22222',
        train_name: 'TOO EARLY',
        scheduled_departure: '2026-12-20T13:05:00+05:30',
        estimated_departure: '2026-12-20T13:05:00+05:30',
        status: 'ON_ROUTE',
        cancellation: { status: 'NOT_CANCELLED', fully_cancelled: false },
      },
      // Eligible #2 (14:00)
      {
        train_number: '33333',
        train_name: 'SECOND OPT',
        scheduled_departure: '2026-12-20T13:50:00+05:30',
        estimated_departure: '2026-12-20T14:00:00+05:30',
        departure_delay_minutes: 10,
        platform_number: '4',
        last_reported_at: '2026-12-20T11:50:00+05:30',
        destination_station_name: 'New Delhi',
        status: 'ON_ROUTE',
        cancellation: { status: 'NOT_CANCELLED', fully_cancelled: false },
      },
      // Eligible #1 (13:20)
      {
        train_number: '44444',
        train_name: 'FIRST OPT',
        scheduled_departure: '2026-12-20T13:20:00+05:30',
        estimated_departure: '2026-12-20T13:20:00+05:30',
        departure_delay_minutes: 0,
        platform_number: '1',
        status: 'NOT_STARTED',
        cancellation: { status: 'NOT_CANCELLED', fully_cancelled: false },
      },
      // Eligible #3 (14:30) and #4 (15:00) -> only first 3 returned
      {
        train_number: '55555',
        train_name: 'THIRD OPT',
        scheduled_departure: '2026-12-20T14:30:00+05:30',
        estimated_departure: '2026-12-20T14:30:00+05:30',
        status: 'ON_ROUTE',
      },
      {
        train_number: '66666',
        train_name: 'FOURTH OPT',
        scheduled_departure: '2026-12-20T15:00:00+05:30',
        estimated_departure: '2026-12-20T15:00:00+05:30',
        status: 'ON_ROUTE',
      },
    ]);

    const slim = parseRailcoreBoard(raw)!;
    const alts = selectLiveAlternatives(slim, {
      stationCode: 'CNB',
      excludeTrain: '12307',
      predictedArrivalMs: predictedArrival,
      transferMin: 10,
      now,
    });

    expect(alts.map((a) => a.train_number)).toEqual(['44444', '33333', '55555']);
    expect(alts[0].sourceLabel).toBe('RailCore estimate');
    expect(alts[1].ageMin).toBe(10);
    expect(alts[1].departure_delay_minutes).toBe(10);
    expect(alts[1].platform_number).toBe('4');
    // Must NEVER contain a catch probability
    expect('prob' in alts[0]).toBe(false);
    expect('catchProb' in alts[0]).toBe(false);
  });

  it('handles missing/null fields and none catchable', () => {
    const now = Date.parse('2026-12-20T12:00:00+05:30');
    expect(parseRailcoreBoard(null)).toBeUndefined();
    expect(parseRailcoreBoard({ success: false })).toBeUndefined();

    const slim = parseRailcoreBoard(
      makeBoardResponse([{ train_number: '12001', estimated_departure: null, scheduled_departure: null }]),
    )!;
    expect(
      selectLiveAlternatives(slim, {
        stationCode: 'CNB',
        excludeTrain: '99999',
        predictedArrivalMs: now,
        transferMin: 10,
        now,
      }),
    ).toEqual([]);
  });
});

describe('RailCoreBoardService caching, 8h gate & daily quota', () => {
  it('skips API call when arrival is > 8 h away, caches for 10 min, and counts against daily cap', async () => {
    let clock = Date.parse('2026-12-20T12:00:00+05:30');
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toContain('/stations/CNB/live?window_hours=8');
      return new Response(
        JSON.stringify(
          makeBoardResponse([
            {
              train_number: '44444',
              train_name: 'FIRST OPT',
              scheduled_departure: '2026-12-20T14:00:00+05:30',
              estimated_departure: '2026-12-20T14:00:00+05:30',
              status: 'ON_ROUTE',
            },
          ]),
        ),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const client = new RailCoreClient({
      apiKey: 'test-key',
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => clock,
      quotaFilePath: false,
    });
    const boardService = new RailCoreBoardService(client);

    // > 8 h away -> no API call
    const far = await boardService.getAlternativesForTrip({
      stationCode: 'CNB',
      excludeTrain: '12307',
      predictedArrivalMs: clock + 9 * HOUR_MS,
      transferMin: 10,
      now: clock,
    });
    expect(far.alternatives).toEqual([]);
    expect(far.note).toBe('Alternatives appear within 8 hours of arrival');
    expect(fetchMock).toHaveBeenCalledTimes(0);

    // Within 8 h -> 1 API call counted against daily cap
    const r1 = await boardService.getAlternativesForTrip({
      stationCode: 'CNB',
      excludeTrain: '12307',
      predictedArrivalMs: clock + HOUR_MS,
      transferMin: 10,
      now: clock,
    });
    expect(r1.alternatives).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(client.getDailyUsage(clock).count).toBe(1);

    // Shared cache hit within 10 min -> still 1 API call
    clock += BOARD_CACHE_TTL_MS - 30_000;
    const r2 = await boardService.getAlternativesForTrip({
      stationCode: 'CNB',
      excludeTrain: '99999',
      predictedArrivalMs: clock + 30 * MIN_MS,
      transferMin: 10,
      now: clock,
    });
    expect(r2.alternatives).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 10 min cache expires -> refreshes
    clock += 60_000;
    await boardService.getAlternativesForTrip({
      stationCode: 'CNB',
      excludeTrain: '99999',
      predictedArrivalMs: clock + 30 * MIN_MS,
      transferMin: 10,
      now: clock,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(client.getDailyUsage(clock).count).toBe(2);
  });
});
