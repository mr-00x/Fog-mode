import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { describe, expect, it, vi } from 'vitest';
import { istToEpoch, type State, type TripRecord } from '@fog/core';
import { createAppHandler } from '../api';
import type { AlertNotifier } from '../alerts';
import { evaluateTrip } from '../checker';
import { MemoryTripStore } from '../db';
import { LiveProvider } from './live';
import {
  ASSUMED_AGE_MIN,
  cacheTtlMsForTransfer,
  DAILY_CALL_CAP,
  LIVE_MODE_LABEL,
  parseLiveLegRecord,
  parseRailcoreLive,
  RailCoreClient,
} from './railcore';
import { simProvider } from './sim';

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;

function makeSyntheticEnvelope(overrides: Record<string, unknown> = {}, stations?: unknown[]) {
  return {
    success: true,
    data: {
      train_number: '12301',
      journey_date: '2026-12-19',
      status: 'RUNNING',
      cancellation: { status: 'NOT_CANCELLED', fully_cancelled: false },
      delay_minutes: 99, // MUST be ignored as observation
      last_reported_at: '2026-12-20T01:00:00.000+05:30', // MUST be ignored as observation
      freshness: { state: 'fresh', age_seconds: 5 },
      confidence: 'high',
      status_text: 'Running 99 minutes late',
      current_station_code: 'PRYJ',
      stations: stations ?? [
        {
          station_code: 'HWH',
          sequence: 1,
          day: 1,
          scheduled_departure: '2026-12-19T16:50:00.000+05:30',
          delay_departure_minutes: -15,
          has_arrived: false,
          has_departed: true,
          is_stopping: true,
          is_diverted: false,
          timing_basis: 'estimated',
        },
        {
          station_code: 'SEB',
          sequence: 50,
          day: 1,
          scheduled_arrival: '2026-12-19T23:24:00.000+05:30',
          scheduled_departure: '2026-12-19T23:24:00.000+05:30',
          actual_arrival: '2026-12-19T23:34:00.000+05:30',
          actual_departure: '2026-12-19T23:35:00.000+05:30',
          last_reported_at: '2026-12-19T23:35:00.000+05:30',
          delay_arrival_minutes: 10,
          delay_departure_minutes: 11,
          has_arrived: true,
          has_departed: true,
          is_stopping: false,
          is_diverted: false,
          timing_basis: 'reported',
        },
        {
          station_code: 'PRYJ',
          sequence: 100,
          day: 2,
          scheduled_arrival: '2026-12-20T02:00:00.000+05:30',
          delay_arrival_minutes: -15, // misleading estimated station MUST be ignored
          has_arrived: true,
          has_departed: false,
          is_stopping: true,
          is_diverted: false,
          timing_basis: 'estimated',
        },
        {
          station_code: 'FTP',
          sequence: 120,
          day: 2,
          scheduled_arrival: '2026-12-20T03:30:00.000+05:30',
          delay_arrival_minutes: 45, // predicted station MUST be ignored
          has_arrived: false,
          has_departed: false,
          is_stopping: true,
          is_diverted: false,
          timing_basis: 'predicted',
        },
        {
          station_code: 'CNB',
          sequence: 150,
          day: 2,
          scheduled_arrival: '2026-12-20T04:45:00.000+05:30',
          scheduled_departure: '2026-12-20T04:50:00.000+05:30',
          actual_arrival: null,
          actual_departure: null,
          has_arrived: false,
          has_departed: false,
          is_stopping: true,
          is_diverted: false,
          platform_number: '1',
          timing_basis: 'predicted',
        },
      ],
      ...overrides,
    },
    meta: { api_version: 'v1' },
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

class NoopNotifier implements AlertNotifier {
  async subscribeEmail(): Promise<void> {}
  async publishAlert(_trip: TripRecord, _from: State | null, _to: State): Promise<void> {}
}

function makeHttpEvent(method: string, rawPath: string, body?: unknown): APIGatewayProxyEventV2 {
  return {
    version: '2.0',
    routeKey: `${method} ${rawPath}`,
    rawPath,
    rawQueryString: '',
    headers: { 'content-type': 'application/json' },
    requestContext: {
      accountId: '123456789012',
      apiId: 'test',
      domainName: 'test.execute-api.ap-south-1.amazonaws.com',
      domainPrefix: 'test',
      http: {
        method,
        path: rawPath,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'vitest',
      },
      requestId: 'req-1',
      routeKey: `${method} ${rawPath}`,
      stage: '$default',
      time: '19/Dec/2026:12:00:00 +0000',
      timeEpoch: 0,
    },
    isBase64Encoded: false,
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

describe('LiveLegRecord slim size & fixture check', () => {
  // Raw RailCore responses are not committed (RailCore terms; fixtures/raw/ was deleted). Runs only where they exist locally.
  it.skipIf(!existsSync(resolve(__dirname, '../../../../fixtures/raw/sample.json')))('parses the 247-station sample.json and sample_running.json into slim records strictly under 2 KB', () => {
    const fetchedAt = Date.parse('2026-12-19T23:40:00+05:30');
    const fixturesDir = resolve(__dirname, '../../../../fixtures/raw');

    for (const file of ['sample.json', 'sample_running.json']) {
      const raw = JSON.parse(readFileSync(resolve(fixturesDir, file), 'utf8'));
      const transferStation = raw.data.stations[200].station_code as string;
      expect(raw.data.stations.length).toBe(247);

      const rec = parseLiveLegRecord(raw, {
        train: '12723',
        runStartDate: raw.data.journey_date,
        transferStation,
        fetchedAt,
      });

      expect(rec).toBeDefined();
      expect(rec && !('error' in rec)).toBe(true);
      if (!rec || 'error' in rec) continue;

      const serialized = JSON.stringify(rec);
      expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThan(2048);
      expect(Object.keys(rec).sort()).toEqual([
        'actualTime',
        'cancellation',
        'fetchedAt',
        'final',
        'reported',
        'runStartDate',
        'status',
        'top',
        'train',
        'transfer',
      ]);
      expect('stations' in rec).toBe(false);
    }
  });
});

describe('parseRailcoreLive', () => {
  const fetchedAt = Date.parse('2026-12-20T00:00:00+05:30');

  it('uses only the last reported station upstream and ignores top-level/estimated/predicted values', () => {
    const parsed = parseRailcoreLive(makeSyntheticEnvelope(), {
      transferStation: 'CNB',
      role: 'arrival',
      fetchedAt,
    });

    expect(parsed && !('error' in parsed)).toBe(true);
    if (!parsed || 'error' in parsed) return;

    expect(parsed.leg.delayMin).toBe(11);
    expect(parsed.leg.observedAt).toBe(Date.parse('2026-12-19T23:35:00.000+05:30'));
    expect(parsed.leg.chain).toBe('SEB>CNB');
    expect(parsed.source.station).toBe('SEB');
    expect(parsed.source.estimated).toBe(false);
    // Top-level is stored strictly in debug/top for display
    expect(parsed.debug.topDelayMin).toBe(99);
    expect(parsed.debug.topLastReportedAt).toBe('2026-12-20T01:00:00.000+05:30');
    expect(parsed.debug.freshnessState).toBe('fresh');
    expect(parsed.debug.confidence).toBe('high');
  });

  it('returns no data for arrival leg when there are no reported stations', () => {
    const raw = makeSyntheticEnvelope({ status: 'NOT_STARTED', delay_minutes: undefined, last_reported_at: undefined }, [
      {
        station_code: 'PRYJ',
        sequence: 10,
        day: 1,
        delay_arrival_minutes: -15,
        timing_basis: 'estimated',
      },
      {
        station_code: 'CNB',
        sequence: 20,
        day: 1,
        scheduled_arrival: '2026-12-20T04:45:00.000+05:30',
        is_stopping: true,
        timing_basis: 'predicted',
      },
    ]);

    const parsed = parseRailcoreLive(raw, {
      transferStation: 'CNB',
      role: 'arrival',
      fetchedAt,
    });

    expect(parsed && !('error' in parsed)).toBe(true);
    if (!parsed || 'error' in parsed) return;

    expect(parsed.leg.delayMin).toBeUndefined();
    expect(parsed.leg.observedAt).toBeUndefined();
    expect(parsed.source.noReport).toBe(true);
    expect(parsed.source.assumed).toBeUndefined();
  });

  it('returns assumed on-time observation (age 31 min) for departure leg with no reported station', () => {
    const raw = makeSyntheticEnvelope({ status: 'NOT_STARTED' }, [
      {
        station_code: 'CNB',
        sequence: 1,
        day: 1,
        scheduled_departure: '2026-12-20T06:00:00.000+05:30',
        is_stopping: true,
        timing_basis: 'predicted',
      },
    ]);

    const parsed = parseRailcoreLive(raw, {
      transferStation: 'CNB',
      role: 'departure',
      fetchedAt,
    });

    expect(parsed && !('error' in parsed)).toBe(true);
    if (!parsed || 'error' in parsed) return;

    expect(parsed.leg.delayMin).toBe(0);
    expect(parsed.leg.observedAt).toBe(fetchedAt - ASSUMED_AGE_MIN * MIN_MS);
    expect(parsed.source.assumed).toBe(true);
    expect(parsed.source.ageMin).toBe(ASSUMED_AGE_MIN);
    expect(parsed.debug.assumed).toBe(true);
    expect(parsed.debug.extraReasons).toContain('No live report for Train 2: assuming it runs on time (low confidence)');
  });

  it('maps fully_cancelled to CANCELLED and keeps unknown cancellation status out of disruption', () => {
    const cancelled = parseRailcoreLive(
      makeSyntheticEnvelope({ cancellation: { status: 'CANCELLED', fully_cancelled: true } }),
      { transferStation: 'CNB', role: 'arrival', fetchedAt },
    );
    expect(cancelled && !('error' in cancelled) && cancelled.leg.disruption).toBe('CANCELLED');

    const partial = parseRailcoreLive(
      makeSyntheticEnvelope({ cancellation: { status: 'PARTIALLY_CANCELLED', fully_cancelled: false } }),
      { transferStation: 'CNB', role: 'arrival', fetchedAt },
    );
    expect(partial && !('error' in partial)).toBe(true);
    if (partial && !('error' in partial)) {
      expect(partial.leg.disruption).toBeUndefined();
      expect(partial.debug.cancellationStatus).toBe('PARTIALLY_CANCELLED');
      expect(partial.debug.extraReasons).toContain('Cancellation status reported: PARTIALLY_CANCELLED');
    }
  });

  it('maps is_stopping: false at transfer to SKIPS_STATION', () => {
    const raw = makeSyntheticEnvelope({}, [
      {
        station_code: 'CNB',
        sequence: 10,
        day: 1,
        scheduled_arrival: '2026-12-20T04:45:00.000+05:30',
        is_stopping: false,
        timing_basis: 'predicted',
      },
    ]);
    const parsed = parseRailcoreLive(raw, { transferStation: 'CNB', role: 'arrival', fetchedAt });
    expect(parsed && !('error' in parsed) && parsed.leg.disruption).toBe('SKIPS_STATION');
  });

  it('returns NOT_ON_ROUTE when transfer station is missing', () => {
    const parsed = parseRailcoreLive(makeSyntheticEnvelope(), {
      transferStation: 'ZZZ',
      role: 'arrival',
      fetchedAt,
    });
    expect(parsed).toEqual({ error: 'NOT_ON_ROUTE', train: '12301', station: 'ZZZ' });
  });

  it('handles null fields and malformed bodies without throwing', () => {
    expect(parseRailcoreLive(null, { transferStation: 'CNB', role: 'arrival', fetchedAt })).toBeUndefined();
    expect(parseRailcoreLive({ success: false }, { transferStation: 'CNB', role: 'arrival', fetchedAt })).toBeUndefined();
    expect(parseRailcoreLive({ success: true, data: {} }, { transferStation: 'CNB', role: 'arrival', fetchedAt })).toBeUndefined();

    const nullFields = parseRailcoreLive(
      {
        success: true,
        data: {
          train_number: '12301',
          status: null,
          cancellation: null,
          delay_minutes: null,
          freshness: null,
          stations: [
            {
              station_code: 'SEB',
              sequence: 10,
              timing_basis: 'reported',
              has_departed: true,
              delay_departure_minutes: null,
              delay_arrival_minutes: 8,
              last_reported_at: null,
              actual_departure: '2026-12-19T23:35:00.000+05:30',
            },
            {
              station_code: 'CNB',
              sequence: 20,
              day: null,
              scheduled_arrival: null,
              is_stopping: null,
            },
          ],
        },
      },
      { transferStation: 'CNB', role: 'arrival', fetchedAt },
    );
    expect(nullFields && !('error' in nullFields)).toBe(true);
    if (nullFields && !('error' in nullFields)) {
      expect(nullFields.leg.delayMin).toBe(8);
      expect(nullFields.record.status).toBe('UNKNOWN');
    }
  });
});

describe('RailCoreClient caching, adaptive TTL, run-date correction, breaker & daily cap', () => {
  it('computes adaptive TTL: >6h = 60m, 1-6h = 15m, <1h = 5m', () => {
    const now = istToEpoch('2026-12-20', '00:00');
    expect(cacheTtlMsForTransfer(now + 7 * HOUR_MS, now)).toBe(60 * MIN_MS);
    expect(cacheTtlMsForTransfer(now + 3 * HOUR_MS, now)).toBe(15 * MIN_MS);
    expect(cacheTtlMsForTransfer(now + 30 * MIN_MS, now)).toBe(5 * MIN_MS);
  });

  it('calls GET /v1/trains/{train}/live?date=... without max_age and shares cache across trips', async () => {
    const now = istToEpoch('2026-12-20', '01:00');
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toContain('/v1/trains/12301/live?date=2026-12-19');
      expect(url).not.toContain('max_age');
      expect((init?.headers as Record<string, string>)['X-RailCore-Key']).toBe('test-key');
      return makeJsonResponse(makeSyntheticEnvelope());
    });

    const client = new RailCoreClient({
      apiKey: 'test-key',
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => now,
    });

    const r1 = await client.fetchTrainLive({
      train: '12301',
      transferStation: 'CNB',
      role: 'arrival',
      tripTransferDateYmd: '2026-12-20',
      transferEventEpoch: now + 3 * HOUR_MS,
      runStartDate: '2026-12-19',
    });
    const r2 = await client.fetchTrainLive({
      train: '12301',
      transferStation: 'CNB',
      role: 'arrival',
      tripTransferDateYmd: '2026-12-20',
      transferEventEpoch: now + 3 * HOUR_MS,
      runStartDate: '2026-12-19',
    });

    expect(r1.status).toBe('ok');
    expect(r2.status).toBe('ok');
    if (r1.status === 'ok') expect(r1.fromCache).toBe(false);
    if (r2.status === 'ok') expect(r2.fromCache).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('corrects overnight run date once when transfer.day > 1 and scheduled date mismatches', async () => {
    const now = istToEpoch('2026-12-20', '01:00');
    const seenDates: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      const date = new URL(url).searchParams.get('date')!;
      seenDates.push(date);
      if (date === '2026-12-20') {
        // First response has CNB arriving on 2026-12-21 (day 2 of 20 Dec run)
        return makeJsonResponse(
          makeSyntheticEnvelope({ journey_date: '2026-12-20' }, [
            {
              station_code: 'CNB',
              sequence: 150,
              day: 2,
              scheduled_arrival: '2026-12-21T04:45:00.000+05:30',
              is_stopping: true,
              timing_basis: 'predicted',
            },
          ]),
        );
      }
      // Second response (19 Dec run) matches transfer date 2026-12-20
      return makeJsonResponse(makeSyntheticEnvelope({ journey_date: '2026-12-19' }));
    });

    const client = new RailCoreClient({
      apiKey: 'test-key',
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => now,
    });

    const outcome = await client.fetchTrainLive({
      train: '12301',
      transferStation: 'CNB',
      role: 'arrival',
      tripTransferDateYmd: '2026-12-20',
      transferEventEpoch: now + 3 * HOUR_MS,
    });

    expect(seenDates).toEqual(['2026-12-20', '2026-12-19']);
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.record.runStartDate).toBe('2026-12-19');
    }
  });

  it('opens circuit breaker after 3 failures for 5 minutes', async () => {
    let clock = istToEpoch('2026-12-20', '01:00');
    const fetchMock = vi.fn(async () => makeJsonResponse({ error: 'down' }, 500));

    const client = new RailCoreClient({
      apiKey: 'test-key',
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => clock,
      maxRetries: 0,
      breakerThreshold: 3,
      breakerOpenMs: 5 * MIN_MS,
    });

    for (let i = 0; i < 3; i++) {
      const res = await client.fetchTrainLive({
        train: '12301',
        transferStation: 'CNB',
        role: 'arrival',
        tripTransferDateYmd: '2026-12-20',
        transferEventEpoch: clock + HOUR_MS,
      });
      expect(res.status).toBe('unavailable');
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // 4th call blocked by open breaker
    const blocked = await client.fetchTrainLive({
      train: '12301',
      transferStation: 'CNB',
      role: 'arrival',
      tripTransferDateYmd: '2026-12-20',
      transferEventEpoch: clock + HOUR_MS,
    });
    expect(blocked).toEqual({ status: 'unavailable', reason: 'Circuit breaker open' });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // After 5 min, breaker closes and attempts again
    clock += 5 * MIN_MS + 1000;
    await client.fetchTrainLive({
      train: '12301',
      transferStation: 'CNB',
      role: 'arrival',
      tripTransferDateYmd: '2026-12-20',
      transferEventEpoch: clock + HOUR_MS,
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('stops live calls at daily cap (80) and returns quota_reached', async () => {
    const now = istToEpoch('2026-12-20', '01:00');
    const fetchMock = vi.fn(async () => makeJsonResponse(makeSyntheticEnvelope()));
    const client = new RailCoreClient({
      apiKey: 'test-key',
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => now,
      dailyCap: DAILY_CALL_CAP,
    });

    for (let i = 0; i < DAILY_CALL_CAP; i++) {
      const res = await client.fetchTrainLive({
        train: String(12000 + i),
        transferStation: 'CNB',
        role: 'arrival',
        tripTransferDateYmd: '2026-12-20',
        transferEventEpoch: now + HOUR_MS,
        runStartDate: '2026-12-19',
      });
      expect(res.status).toBe('ok');
    }

    const overCap = await client.fetchTrainLive({
      train: '99999',
      transferStation: 'CNB',
      role: 'arrival',
      tripTransferDateYmd: '2026-12-20',
      transferEventEpoch: now + HOUR_MS,
      runStartDate: '2026-12-19',
    });
    expect(overCap).toEqual({ status: 'quota_reached' });
    expect(fetchMock).toHaveBeenCalledTimes(DAILY_CALL_CAP);
  });
});

describe('API & checker integration for Live trains (beta)', () => {
  it('never falls back to simulator when live feed is unavailable, and enforces 2-min manual refresh bypass cooldown', async () => {
    let clock = istToEpoch('2026-12-20', '01:00');
    const fetchMock = vi.fn(async () => makeJsonResponse({ error: 'down' }, 503));
    const liveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => clock,
        maxRetries: 0,
      }),
    );

    const store = new MemoryTripStore();
    const notifier = new NoopNotifier();
    const app = createAppHandler({
      store,
      provider: simProvider,
      liveProvider: liveProv,
      notifier,
      nowFn: () => clock,
      liveEnabled: true,
    });

    const meta = JSON.parse((await app(makeHttpEvent('GET', '/meta'))).body ?? '{}');
    expect(meta.liveModeLabel).toBe(LIVE_MODE_LABEL);

    const created = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12301', station: 'CNB', schedArrival: '2026-12-20T04:45:00+05:30' },
        legB: { train: '22434', station: 'CNB', schedDeparture: '2026-12-20T05:30:00+05:30' },
        transferMin: 10,
        dataSource: 'live',
      }),
    );
    expect(created.statusCode).toBe(201);
    const { tripId } = JSON.parse(created.body ?? '{}');

    const getRes = JSON.parse((await app(makeHttpEvent('GET', `/trips/${tripId}`))).body ?? '{}');
    expect(getRes.dataSource).toBe('live');
    expect(getRes.sources.A.unavailable).toBe(true);
    expect(getRes.sources.B.unavailable).toBe(true);
    // MUST NOT have simulated delay/observation
    expect(getRes.assessment.qualityA).toBe('none');
    expect(getRes.assessment.qualityB).toBe('none');
    expect(getRes.assessment.reasons.join(' ')).toContain('Live feed unavailable for Train 12301');

    // Manual refresh cooldown check: trip with ok cache
    const okFetch = vi.fn(async (url: string) => {
      if (url.includes('/stations/')) {
        return makeJsonResponse({ success: true, data: { station_code: 'CNB', window_hours: 8, trains: [] } });
      }
      return makeJsonResponse(makeSyntheticEnvelope());
    });
    const okLiveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: okFetch as unknown as typeof fetch,
        nowFn: () => clock,
      }),
    );
    const trip = (await store.getTrip(tripId))!;
    const tripLive: TripRecord = { ...trip, dataSource: 'live', version: 1, lastLiveRefreshAt: undefined };
    await store.createTrip({ ...tripLive, tripId: 'cooldown-trip', version: 0 });
    const created2 = (await store.getTrip('cooldown-trip'))!;

    await evaluateTrip(store, simProvider, notifier, created2, clock, { manualRefresh: true, liveProvider: okLiveProv });
    const callsAfterFirst = okFetch.mock.calls.length;

    // 30 s later (< 2 min): manual refresh must NOT bypass cache
    clock += 30_000;
    const afterFirst = (await store.getTrip('cooldown-trip'))!;
    await evaluateTrip(store, simProvider, notifier, afterFirst, clock, { manualRefresh: true, liveProvider: okLiveProv });
    expect(okFetch.mock.calls.length).toBe(callsAfterFirst);
  });

  it('rejects trip creation with HTTP 400 NOT_ON_ROUTE when transfer station is missing from route', async () => {
    const clock = istToEpoch('2026-12-20', '01:00');
    const fetchMock = vi.fn(async () => makeJsonResponse(makeSyntheticEnvelope()));
    const liveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => clock,
      }),
    );

    const app = createAppHandler({
      store: new MemoryTripStore(),
      provider: simProvider,
      liveProvider: liveProv,
      notifier: new NoopNotifier(),
      nowFn: () => clock,
      liveEnabled: true,
    });

    const res = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12301', station: 'ZZZ', schedArrival: '2026-12-20T04:45:00+05:30' },
        legB: { train: '22434', station: 'ZZZ', schedDeparture: '2026-12-20T05:30:00+05:30' },
        transferMin: 10,
        dataSource: 'live',
      }),
    );

    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body ?? '{}');
    expect(body.error.code).toBe('NOT_ON_ROUTE');
  });

  it('marks transfer leg with has_arrived or actual_arrival as final and skips engine probability', async () => {
    const fetchedAt = Date.parse('2026-12-20T05:00:00+05:30');
    const actualArrivalIso = '2026-12-20T04:55:00.000+05:30';
    const rawArrived = makeSyntheticEnvelope({ status: 'RUNNING' }, [
      {
        station_code: 'CNB',
        sequence: 150,
        day: 2,
        scheduled_arrival: '2026-12-20T04:45:00.000+05:30',
        actual_arrival: actualArrivalIso,
        has_arrived: true,
        is_stopping: true,
        timing_basis: 'reported',
      },
    ]);

    const parsed = parseLiveLegRecord(rawArrived, {
      train: '12301',
      runStartDate: '2026-12-19',
      transferStation: 'CNB',
      fetchedAt,
    });

    expect(parsed && !('error' in parsed)).toBe(true);
    if (!parsed || 'error' in parsed) return;
    expect(parsed.final).toBe(true);
    expect(parsed.actualTime).toBe(Date.parse(actualArrivalIso));

    // Also test checker skips engine probability and records FINAL reason
    const fetchMock = vi.fn(async () => makeJsonResponse(rawArrived));
    const liveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => fetchedAt,
      }),
    );
    const store = new MemoryTripStore();
    const notifier = new NoopNotifier();
    const trip: TripRecord = {
      tripId: 'final-leg-trip',
      status: 'ACTIVE',
      dataSource: 'live',
      legA: {
        train: '12301',
        station: 'CNB',
        schedTime: '2026-12-20T04:45:00+05:30',
        scheduled: Date.parse('2026-12-20T04:45:00+05:30'),
      },
      legB: {
        train: '22434',
        station: 'CNB',
        schedTime: '2026-12-20T05:30:00+05:30',
        scheduled: Date.parse('2026-12-20T05:30:00+05:30'),
      },
      transferMin: 10,
      fog: 1,
      scenarioId: 'live',
      simStart: fetchedAt,
      simSpeed: 1,
      createdAt: fetchedAt,
      state: 'SAFE',
      improveStreak: 0,
      lastAssessment: {
        raw: 'SAFE',
        prob: 1,
        slackMin: 0,
        sigmaMin: 0,
        sigmaA: 0,
        sigmaB: 0,
        predictedArrival: 0,
        predictedDeparture: 0,
        qualityA: 'none',
        qualityB: 'none',
        staleMinA: 0,
        staleMinB: 0,
        reasons: [],
      },
      lastAlternatives: [],
      version: 0,
      ttl: 9999999999,
      runStartDateA: '2026-12-19',
      runStartDateB: '2026-12-19',
    };
    await store.createTrip(trip);
    const evalRes = await evaluateTrip(store, simProvider, notifier, trip, fetchedAt, { liveProvider: liveProv });
    expect(evalRes.assessment.sigmaA).toBe(0);
    expect(evalRes.assessment.predictedArrival).toBe(Date.parse(actualArrivalIso));
    expect(evalRes.assessment.reasons[0]).toContain('FINAL: arrived at');
    expect(evalRes.trip.state).toBe('DONE');
    expect(evalRes.trip.status).toBe('CLOSED');
  });

  it('persists daily quota counter across instances, counts 404/401/429, and resets on IST date change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fog-quota-'));
    const quotaFile = join(dir, 'railcore-quota.json');
    try {
      let clock = istToEpoch('2026-12-20', '23:55');
      const statuses = [404, 401, 429];
      let idx = 0;
      const fetchMock = vi.fn(async () => makeJsonResponse({ error: 'err' }, statuses[idx++] ?? 500));

      const client1 = new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => clock,
        maxRetries: 0,
        quotaFilePath: quotaFile,
      });

      await client1.fetchTrainLive({
        train: '12301',
        transferStation: 'CNB',
        role: 'arrival',
        tripTransferDateYmd: '2026-12-20',
        transferEventEpoch: clock + HOUR_MS,
        runStartDate: '2026-12-20',
      });
      await client1.fetchTrainLive({
        train: '12302',
        transferStation: 'CNB',
        role: 'arrival',
        tripTransferDateYmd: '2026-12-20',
        transferEventEpoch: clock + HOUR_MS,
        runStartDate: '2026-12-20',
      });
      expect(client1.getDailyUsage(clock)).toEqual({ day: '2026-12-20', count: 2, cap: DAILY_CALL_CAP });

      // Separate instance reads persisted count from disk
      const client2 = new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => clock,
        maxRetries: 0,
        quotaFilePath: quotaFile,
      });
      await client2.fetchTrainLive({
        train: '12303',
        transferStation: 'CNB',
        role: 'arrival',
        tripTransferDateYmd: '2026-12-20',
        transferEventEpoch: clock + HOUR_MS,
        runStartDate: '2026-12-20',
      });
      expect(client2.getDailyUsage(clock)).toEqual({ day: '2026-12-20', count: 3, cap: DAILY_CALL_CAP });

      // Cross midnight IST (23:55 -> 00:05 next day): counter resets to 0
      clock += 10 * MIN_MS;
      expect(client2.getDailyUsage(clock)).toEqual({ day: '2026-12-21', count: 0, cap: DAILY_CALL_CAP });
      const persistedAfterReset = JSON.parse(readFileSync(quotaFile, 'utf8'));
      expect(persistedAfterReset).toEqual({ day: '2026-12-21', count: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses engine v2 for live trips by default, returns additive v2 metadata and empty alternatives', async () => {
    const clock = Date.parse('2026-12-20T01:00:00+05:30');
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/12511/')) {
        return makeJsonResponse(
          makeSyntheticEnvelope({ train_number: '12511', journey_date: '2026-12-19' }),
        );
      }
      return makeJsonResponse(
        makeSyntheticEnvelope({ train_number: '12003', journey_date: '2026-12-20', status: 'NOT_STARTED' }, [
          {
            station_code: 'CNB',
            sequence: 1,
            day: 1,
            scheduled_departure: '2026-12-20T06:00:00.000+05:30',
            is_stopping: true,
            timing_basis: 'predicted',
          },
        ]),
      );
    });
    const liveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => clock,
      }),
    );

    const app = createAppHandler({
      store: new MemoryTripStore(),
      provider: simProvider,
      liveProvider: liveProv,
      notifier: new NoopNotifier(),
      nowFn: () => clock,
      liveEnabled: true,
      liveEngine: 'v2',
    });

    const created = await app(
      makeHttpEvent('POST', '/trips', {
        legA: {
          train: '12511',
          station: 'CNB',
          schedArrival: '2026-12-20T04:45:00+05:30',
          runStartDate: '2026-12-19',
        },
        legB: {
          train: '12003',
          station: 'CNB',
          schedDeparture: '2026-12-20T06:00:00+05:30',
          runStartDate: '2026-12-20',
        },
        transferMin: 10,
        dataSource: 'live',
      }),
    );
    expect(created.statusCode).toBe(201);
    const { tripId } = JSON.parse(created.body ?? '{}');

    const getRes = JSON.parse((await app(makeHttpEvent('GET', `/trips/${tripId}`))).body ?? '{}');
    expect(getRes.dataSource).toBe('live');
    expect(getRes.engine).toBe('v2');
    expect(getRes.model).toBe('v2');
    expect(typeof getRes.paramsVersion).toBe('string');
    expect(getRes.paramSourceA).toContain('SEB>CNB');
    expect(getRes.paramSourceB).toBeDefined();
    expect(getRes.alternatives).toEqual([]);
  });

  it('never marks a live trip with no arrival data as SAFE', async () => {
    const clock = Date.parse('2026-12-20T01:00:00+05:30');
    const fetchMock = vi.fn(async () =>
      makeJsonResponse(
        makeSyntheticEnvelope({ status: 'NOT_STARTED', delay_minutes: undefined, last_reported_at: undefined }, [
          {
            station_code: 'CNB',
            sequence: 10,
            day: 1,
            scheduled_arrival: '2026-12-20T04:45:00.000+05:30',
            scheduled_departure: '2026-12-20T06:00:00.000+05:30',
            is_stopping: true,
            timing_basis: 'predicted',
          },
        ]),
      ),
    );
    const liveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => clock,
      }),
    );

    const app = createAppHandler({
      store: new MemoryTripStore(),
      provider: simProvider,
      liveProvider: liveProv,
      notifier: new NoopNotifier(),
      nowFn: () => clock,
      liveEnabled: true,
      liveEngine: 'v2',
    });

    const created = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12511', station: 'CNB', schedArrival: '2026-12-20T04:45:00+05:30', runStartDate: '2026-12-20' },
        legB: { train: '12003', station: 'CNB', schedDeparture: '2026-12-20T06:00:00+05:30', runStartDate: '2026-12-20' },
        transferMin: 10,
        dataSource: 'live',
      }),
    );
    const { tripId } = JSON.parse(created.body ?? '{}');
    const detail = JSON.parse((await app(makeHttpEvent('GET', `/trips/${tripId}`))).body ?? '{}');
    expect(detail.assessment.qualityA).toBe('none');
    expect(detail.trip.state).not.toBe('SAFE');
  });

  it('reports liveEnabled=false and rejects live trips when disabled, and respects v1 kill switch', async () => {
    const clock = Date.parse('2026-12-20T01:00:00+05:30');
    const disabledApp = createAppHandler({
      store: new MemoryTripStore(),
      provider: simProvider,
      notifier: new NoopNotifier(),
      nowFn: () => clock,
      liveEnabled: false,
    });

    const meta = JSON.parse((await disabledApp(makeHttpEvent('GET', '/meta'))).body ?? '{}');
    expect(meta.liveEnabled).toBe(false);

    const blocked = await disabledApp(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12511', station: 'CNB', schedArrival: '2026-12-20T04:45:00+05:30' },
        legB: { train: '12003', station: 'CNB', schedDeparture: '2026-12-20T06:00:00+05:30' },
        transferMin: 10,
        dataSource: 'live',
      }),
    );
    expect(blocked.statusCode).toBe(400);
    expect(JSON.parse(blocked.body ?? '{}').error.code).toBe('LIVE_DISABLED');

    // Kill switch RISK_ENGINE_LIVE=v1
    const fetchMock = vi.fn(async () => makeJsonResponse(makeSyntheticEnvelope()));
    const liveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => clock,
      }),
    );
    const v1App = createAppHandler({
      store: new MemoryTripStore(),
      provider: simProvider,
      liveProvider: liveProv,
      notifier: new NoopNotifier(),
      nowFn: () => clock,
      liveEnabled: true,
      liveEngine: 'v1',
    });
    const created = await v1App(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12511', station: 'CNB', schedArrival: '2026-12-20T04:45:00+05:30', runStartDate: '2026-12-19' },
        legB: { train: '12003', station: 'CNB', schedDeparture: '2026-12-20T06:00:00+05:30', runStartDate: '2026-12-19' },
        transferMin: 10,
        dataSource: 'live',
      }),
    );
    const { tripId } = JSON.parse(created.body ?? '{}');
    const detail = JSON.parse((await v1App(makeHttpEvent('GET', `/trips/${tripId}`))).body ?? '{}');
    expect(detail.engine).toBe('v1');
    expect(detail.model).toBe('v1');
  });

  it('resolves day-2 onward train to yesterday run, caches (train, station) -> day, and falls back D-1/D-2 on 404', async () => {
    const now = Date.parse('2026-12-20T11:30:00+05:30');
    const seen: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      const date = new URL(url).searchParams.get('date')!;
      seen.push(date);
      if (url.includes('/12307/')) {
        if (date === '2026-12-20') {
          return makeJsonResponse(
            makeSyntheticEnvelope({ train_number: '12307', journey_date: '2026-12-20' }, [
              {
                station_code: 'CNB',
                sequence: 100,
                day: 2,
                scheduled_departure: '2026-12-21T14:55:00.000+05:30',
                is_stopping: true,
                timing_basis: 'predicted',
              },
            ]),
          );
        }
        return makeJsonResponse(
          makeSyntheticEnvelope({ train_number: '12307', journey_date: '2026-12-19' }, [
            {
              station_code: 'CNB',
              sequence: 100,
              day: 2,
              scheduled_departure: '2026-12-20T14:55:00.000+05:30',
              is_stopping: true,
              timing_basis: 'predicted',
            },
          ]),
        );
      }
      // 404 fallback test for train 99001: 404 on D and D-1, ok on D-2
      if (date === '2026-12-18') {
        return makeJsonResponse(
          makeSyntheticEnvelope({ train_number: '99001', journey_date: '2026-12-18' }, [
            {
              station_code: 'CNB',
              sequence: 100,
              day: 3,
              scheduled_arrival: '2026-12-20T12:00:00.000+05:30',
              is_stopping: true,
              timing_basis: 'predicted',
            },
          ]),
        );
      }
      return makeJsonResponse({ error: 'no run' }, 404);
    });

    const client = new RailCoreClient({
      apiKey: 'test-key',
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => now,
      maxRetries: 0,
    });

    const res = await client.fetchTrainLive({
      train: '12307',
      transferStation: 'CNB',
      role: 'departure',
      tripTransferDateYmd: '2026-12-20',
      transferEventEpoch: Date.parse('2026-12-20T14:55:00+05:30'),
    });
    expect(res.status).toBe('ok');
    if (res.status === 'ok') {
      expect(res.record.runStartDate).toBe('2026-12-19');
      expect(res.record.transfer.scheduled_departure).toBe('2026-12-20T14:55:00.000+05:30');
    }
    expect(client.getCachedStationDay('12307', 'CNB')).toBe(2);
    expect(seen).toEqual(['2026-12-20', '2026-12-19']);

    // Second lookup for 404 train tries D -> D-1 -> D-2
    const seenBeforeFallback = seen.length;
    const fb = await client.fetchTrainLive({
      train: '99001',
      transferStation: 'CNB',
      role: 'arrival',
      tripTransferDateYmd: '2026-12-20',
      transferEventEpoch: Date.parse('2026-12-20T12:00:00+05:30'),
    });
    expect(fb.status).toBe('ok');
    expect(seen.slice(seenBeforeFallback)).toEqual(['2026-12-20', '2026-12-19', '2026-12-18']);
  });

  it('rejects onward train departing tomorrow (> 12h after Train 1 scheduled arrival) at trip creation', async () => {
    const now = Date.parse('2026-12-20T11:30:00+05:30');
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/12511/')) {
        return makeJsonResponse(
          makeSyntheticEnvelope({ train_number: '12511', journey_date: '2026-12-20' }, [
            {
              station_code: 'CNB',
              sequence: 100,
              day: 1,
              scheduled_arrival: '2026-12-20T13:15:00.000+05:30',
              is_stopping: true,
              timing_basis: 'predicted',
            },
          ]),
        );
      }
      // Onward train hasn't started and leaves TOMORROW (25h 40m later)
      return makeJsonResponse(
        makeSyntheticEnvelope({ train_number: '12307', journey_date: '2026-12-20', status: 'NOT_STARTED' }, [
          {
            station_code: 'CNB',
            sequence: 100,
            day: 1,
            scheduled_departure: '2026-12-21T14:55:00.000+05:30',
            is_stopping: true,
            timing_basis: 'predicted',
          },
        ]),
      );
    });

    const liveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => now,
      }),
    );

    const app = createAppHandler({
      store: new MemoryTripStore(),
      provider: simProvider,
      liveProvider: liveProv,
      notifier: new NoopNotifier(),
      nowFn: () => now,
      liveEnabled: true,
      liveEngine: 'v2',
    });

    const res = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12511', station: 'CNB', schedArrival: '2026-12-20T13:15:00+05:30', runStartDate: '2026-12-20' },
        legB: { train: '12307', station: 'CNB', schedDeparture: '2026-12-20T14:55:00+05:30' },
        transferMin: 10,
        dataSource: 'live',
      }),
    );

    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body ?? '{}');
    expect(body.error.code).toBe('INVALID_CONNECTION_WINDOW');
    expect(body.error.message).toContain("These trains don't look like a connection on the same day");
  });

  it('supports one simulated (v1) and one live (v2) trip in the same API process and returns nextRefreshAt when throttled', async () => {
    let clock = Date.parse('2026-12-20T01:00:00+05:30');
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/12511/')) {
        return makeJsonResponse(makeSyntheticEnvelope({ train_number: '12511', journey_date: '2026-12-19' }));
      }
      return makeJsonResponse(
        makeSyntheticEnvelope({ train_number: '12003', journey_date: '2026-12-20', status: 'NOT_STARTED' }, [
          {
            station_code: 'CNB',
            sequence: 1,
            day: 1,
            scheduled_departure: '2026-12-20T06:00:00.000+05:30',
            is_stopping: true,
            timing_basis: 'predicted',
          },
        ]),
      );
    });
    const liveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => clock,
      }),
    );
    const store = new MemoryTripStore();
    const notifier = new NoopNotifier();
    // Pass liveProv as the default provider too, to prove simulated trips NEVER touch it
    const app = createAppHandler({
      store,
      provider: liveProv,
      liveProvider: liveProv,
      notifier,
      nowFn: () => clock,
      liveEnabled: true,
    });

    // 1. Create simulated trip
    const simCreated = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12420', station: 'CNB', schedArrival: '2026-12-20T18:00:00+05:30' },
        legB: { train: '22434', station: 'CNB', schedDeparture: '2026-12-20T18:35:00+05:30' },
        transferMin: 10,
        mode: 'simulated',
        scenarioId: 'dense-fog',
      }),
    );
    expect(simCreated.statusCode).toBe(201);
    const simId = JSON.parse(simCreated.body ?? '{}').tripId;
    expect(fetchMock).toHaveBeenCalledTimes(0);

    const simDetail = JSON.parse((await app(makeHttpEvent('GET', `/trips/${simId}`))).body ?? '{}');
    expect(simDetail.mode).toBe('simulated');
    expect(simDetail.engine).toBe('v1');
    expect(simDetail.model).toBe('v1');

    // 2. Create live trip in the SAME process
    const liveCreated = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12511', station: 'CNB', schedArrival: '2026-12-20T04:45:00+05:30', runStartDate: '2026-12-19' },
        legB: { train: '12003', station: 'CNB', schedDeparture: '2026-12-20T06:00:00+05:30' },
        transferMin: 10,
        mode: 'live',
      }),
    );
    expect(liveCreated.statusCode).toBe(201);
    const liveId = JSON.parse(liveCreated.body ?? '{}').tripId;
    expect(fetchMock.mock.calls.length).toBeGreaterThan(0);

    const liveDetail = JSON.parse((await app(makeHttpEvent('GET', `/trips/${liveId}`))).body ?? '{}');
    expect(liveDetail.mode).toBe('live');
    expect(liveDetail.engine).toBe('v2');
    expect(liveDetail.model).toBe('v2');

    // 3. Evaluate live trip (sets lastLiveRefreshAt), then immediately refresh again (throttled)
    const firstEval = JSON.parse((await app(makeHttpEvent('POST', `/trips/${liveId}/evaluate`))).body ?? '{}');
    expect(firstEval.refreshThrottled).toBe(false);
    expect(typeof firstEval.nextRefreshAt).toBe('string');

    clock += 18_000; // 18 s later (< 2 min)
    const secondEval = JSON.parse((await app(makeHttpEvent('POST', `/trips/${liveId}/evaluate`))).body ?? '{}');
    expect(secondEval.refreshThrottled).toBe(true);
    expect(secondEval.nextRefreshAt).toBe(firstEval.nextRefreshAt);
  });

  it('rejects live trip when Train 2 departs less than 1 minute after Train 1 scheduled arrival', async () => {
    const now = Date.parse('2026-12-20T10:00:00+05:30');
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/12511/')) {
        return makeJsonResponse(
          makeSyntheticEnvelope({ train_number: '12511', journey_date: '2026-12-20' }, [
            {
              station_code: 'CNB',
              sequence: 100,
              day: 1,
              scheduled_arrival: '2026-12-20T14:00:00.000+05:30',
              is_stopping: true,
              timing_basis: 'predicted',
            },
          ]),
        );
      }
      return makeJsonResponse(
        makeSyntheticEnvelope({ train_number: '12307', journey_date: '2026-12-20' }, [
          {
            station_code: 'CNB',
            sequence: 100,
            day: 1,
            scheduled_departure: '2026-12-20T14:00:30.000+05:30', // only 30s after arrival
            is_stopping: true,
            timing_basis: 'predicted',
          },
        ]),
      );
    });

    const liveProv = new LiveProvider(
      new RailCoreClient({
        apiKey: 'test-key',
        fetchFn: fetchMock as unknown as typeof fetch,
        nowFn: () => now,
      }),
    );

    const store = new MemoryTripStore();
    const app = createAppHandler({
      store,
      provider: simProvider,
      liveProvider: liveProv,
      notifier: new NoopNotifier(),
      nowFn: () => now,
      liveEnabled: true,
    });

    const res = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12511', station: 'CNB', schedArrival: '2026-12-20T14:00:00+05:30', runStartDate: '2026-12-20' },
        legB: { train: '12307', station: 'CNB', schedDeparture: '2026-12-20T14:00:30+05:30' },
        transferMin: 10,
        mode: 'live',
      }),
    );

    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body ?? '{}');
    expect(body.error.code).toBe('INVALID_CONNECTION_ORDER');
    expect(body.error.message).toBe("Train 2 leaves before Train 1 arrives, so this isn't a valid connection");
    expect(await store.listActiveTrips()).toHaveLength(0);
  });
});
