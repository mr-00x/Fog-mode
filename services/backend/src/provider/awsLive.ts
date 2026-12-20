/**
 * The live-data router as it runs in AWS Lambda (GET /live/{train}).
 *
 * - Keys: AWS Secrets Manager, secret LIVE_KEYS_SECRET_ID (JSON {RAILRADAR_API_KEY, RAILCORE_API_KEY}), read once per container.
 * - Timetable fallback: gzipped datameet index in S3 (TIMETABLE_BUCKET / TIMETABLE_KEY), loaded once per container.
 * - Shared cache, cooldowns and daily call caps: DynamoDB (TABLE_NAME, items LIVE#..., LIVECOOL#..., LIVECAP#...).
 * - Metrics: CloudWatch Embedded Metric Format log lines, namespace FogMode/Live (alarms and dashboard in template.yaml).
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { buildAwsClientConfig } from '../db';
import { istDate, timetableToObservation, type TimetableIndex } from './datameet';
import { createLiveRouter, defaultSources, type LiveQuery, type LiveRouter, type LiveSource, type RouterResponse, type SharedStore, type SourceName } from './liveRouter';

export const METRIC_NAMESPACE = 'FogMode/Live';

const clientConfig = buildAwsClientConfig();
const doc = DynamoDBDocumentClient.from(new DynamoDBClient(clientConfig), { marshallOptions: { removeUndefinedValues: true } });
const s3 = new S3Client(clientConfig);
const secrets = new SecretsManagerClient(clientConfig);

const DAY_S = 86_400;

/** DynamoDB-backed SharedStore. Items live in the existing single table and expire through its `ttl` attribute. */
export function dynamoSharedStore(table: string, caps: Partial<Record<SourceName, number>>, now: () => number = Date.now): SharedStore {
  return {
    async getCache(key) {
      const r = await doc.send(new GetCommand({ TableName: table, Key: { pk: `LIVE#${key}`, sk: 'CACHE' } }));
      if (!r.Item) return undefined;
      const value = JSON.parse(gunzipSync(Buffer.from(r.Item.value as Uint8Array)).toString('utf8'));
      return { at: Number(r.Item.at), value };
    },
    async putCache(key, entry) {
      await doc.send(new PutCommand({
        TableName: table,
        Item: { pk: `LIVE#${key}`, sk: 'CACHE', at: entry.at, value: gzipSync(JSON.stringify(entry.value)), ttl: Math.floor(entry.at / 1000) + DAY_S },
      }));
    },
    async getCooldown(name) {
      const r = await doc.send(new GetCommand({ TableName: table, Key: { pk: `LIVECOOL#${name}`, sk: 'STATE' } }));
      return r.Item ? { until: Number(r.Item.until), reason: String(r.Item.reason) } : undefined;
    },
    async putCooldown(name, entry) {
      await doc.send(new PutCommand({
        TableName: table,
        Item: { pk: `LIVECOOL#${name}`, sk: 'STATE', until: entry.until, reason: entry.reason, ttl: Math.ceil(entry.until / 1000) + 3600 },
      }));
    },
    async takeCall(name) {
      const cap = caps[name];
      if (cap === undefined) return true;
      try {
        await doc.send(new UpdateCommand({
          TableName: table,
          Key: { pk: `LIVECAP#${name}#${istDate(now())}`, sk: 'COUNT' },
          UpdateExpression: 'ADD calls :one SET #ttl = :ttl',
          ConditionExpression: 'attribute_not_exists(calls) OR calls < :cap',
          ExpressionAttributeNames: { '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':one': 1, ':cap': cap, ':ttl': Math.floor(now() / 1000) + 3 * DAY_S },
        }));
        return true;
      } catch (err) {
        if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return false;
        throw err;
      }
    },
  };
}

/** Removes a cooldown item (used by scripts and tests; the router itself lets expired cooldowns age out). */
export async function clearSharedCooldown(table: string, name: SourceName): Promise<void> {
  await doc.send(new DeleteCommand({ TableName: table, Key: { pk: `LIVECOOL#${name}`, sk: 'STATE' } }));
}

let keysPromise: Promise<Record<string, string | undefined>> | undefined;
function loadKeys(): Promise<Record<string, string | undefined>> {
  const id = process.env.LIVE_KEYS_SECRET_ID;
  if (!id) return Promise.resolve({});
  keysPromise ??= secrets.send(new GetSecretValueCommand({ SecretId: id })).then((out) => JSON.parse(out.SecretString ?? '{}'));
  keysPromise.catch(() => { keysPromise = undefined; });
  return keysPromise;
}

let indexPromise: Promise<TimetableIndex> | undefined;
function loadIndexFromS3(): Promise<TimetableIndex> {
  indexPromise ??= (async () => {
    const out = await s3.send(new GetObjectCommand({ Bucket: process.env.TIMETABLE_BUCKET, Key: process.env.TIMETABLE_KEY ?? 'timetable_index.json.gz' }));
    if (!out.Body) throw new Error('timetable object is empty');
    return JSON.parse(gunzipSync(await out.Body.transformToByteArray()).toString('utf8')) as TimetableIndex;
  })();
  indexPromise.catch(() => { indexPromise = undefined; });
  return indexPromise;
}

/** Timetable source that reads the index from S3 instead of the local disk. */
export const s3TimetableSource: LiveSource = {
  name: 'datameet',
  live: false,
  unavailable: () => (process.env.TIMETABLE_BUCKET ? null : 'TIMETABLE_BUCKET not set'),
  fetch: async () => ({ raw: await loadIndexFromS3() }),
  map: (raw, q) => timetableToObservation(raw as TimetableIndex, q.train, q.station, q.side, q.date ?? istDate()),
  cacheKey: () => 'index',
};

/** One CloudWatch EMF log line per source that ran, plus quota levels and a lookup-failed counter. */
export function emitMetrics(res: RouterResponse, log: (line: string) => void = console.log): void {
  const ts = Date.now();
  for (const a of res.attempts) {
    if (a.outcome !== 'ok' && a.outcome !== 'cached' && a.outcome !== 'failed') continue;
    log(JSON.stringify({
      _aws: { Timestamp: ts, CloudWatchMetrics: [{ Namespace: METRIC_NAMESPACE, Dimensions: [['Source']], Metrics: [
        { Name: 'Answers', Unit: 'Count' }, { Name: 'CacheHits', Unit: 'Count' }, { Name: 'Failures', Unit: 'Count' }, { Name: 'LatencyMs', Unit: 'Milliseconds' },
      ] }] },
      Source: a.source,
      Answers: a.outcome === 'ok' ? 1 : 0,
      CacheHits: a.outcome === 'cached' ? 1 : 0,
      Failures: a.outcome === 'failed' ? 1 : 0,
      LatencyMs: a.ms ?? 0,
      ...(a.status ? { HttpStatus: a.status } : {}),
    }));
  }
  const month = res.quota?.monthRemaining;
  const day = res.quota?.dayRemaining;
  if (res.source && (month !== undefined || day !== undefined)) {
    const metrics = [
      ...(month !== undefined ? [{ Name: 'QuotaMonthRemaining', Unit: 'Count' }] : []),
      ...(day !== undefined ? [{ Name: 'QuotaDayRemaining', Unit: 'Count' }] : []),
    ];
    log(JSON.stringify({
      _aws: { Timestamp: ts, CloudWatchMetrics: [{ Namespace: METRIC_NAMESPACE, Dimensions: [['Source']], Metrics: metrics }] },
      Source: res.source,
      ...(month !== undefined ? { QuotaMonthRemaining: month } : {}),
      ...(day !== undefined ? { QuotaDayRemaining: day } : {}),
    }));
  }
  log(JSON.stringify({
    _aws: { Timestamp: ts, CloudWatchMetrics: [{ Namespace: METRIC_NAMESPACE, Dimensions: [[]], Metrics: [{ Name: 'LookupFailed', Unit: 'Count' }] }] },
    LookupFailed: res.ok || res.error?.code === 'BAD_REQUEST' || res.error?.code === 'NOT_FOUND' ? 0 : 1,
    train: res.query.train,
    station: res.query.station,
    source: res.source,
  }));
}

function numEnv(name: string): number | undefined {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : undefined;
}

function buildRouter(keys: Record<string, string | undefined>): LiveRouter {
  const sources = { ...defaultSources(keys), datameet: s3TimetableSource };
  const table = process.env.TABLE_NAME;
  const shared = table
    ? dynamoSharedStore(table, { railradar: numEnv('LIVE_CAP_RAILRADAR'), railcore: numEnv('LIVE_CAP_RAILCORE') })
    : undefined;
  return createLiveRouter({ sources, shared, cacheMs: numEnv('LIVE_CACHE_MS') ?? 600_000 });
}

let router: LiveRouter | undefined;
async function getRouter(): Promise<LiveRouter> {
  if (router) return router;
  try {
    router = buildRouter(await loadKeys());
    return router;
  } catch (err) {
    // Secret missing or unreadable: answer from the timetable only, and try the secret again next request.
    console.error(JSON.stringify({ error: 'live_keys_unavailable', message: String(err) }));
    return buildRouter({});
  }
}

/** GET /live/{train} in Lambda: look up, record metrics, return the router envelope. */
export async function awsLiveLookup(q: LiveQuery): Promise<RouterResponse> {
  const router = await getRouter();
  const res = await router.lookup(q);
  emitMetrics(res);
  return res;
}
