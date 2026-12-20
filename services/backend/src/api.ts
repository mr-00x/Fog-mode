import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  DEFAULT_SCENARIO_ID,
  getScenario,
  listScenarioMeta,
  STATIONS,
  TIMETABLE_LABEL,
  TRAINS,
  virtualNow,
  type ApiErrorBody,
  type Assessment,
  type FogRuntime,
  type MetaResponse,
  type TripRecord,
} from '@fog/core';

export const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
  'access-control-allow-headers': 'content-type',
};
import { getNotifier, type AlertNotifier } from './alerts';
import { evaluateTrip } from './checker';
import { getStore, type TripStore } from './db';
import { getProvider, type TrainProvider } from './provider';
import { awsLiveLookup } from './provider/awsLive';
import type { LiveQuery, RouterResponse } from './provider/liveRouter';

const MAX_BODY_BYTES = 8192;
const SEVEN_DAYS_MS = 7 * 86_400_000;
const ISO_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?([+-]\d{2}:\d{2}|Z)$/;

const isoDatetimeSchema = z
  .string()
  .regex(ISO_OFFSET_RE, 'Time must be an ISO string with timezone offset (e.g. +05:30)')
  .refine((val) => !Number.isNaN(Date.parse(val)), 'Invalid date/time');

const trainIdSchema = z
  .string()
  .trim()
  .regex(/^\d{3,6}$/, 'Train ID must be 3 to 6 digits');

const stationSchema = z.string().trim().min(2, 'Station code required').max(12);

export const CreateTripSchema = z
  .object({
    legA: z.object({
      train: trainIdSchema,
      station: stationSchema,
      schedArrival: isoDatetimeSchema,
    }),
    legB: z.object({
      train: trainIdSchema,
      station: stationSchema,
      schedDeparture: isoDatetimeSchema,
    }),
    transferMin: z.number().min(3).max(60),
    fog: z.number().min(0.5).max(2).optional(),
    scenarioId: z.string().trim().min(1).max(40).optional(),
    simSpeed: z.number().min(1).max(600).optional(),
    email: z.union([z.string().trim().email(), z.literal('')]).optional(),
  })
  .refine(
    (data) => Date.parse(data.legB.schedDeparture) >= Date.parse(data.legA.schedArrival) - 120 * 60_000,
    {
      message: 'Onward departure must be after feeder arrival minus 120 minutes',
      path: ['legB', 'schedDeparture'],
    },
  );

function json(statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: {
      ...CORS_HEADERS,
      'content-type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  };
}

function errorJson(statusCode: number, code: string, message: string): APIGatewayProxyStructuredResultV2 {
  const payload: ApiErrorBody = { error: { code, message } };
  return json(statusCode, payload);
}

const EMPTY_ASSESSMENT: Assessment = {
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
};

export interface HandlerDeps {
  store: TripStore;
  provider: TrainProvider;
  notifier: AlertNotifier;
  nowFn?: () => number;
  runtime?: FogRuntime;
  /** GET /live/{train}: real-time lookup through the live-data router. Absent = route answers 501. */
  live?: (q: LiveQuery) => Promise<RouterResponse>;
}

type WarmupOrHttpEvent = APIGatewayProxyEventV2 | { warmup?: boolean };

function resolveRuntime(): FogRuntime {
  return process.env.FOG_RUNTIME === 'local' ? 'local' : 'aws';
}

function buildMeta(runtime: FogRuntime): MetaResponse {
  return {
    runtime,
    scenarios: listScenarioMeta(),
    stations: STATIONS,
    trains: TRAINS,
    defaults: {
      scenarioId: DEFAULT_SCENARIO_ID,
      simSpeed: 60,
      fog: 1.4,
      transferMin: 10,
      station: 'CNB',
      demoTrip: {
        legA: { train: '12420', station: 'CNB', offsetFromNowMin: 60 },
        legB: { train: '22434', station: 'CNB', offsetFromNowMin: 95 },
        transferMin: 10,
        fog: 1.4,
        scenarioId: DEFAULT_SCENARIO_ID,
        simSpeed: 60,
      },
    },
    notice: `Simulated feed · ${TIMETABLE_LABEL}`,
  };
}

export function createAppHandler(deps: HandlerDeps) {
  const nowFn = deps.nowFn ?? Date.now;
  const runtime = deps.runtime ?? resolveRuntime();

  return async function handle(event: WarmupOrHttpEvent): Promise<APIGatewayProxyStructuredResultV2> {
    if ('warmup' in event && event.warmup) {
      return { statusCode: 200, headers: CORS_HEADERS, body: 'ok' };
    }

    const httpEvent = event as APIGatewayProxyEventV2 & { httpMethod?: string; path?: string };
    const method = (httpEvent.requestContext?.http?.method ?? httpEvent.httpMethod ?? 'GET').toUpperCase();
    const rawPath = httpEvent.rawPath ?? httpEvent.path ?? '/';

    if (method === 'OPTIONS') {
      return { statusCode: 204, headers: CORS_HEADERS, body: '' };
    }

    try {
      if (method === 'GET' && rawPath === '/meta') {
        console.log("Hit /meta endpoint");
        return json(200, buildMeta(runtime));
      }

      if (method === 'POST' && rawPath === '/trips') {
        const rawBody = httpEvent.isBase64Encoded && httpEvent.body
          ? Buffer.from(httpEvent.body, 'base64').toString('utf8')
          : (httpEvent.body ?? '');

        if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
          return errorJson(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 8 KB limit');
        }

        let parsedJson: unknown;
        try {
          parsedJson = rawBody ? JSON.parse(rawBody) : {};
        } catch {
          return errorJson(400, 'INVALID_JSON', 'Request body must be valid JSON');
        }

        const validated = CreateTripSchema.safeParse(parsedJson);
        if (!validated.success) {
          const msg = validated.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
          return errorJson(400, 'VALIDATION_ERROR', msg);
        }

        const input = validated.data;
        const scenario = getScenario(input.scenarioId);
        const schedA = Date.parse(input.legA.schedArrival);
        const schedB = Date.parse(input.legB.schedDeparture);
        const realNow = nowFn();
        const simStart = schedA - scenario.startBeforeArrivalMin * 60_000;
        const email = input.email && input.email.length > 0 ? input.email : undefined;
        const tripId = nanoid(14);

        const initialTrip: TripRecord = {
          tripId,
          status: 'ACTIVE',
          legA: {
            train: input.legA.train,
            station: input.legA.station,
            schedTime: input.legA.schedArrival,
            scheduled: schedA,
          },
          legB: {
            train: input.legB.train,
            station: input.legB.station,
            schedTime: input.legB.schedDeparture,
            scheduled: schedB,
          },
          transferMin: input.transferMin,
          fog: input.fog ?? scenario.defaultFog,
          scenarioId: scenario.id,
          simStart,
          simSpeed: input.simSpeed ?? 60,
          createdAt: realNow,
          state: 'SAFE',
          improveStreak: 0,
          lastAssessment: EMPTY_ASSESSMENT,
          lastAlternatives: [],
          version: 0,
          ...(email ? { email } : {}),
          ttl: Math.floor((realNow + SEVEN_DAYS_MS) / 1000),
        };

        await deps.store.createTrip(initialTrip);

        if (email) {
          try {
            await deps.notifier.subscribeEmail(tripId, email);
          } catch (err) {
            console.warn(JSON.stringify({ tripId, warn: 'sns_subscribe_failed', message: String(err) }));
          }
        }

        await evaluateTrip(deps.store, deps.provider, deps.notifier, initialTrip, realNow);
        return json(201, { tripId });
      }

      const liveMatch = rawPath.match(/^\/live\/([^/]+)$/);
      if (method === 'GET' && liveMatch) {
        if (!deps.live) {
          return errorJson(501, 'LIVE_NOT_CONFIGURED', 'Live lookups are not configured on this server');
        }
        const qs = httpEvent.queryStringParameters ?? {};
        const res = await deps.live({
          train: decodeURIComponent(liveMatch[1]),
          station: qs.station ?? '',
          side: (qs.side ?? 'arrival') as LiveQuery['side'],
          ...(qs.date ? { date: qs.date } : {}),
        });
        const status = res.ok ? 200 : res.error?.code === 'BAD_REQUEST' ? 400 : res.error?.code === 'NOT_FOUND' ? 404 : 502;
        return json(status, res);
      }

      const evalMatch = rawPath.match(/^\/trips\/([^/]+)\/evaluate$/);
      if (method === 'POST' && evalMatch) {
        const tripId = decodeURIComponent(evalMatch[1]);
        const trip = await deps.store.getTrip(tripId);
        if (!trip) {
          return errorJson(404, 'TRIP_NOT_FOUND', `Trip ${tripId} not found`);
        }
        const res = await evaluateTrip(deps.store, deps.provider, deps.notifier, trip, nowFn());
        return json(200, {
          trip: res.trip,
          assessment: res.assessment,
          alternatives: res.alternatives,
          events: res.events,
          simNow: res.simNow,
        });
      }

      const tripMatch = rawPath.match(/^\/trips\/([^/]+)$/);
      if (tripMatch) {
        const tripId = decodeURIComponent(tripMatch[1]);
        if (method === 'GET') {
          const trip = await deps.store.getTrip(tripId);
          if (!trip) {
            return errorJson(404, 'TRIP_NOT_FOUND', `Trip ${tripId} not found`);
          }
          const events = await deps.store.listEvents(tripId);
          return json(200, {
            trip,
            assessment: trip.lastAssessment,
            alternatives: trip.lastAlternatives,
            events,
            simNow: virtualNow(trip, nowFn()),
          });
        }
        if (method === 'DELETE') {
          const closed = await deps.store.closeTrip(tripId);
          if (!closed) {
            return errorJson(404, 'TRIP_NOT_FOUND', `Trip ${tripId} not found`);
          }
          return { statusCode: 204, headers: CORS_HEADERS, body: '' };
        }
      }

      return errorJson(404, 'NOT_FOUND', `Route ${method} ${rawPath} not found`);
    } catch (err) {
      console.error(JSON.stringify({ error: 'unhandled_api_error', message: String(err) }));
      return errorJson(500, 'INTERNAL_ERROR', 'Internal server error');
    }
  };
}

let cachedHandler: ReturnType<typeof createAppHandler> | null = null;
export const handler = async (event: WarmupOrHttpEvent): Promise<APIGatewayProxyStructuredResultV2> => {
  if (!cachedHandler) {
    cachedHandler = createAppHandler({
      store: getStore(),
      provider: getProvider(),
      notifier: getNotifier(),
      live: awsLiveLookup,
    });
  }
  return cachedHandler(event);
};
