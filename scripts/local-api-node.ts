import { readFileSync } from 'node:fs';
import http from 'node:http';
import { resolve } from 'node:path';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { FOG_TABLE_SCHEMA } from '../packages/core/src/schema';

function loadEnvFile(envPath: string): void {
  let content: string;
  try {
    content = readFileSync(envPath, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function applyLocalDefaults(): void {
  loadEnvFile(resolve(process.cwd(), '.env'));
  process.env.AWS_ENDPOINT_URL ??= 'http://localhost:4566';
  process.env.AWS_REGION ??= 'ap-south-1';
  process.env.AWS_ACCESS_KEY_ID ??= 'test';
  process.env.AWS_SECRET_ACCESS_KEY ??= 'test';
  process.env.TABLE_NAME ??= FOG_TABLE_SCHEMA.defaultTableName;
  process.env.TOPIC_ARN ??= `arn:aws:sns:${process.env.AWS_REGION}:000000000000:${FOG_TABLE_SCHEMA.defaultTopicName}`;
  process.env.FOG_RUNTIME ??= 'local';
}

const PORT = Number(process.env.PORT ?? 3000);

async function main() {
  applyLocalDefaults();
  const { handler, CORS_HEADERS } = await import('../services/backend/src/api');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
    const method = (req.method ?? 'GET').toUpperCase();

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
      headers: Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : (v ?? '')]),
      ),
      requestContext: {
        accountId: '000000000000',
        apiId: 'local-node',
        domainName: `localhost:${PORT}`,
        domainPrefix: 'local',
        http: {
          method,
          path: url.pathname,
          protocol: 'HTTP/1.1',
          sourceIp: '127.0.0.1',
          userAgent: req.headers['user-agent'] ?? 'local-api-node',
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

    const result = await handler(event);
    res.writeHead(result.statusCode ?? 200, {
      ...CORS_HEADERS,
      ...(result.headers as Record<string, string> | undefined),
    });
    res.end(result.body ?? '');
  });

  server.listen(PORT, '0.0.0.0', () => {
    const liveStatus = process.env.RAILCORE_API_KEY?.trim() ? 'enabled' : 'disabled (no RAILCORE_API_KEY)';
    console.log(`Fog Mode API listening at http://localhost:${PORT}`);
    console.log(
      `Runtime: ${process.env.FOG_RUNTIME} | Simulated (v1): enabled | Live (v2): ${liveStatus} | Endpoint: ${process.env.AWS_ENDPOINT_URL}`,
    );
  });
}

main().catch((err) => {
  console.error('local-api-node failed:', err);
  process.exit(1);
});
