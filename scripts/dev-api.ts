import http from 'node:http';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { Alternative, Assessment, State, TripRecord } from '../packages/core/src';
import { createAppHandler } from '../services/backend/src/api';
import { formatAlertMessage, type AlertNotifier } from '../services/backend/src/alerts';
import { runCheckerTick } from '../services/backend/src/checker';
import { MemoryTripStore } from '../services/backend/src/db';
import { simProvider } from '../services/backend/src/provider/sim';
import { createLiveRouter, DEFAULT_ORDER, type SourceName } from '../services/backend/src/provider/liveRouter';
import type { Side } from '../services/backend/src/provider/railradar';

// Local only: API keys from the git-ignored .env (RAILRADAR_API_KEY, RAILCORE_API_KEY). Missing file = live route disabled.
try {
  process.loadEnvFile('.env');
} catch {
  /* no .env */
}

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

// Dev-only routes (not part of the deployed API contract, AGENTS.md section 6). Guide: LIVE_DATA_ROUTER.md
//   GET /dev/live/:train?station=CNB&side=arrival|departure[&date=YYYY-MM-DD][&sources=railradar,railcore,datameet]
//   GET /dev/live-health
// The router tries the sources in order and always answers in the same envelope.
const liveRouter = createLiveRouter();

async function handleDevLive(url: URL): Promise<{ status: number; body: unknown }> {
  const sourcesParam = url.searchParams.get('sources');
  const order = sourcesParam ? (sourcesParam.split(',').map((s) => s.trim()).filter(Boolean) as SourceName[]) : DEFAULT_ORDER;
  const result = await liveRouter.lookup(
    {
      train: decodeURIComponent(url.pathname.slice('/dev/live/'.length)),
      station: url.searchParams.get('station') ?? '',
      side: (url.searchParams.get('side') ?? 'arrival') as Side,
      date: url.searchParams.get('date') ?? undefined,
    },
    order,
  );
  const status = result.ok ? 200 : result.error?.code === 'BAD_REQUEST' ? 400 : result.error?.code === 'NOT_FOUND' ? 404 : 502;
  return { status, body: result };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const method = (req.method ?? 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  if (method === 'GET' && url.pathname === '/dev/live-health') {
    res.writeHead(200, { ...CORS_HEADERS, 'content-type': 'application/json' });
    res.end(JSON.stringify(liveRouter.health(), null, 2));
    return;
  }

  if (method === 'GET' && url.pathname.startsWith('/dev/live/')) {
    const { status, body } = await handleDevLive(url);
    res.writeHead(status, { ...CORS_HEADERS, 'content-type': 'application/json' });
    res.end(JSON.stringify(body, null, 2));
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
