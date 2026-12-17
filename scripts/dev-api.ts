import http from 'node:http';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { Alternative, Assessment, State, TripRecord } from '../packages/core/src';
import { createAppHandler } from '../services/backend/src/api';
import { formatAlertMessage, type AlertNotifier } from '../services/backend/src/alerts';
import { runCheckerTick } from '../services/backend/src/checker';
import { MemoryTripStore } from '../services/backend/src/db';
import { simProvider } from '../services/backend/src/provider/sim';

const PORT = Number(process.env.PORT ?? 8787);
const CHECK_INTERVAL_MS = Number(process.env.CHECK_INTERVAL_MS ?? 5000);
const store = new MemoryTripStore();

const consoleNotifier: AlertNotifier = {
  async subscribeEmail(tripId: string, email: string) {
    console.log(`[Local SNS Subscribe] tripId=${tripId} email=${email} (auto-confirmed in local demo)`);
  },
  async publishAlert(
    trip: TripRecord,
    from: State | null,
    to: State,
    assessment: Assessment,
    alternatives: Alternative[],
  ) {
    const { subject, body } = formatAlertMessage(trip, from, to, assessment, alternatives);
    console.log(`\n[Local SNS Alert]\nSubject: ${subject}\n${body}\n`);
  },
};

const app = createAppHandler({
  store,
  provider: simProvider,
  notifier: consoleNotifier,
});

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
  'access-control-allow-headers': 'content-type',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const method = (req.method ?? 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const body = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : undefined;

  const event: APIGatewayProxyEventV2 = {
    version: '2.0',
    routeKey: `${method} ${url.pathname}`,
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers: { 'content-type': req.headers['content-type'] ?? 'application/json' },
    requestContext: {
      accountId: 'local',
      apiId: 'local',
      domainName: `127.0.0.1:${PORT}`,
      domainPrefix: 'local',
      http: {
        method,
        path: url.pathname,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: req.headers['user-agent'] ?? 'local',
      },
      requestId: `local-${Date.now()}`,
      routeKey: `${method} ${url.pathname}`,
      stage: '$default',
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
    },
    isBase64Encoded: false,
    body,
  };

  const result = await app(event);
  res.writeHead(result.statusCode ?? 200, {
    ...CORS_HEADERS,
    ...(result.headers as Record<string, string> | undefined),
  });
  res.end(result.body ?? '');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Local Fog Mode API listening at http://127.0.0.1:${PORT}`);
  console.log(`Background checker tick running every ${CHECK_INTERVAL_MS / 1000}s`);
});

setInterval(() => {
  runCheckerTick(store, simProvider, consoleNotifier).catch((err) => {
    console.error('[Local Checker Error]', err);
  });
}, CHECK_INTERVAL_MS);
