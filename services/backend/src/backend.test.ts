import { describe, it, expect } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { istToEpoch, type State, type TripRecord } from '@fog/core';
import { createAppHandler } from './api';
import { SnsAlertNotifier, type AlertNotifier } from './alerts';
import { evaluateTrip, runCheckerTick } from './checker';
import { MemoryTripStore } from './db';
import { simProvider, toLeg } from './provider';

class SpyNotifier implements AlertNotifier {
  public subscriptions: Array<{ tripId: string; email: string }> = [];
  public alerts: Array<{ tripId: string; from: State | null; to: State }> = [];

  async subscribeEmail(tripId: string, email: string): Promise<void> {
    this.subscriptions.push({ tripId, email });
  }
  async publishAlert(trip: TripRecord, from: State | null, to: State): Promise<void> {
    this.alerts.push({ tripId: trip.tripId, from, to });
  }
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
      time: '17/Dec/2026:12:00:00 +0000',
      timeEpoch: 0,
    },
    isBase64Encoded: false,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  };
}

describe('simProvider & toLeg', () => {
  it('returns latest report <= now and creates staleness gaps', () => {
    const schedA = istToEpoch('2026-12-17', '18:00');
    const simStart = schedA - 60 * 60_000;
    const trip = {
      scenarioId: 'dense-fog',
      simStart,
      legA: { train: '12420', station: 'CNB', schedTime: '2026-12-17T18:00:00+05:30', scheduled: schedA },
      legB: { train: '22434', station: 'CNB', schedTime: '2026-12-17T18:35:00+05:30', scheduled: schedA + 35 * 60_000 },
    };

    const obsAt18 = simProvider.observe(trip, 'A', simStart + 18 * 60_000);
    expect(obsAt18.delayMin).toBe(16);
    expect(obsAt18.observedAt).toBe(simStart + 18 * 60_000);

    // During silent gap (18 -> 44), at min 40 it still returns min 18 report -> 22 min stale
    const obsAt40 = simProvider.observe(trip, 'A', simStart + 40 * 60_000);
    expect(obsAt40.delayMin).toBe(16);
    expect(obsAt40.observedAt).toBe(simStart + 18 * 60_000);

    const leg = toLeg(schedA, obsAt40);
    expect(leg.scheduled).toBe(schedA);
    expect(leg.delayMin).toBe(16);
    expect(leg.observedAt).toBe(simStart + 18 * 60_000);
  });

  it('returns empty observation for silent-feed feeder', () => {
    const schedA = istToEpoch('2026-12-17', '18:00');
    const simStart = schedA - 60 * 60_000;
    const trip = {
      scenarioId: 'silent-feed',
      simStart,
      legA: { train: '12420', station: 'CNB', schedTime: '2026-12-17T18:00:00+05:30', scheduled: schedA },
      legB: { train: '22434', station: 'CNB', schedTime: '2026-12-17T18:35:00+05:30', scheduled: schedA + 35 * 60_000 },
    };
    const obs = simProvider.observe(trip, 'A', simStart + 20 * 60_000);
    expect(obs).toEqual({});
    expect(toLeg(schedA, obs)).toEqual({ scheduled: schedA });
  });
});

describe('API validation & lifecycle', () => {
  it('rejects bad train ids, oversized bodies, and impossible departure times', async () => {
    const store = new MemoryTripStore();
    const notifier = new SpyNotifier();
    const app = createAppHandler({ store, provider: simProvider, notifier });

    const badTrain = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: 'AB', station: 'CNB', schedArrival: '2026-12-17T18:00:00+05:30' },
        legB: { train: '22434', station: 'CNB', schedDeparture: '2026-12-17T18:35:00+05:30' },
        transferMin: 10,
      }),
    );
    expect(badTrain.statusCode).toBe(400);

    const badOrder = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12420', station: 'CNB', schedArrival: '2026-12-17T18:00:00+05:30' },
        legB: { train: '22434', station: 'CNB', schedDeparture: '2026-12-17T15:00:00+05:30' },
        transferMin: 10,
      }),
    );
    expect(badOrder.statusCode).toBe(400);

    const oversized = await app(makeHttpEvent('POST', '/trips', 'x'.repeat(9000)));
    expect(oversized.statusCode).toBe(413);
  });

  it('creates, evaluates, fetches, and closes a trip, and handles warmup', async () => {
    let realNow = istToEpoch('2026-12-17', '17:00');
    const store = new MemoryTripStore();
    const notifier = new SpyNotifier();
    const app = createAppHandler({ store, provider: simProvider, notifier, nowFn: () => realNow });

    const warmup = await app({ warmup: true });
    expect(warmup.statusCode).toBe(200);

    const meta = await app(makeHttpEvent('GET', '/meta'));
    expect(meta.statusCode).toBe(200);
    expect(JSON.parse(meta.body ?? '{}').scenarios).toHaveLength(5);

    const created = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12420', station: 'CNB', schedArrival: '2026-12-17T18:00:00+05:30' },
        legB: { train: '22434', station: 'CNB', schedDeparture: '2026-12-17T18:35:00+05:30' },
        transferMin: 10,
        fog: 1.4,
        scenarioId: 'dense-fog',
        simSpeed: 60,
        email: 'demo@example.com',
      }),
    );
    expect(created.statusCode).toBe(201);
    const { tripId } = JSON.parse(created.body ?? '{}');
    expect(tripId.length).toBeGreaterThanOrEqual(12);
    expect(notifier.subscriptions).toEqual([{ tripId, email: 'demo@example.com' }]);

    realNow += 45_000; // +45 sim min at speed 60
    const evalRes = await app(makeHttpEvent('POST', `/trips/${tripId}/evaluate`));
    expect(evalRes.statusCode).toBe(200);
    const detail = JSON.parse(evalRes.body ?? '{}');
    expect(detail.trip.state).toBe('AT_RISK');

    const delRes = await app(makeHttpEvent('DELETE', `/trips/${tripId}`));
    expect(delRes.statusCode).toBe(204);

    const getAfter = await app(makeHttpEvent('GET', `/trips/${tripId}`));
    expect(JSON.parse(getAfter.body ?? '{}').trip.status).toBe('CLOSED');
  });
});

describe('checker idempotency & dense-fog replay', () => {
  it('optimistic version lock prevents double-alerting on stale snapshot', async () => {
    const startNow = istToEpoch('2026-12-17', '17:00');
    let clock = startNow;
    const store = new MemoryTripStore();
    const notifier = new SpyNotifier();
    const app = createAppHandler({ store, provider: simProvider, notifier, nowFn: () => clock });

    const created = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12420', station: 'CNB', schedArrival: '2026-12-17T18:00:00+05:30' },
        legB: { train: '22434', station: 'CNB', schedDeparture: '2026-12-17T18:35:00+05:30' },
        transferMin: 10,
        fog: 1.4,
        scenarioId: 'dense-fog',
        simSpeed: 60,
        email: 'traveller@example.com',
      }),
    );
    const { tripId } = JSON.parse(created.body ?? '{}');
    const staleSnapshot = (await store.getTrip(tripId))!;

    clock += 45_000; // jump to AT_RISK
    const first = await evaluateTrip(store, simProvider, notifier, staleSnapshot, clock);
    expect(first.conflict).toBe(false);
    expect(first.notified).toBe(true);
    expect(notifier.alerts).toHaveLength(1);

    // Second run with the SAME stale snapshot (same version) must hit CONFLICT and NOT re-notify
    const second = await evaluateTrip(store, simProvider, notifier, staleSnapshot, clock);
    expect(second.conflict).toBe(true);
    expect(second.notified).toBe(false);
    expect(notifier.alerts).toHaveLength(1);
  });

  it('replays dense-fog minute by minute: SAFE -> WATCH -> AT_RISK with exactly one notification per worsening', async () => {
    const startNow = istToEpoch('2026-12-17', '17:00');
    let clock = startNow;
    const store = new MemoryTripStore();
    const notifier = new SpyNotifier();
    const app = createAppHandler({ store, provider: simProvider, notifier, nowFn: () => clock });

    const created = await app(
      makeHttpEvent('POST', '/trips', {
        legA: { train: '12420', station: 'CNB', schedArrival: '2026-12-17T18:00:00+05:30' },
        legB: { train: '22434', station: 'CNB', schedDeparture: '2026-12-17T18:35:00+05:30' },
        transferMin: 10,
        fog: 1.4,
        scenarioId: 'dense-fog',
        simSpeed: 60,
        email: 'traveller@example.com',
      }),
    );
    const { tripId } = JSON.parse(created.body ?? '{}');

    for (let min = 1; min <= 55; min++) {
      clock = startNow + min * 1000; // simSpeed = 60 => 1 real second = 1 sim minute
      await runCheckerTick(store, simProvider, notifier, clock);
    }

    const events = await store.listEvents(tripId);
    expect(events.map((e) => e.to)).toEqual(['SAFE', 'WATCH', 'AT_RISK']);
    expect(events.filter((e) => e.notified).map((e) => e.to)).toEqual(['WATCH', 'AT_RISK']);
    expect(notifier.alerts.map((a) => `${a.from}->${a.to}`)).toEqual(['SAFE->WATCH', 'WATCH->AT_RISK']);

    const finalTrip = await store.getTrip(tripId);
    expect(finalTrip?.lastAlternatives.length).toBeGreaterThan(0);
  });
});

describe('SnsAlertNotifier', () => {
  it('filters subscriptions and published alerts by normalized email so one confirmation covers multiple trips', async () => {
    const sent: Array<{ input: Record<string, unknown> }> = [];
    const fakeClient = {
      async send(cmd: unknown) {
        sent.push(cmd as { input: Record<string, unknown> });
        return {};
      },
    };
    const notifier = new SnsAlertNotifier('arn:aws:sns:ap-south-1:123456789012:alerts', fakeClient as never);

    await notifier.subscribeEmail('trip-1', ' User@Example.com ');

    const schedA = istToEpoch('2026-12-17', '18:00');
    const trip: TripRecord = {
      tripId: 'trip-2',
      status: 'ACTIVE',
      legA: { train: '12420', station: 'CNB', schedTime: '2026-12-17T18:00:00+05:30', scheduled: schedA },
      legB: { train: '22434', station: 'CNB', schedTime: '2026-12-17T18:35:00+05:30', scheduled: schedA + 35 * 60_000 },
      transferMin: 10,
      fog: 1.4,
      scenarioId: 'dense-fog',
      simStart: schedA - 60 * 60_000,
      simSpeed: 60,
      createdAt: schedA - 60 * 60_000,
      state: 'AT_RISK',
      improveStreak: 0,
      lastAssessment: {
        raw: 'AT_RISK',
        prob: 0.5,
        slackMin: 0,
        sigmaMin: 5,
        sigmaA: 4,
        sigmaB: 3,
        predictedArrival: schedA + 25 * 60_000,
        predictedDeparture: schedA + 35 * 60_000,
        qualityA: 'fresh',
        qualityB: 'fresh',
        staleMinA: 1,
        staleMinB: 1,
        reasons: ['Train 1 expected 25 min late at the transfer station'],
      },
      lastAlternatives: [],
      version: 1,
      email: 'User@Example.com',
      ttl: 9999999999,
    };

    await notifier.publishAlert(trip, 'WATCH', 'AT_RISK', trip.lastAssessment, []);

    expect(sent).toHaveLength(2);
    expect(sent[0].input).toMatchObject({
      Endpoint: 'user@example.com',
      Attributes: { FilterPolicy: JSON.stringify({ email: ['user@example.com'] }) },
    });
    expect(sent[1].input).toMatchObject({
      MessageAttributes: { email: { DataType: 'String', StringValue: 'user@example.com' } },
    });
  });
});
