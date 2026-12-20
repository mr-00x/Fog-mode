import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  FOG_TABLE_SCHEMA,
  type Alternative,
  type Assessment,
  type LegDebugSummary,
  type LegSourceInfo,
  type LiveAlternative,
  type LiveLegRecord,
  type State,
  type TripEvent,
  type TripRecord,
} from '@fog/core';

export function buildAwsClientConfig(env: NodeJS.ProcessEnv = process.env): {
  region: string;
  endpoint?: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
} {
  const region = env.AWS_REGION || env.AWS_DEFAULT_REGION || 'ap-south-1';
  const isLocal = env.FOG_RUNTIME === 'local';

  if (isLocal) {
    const endpoint = (env.LOCAL_AWS_ENDPOINT || env.AWS_ENDPOINT_URL || 'http://localstack:4566').trim();
    return {
      region,
      endpoint,
      credentials: {
        accessKeyId: 'test',
        secretAccessKey: 'test',
      },
    };
  }

  const endpoint = env.AWS_ENDPOINT_URL?.trim();
  return endpoint ? { region, endpoint } : { region };
}


const ddbClient = new DynamoDBClient(buildAwsClientConfig());
const docClient = DynamoDBDocumentClient.from(ddbClient, {
  marshallOptions: { removeUndefinedValues: true },
});

export interface CommitEvaluationInput {
  tripId: string;
  expectedVersion: number;
  nextState: State;
  improveStreak: number;
  lastAssessment: Assessment;
  lastAlternatives: Alternative[];
  close: boolean;
  event?: TripEvent;
  eventSeq: number;
  ttl: number;
  lastLiveRecordA?: LiveLegRecord;
  lastLiveRecordB?: LiveLegRecord;
  lastSourceA?: LegSourceInfo;
  lastSourceB?: LegSourceInfo;
  lastDebugA?: LegDebugSummary;
  lastDebugB?: LegDebugSummary;
  lastLiveRefreshAt?: number;
  liveAlternatives?: LiveAlternative[];
  liveAlternativesNote?: string;
}

export interface TripStore {
  createTrip(trip: TripRecord): Promise<void>;
  getTrip(tripId: string): Promise<TripRecord | null>;
  listEvents(tripId: string): Promise<TripEvent[]>;
  listActiveTrips(limit?: number): Promise<TripRecord[]>;
  commitEvaluation(input: CommitEvaluationInput): Promise<'OK' | 'CONFLICT'>;
  closeTrip(tripId: string): Promise<boolean>;
}

const pkFor = (tripId: string) => `TRIP#${tripId}`;
const META_SK = 'META';
const evtSk = (at: number, seq: number) => `EVT#${String(Math.max(0, Math.round(at))).padStart(13, '0')}#${String(seq).padStart(4, '0')}`;
const { pk: PK_ATTR, sk: SK_ATTR, gsi1Name: GSI1_NAME, gsi1pk: GSI1_PK, gsi1sk: GSI1_SK } = FOG_TABLE_SCHEMA;

interface DynamoTripItem extends TripRecord {
  pk: string;
  sk: string;
  gsi1pk?: string;
  gsi1sk?: string;
}

interface DynamoEventItem extends TripEvent {
  pk: string;
  sk: string;
  ttl: number;
}

function stripTripKeys(item: DynamoTripItem): TripRecord {
  const { pk: _pk, sk: _sk, gsi1pk: _g1, gsi1sk: _g2, ...rest } = item;
  return rest;
}

function stripEventKeys(item: DynamoEventItem): TripEvent {
  const { pk: _pk, sk: _sk, ttl: _ttl, ...rest } = item;
  return rest;
}

export class DynamoTripStore implements TripStore {
  constructor(private readonly tableName: string) {}

  async createTrip(trip: TripRecord): Promise<void> {
    const item: DynamoTripItem = {
      ...trip,
      pk: pkFor(trip.tripId),
      sk: META_SK,
      ...(trip.status === 'ACTIVE' ? { gsi1pk: 'ACTIVE', gsi1sk: `${trip.createdAt}#${trip.tripId}` } : {}),
    };
    await docClient.send(
      new PutCommand({
        TableName: this.tableName,
        Item: item,
        ConditionExpression: `attribute_not_exists(${PK_ATTR})`,
      }),
    );
  }

  async getTrip(tripId: string): Promise<TripRecord | null> {
    const res = await docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { [PK_ATTR]: pkFor(tripId), [SK_ATTR]: META_SK },
      }),
    );
    if (!res.Item) return null;
    return stripTripKeys(res.Item as DynamoTripItem);
  }

  async listEvents(tripId: string): Promise<TripEvent[]> {
    const res = await docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: `${PK_ATTR} = :pk AND begins_with(${SK_ATTR}, :prefix)`,
        ExpressionAttributeValues: {
          ':pk': pkFor(tripId),
          ':prefix': 'EVT#',
        },
        ScanIndexForward: true,
      }),
    );
    return ((res.Items ?? []) as DynamoEventItem[]).map(stripEventKeys);
  }

  async listActiveTrips(limit = 200): Promise<TripRecord[]> {
    const res = await docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: GSI1_NAME,
        KeyConditionExpression: `${GSI1_PK} = :active`,
        ExpressionAttributeValues: { ':active': 'ACTIVE' },
        Limit: limit,
      }),
    );
    return ((res.Items ?? []) as DynamoTripItem[]).map(stripTripKeys);
  }

  async commitEvaluation(input: CommitEvaluationInput): Promise<'OK' | 'CONFLICT'> {
    const setParts = [
      '#state = :state',
      'improveStreak = :streak',
      'lastAssessment = :asmt',
      'lastAlternatives = :alts',
      'version = :nextVer',
    ];
    if (input.close) setParts.push('#status = :closed');
    if (input.lastLiveRecordA !== undefined) setParts.push('lastLiveRecordA = :lrA');
    if (input.lastLiveRecordB !== undefined) setParts.push('lastLiveRecordB = :lrB');
    if (input.lastSourceA !== undefined) setParts.push('lastSourceA = :srcA');
    if (input.lastSourceB !== undefined) setParts.push('lastSourceB = :srcB');
    if (input.lastDebugA !== undefined) setParts.push('lastDebugA = :dbgA');
    if (input.lastDebugB !== undefined) setParts.push('lastDebugB = :dbgB');
    if (input.lastLiveRefreshAt !== undefined) setParts.push('lastLiveRefreshAt = :lrAt');
    if (input.liveAlternatives !== undefined) setParts.push('liveAlternatives = :liveAlts');
    if (input.liveAlternativesNote !== undefined) setParts.push('liveAlternativesNote = :liveAltsNote');

    const updateExpr = input.close
      ? `SET ${setParts.join(', ')} REMOVE ${GSI1_PK}, ${GSI1_SK}`
      : `SET ${setParts.join(', ')}`;

    const exprValues: Record<string, unknown> = {
      ':state': input.nextState,
      ':streak': input.improveStreak,
      ':asmt': input.lastAssessment,
      ':alts': input.lastAlternatives,
      ':nextVer': input.expectedVersion + 1,
      ':expectedVer': input.expectedVersion,
      ...(input.close ? { ':closed': 'CLOSED' } : {}),
      ...(input.lastLiveRecordA !== undefined ? { ':lrA': input.lastLiveRecordA } : {}),
      ...(input.lastLiveRecordB !== undefined ? { ':lrB': input.lastLiveRecordB } : {}),
      ...(input.lastSourceA !== undefined ? { ':srcA': input.lastSourceA } : {}),
      ...(input.lastSourceB !== undefined ? { ':srcB': input.lastSourceB } : {}),
      ...(input.lastDebugA !== undefined ? { ':dbgA': input.lastDebugA } : {}),
      ...(input.lastDebugB !== undefined ? { ':dbgB': input.lastDebugB } : {}),
      ...(input.lastLiveRefreshAt !== undefined ? { ':lrAt': input.lastLiveRefreshAt } : {}),
      ...(input.liveAlternatives !== undefined ? { ':liveAlts': input.liveAlternatives } : {}),
      ...(input.liveAlternativesNote !== undefined ? { ':liveAltsNote': input.liveAlternativesNote } : {}),
    };

    const exprNames: Record<string, string> = {
      '#state': 'state',
      ...(input.close ? { '#status': 'status' } : {}),
    };

    const transactItems: NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']> = [
      {
        Update: {
          TableName: this.tableName,
          Key: { pk: pkFor(input.tripId), sk: META_SK },
          UpdateExpression: updateExpr,
          ConditionExpression: 'attribute_exists(pk) AND version = :expectedVer',
          ExpressionAttributeNames: exprNames,
          ExpressionAttributeValues: exprValues,
        },
      },
    ];

    if (input.event) {
      const evtItem: DynamoEventItem = {
        ...input.event,
        pk: pkFor(input.tripId),
        sk: evtSk(input.event.at, input.eventSeq),
        ttl: input.ttl,
      };
      transactItems.push({
        Put: {
          TableName: this.tableName,
          Item: evtItem,
        },
      });
    }

    try {
      await docClient.send(new TransactWriteCommand({ TransactItems: transactItems }));
      return 'OK';
    } catch (err: unknown) {
      const e = err as { name?: string; CancellationReasons?: Array<{ Code?: string }> };
      if (
        e.name === 'TransactionCanceledException' &&
        e.CancellationReasons?.some((r) => r.Code === 'ConditionalCheckFailed')
      ) {
        return 'CONFLICT';
      }
      if (e.name === 'ConditionalCheckFailedException') {
        return 'CONFLICT';
      }
      throw err;
    }
  }

  async closeTrip(tripId: string): Promise<boolean> {
    try {
      await docClient.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { pk: pkFor(tripId), sk: META_SK },
          UpdateExpression: 'SET #status = :closed REMOVE gsi1pk, gsi1sk',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':closed': 'CLOSED' },
        }),
      );
      return true;
    } catch (err: unknown) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') {
        return false;
      }
      throw err;
    }
  }
}

export class MemoryTripStore implements TripStore {
  private readonly trips = new Map<string, TripRecord>();
  private readonly events = new Map<string, Array<{ sk: string; event: TripEvent }>>();

  async createTrip(trip: TripRecord): Promise<void> {
    if (this.trips.has(trip.tripId)) {
      throw new Error('ConditionalCheckFailedException');
    }
    this.trips.set(trip.tripId, structuredClone(trip));
    this.events.set(trip.tripId, []);
  }

  async getTrip(tripId: string): Promise<TripRecord | null> {
    const t = this.trips.get(tripId);
    return t ? structuredClone(t) : null;
  }

  async listEvents(tripId: string): Promise<TripEvent[]> {
    const list = this.events.get(tripId) ?? [];
    return [...list].sort((a, b) => a.sk.localeCompare(b.sk)).map((x) => structuredClone(x.event));
  }

  async listActiveTrips(limit = 200): Promise<TripRecord[]> {
    return [...this.trips.values()]
      .filter((t) => t.status === 'ACTIVE')
      .sort((a, b) => `${a.createdAt}#${a.tripId}`.localeCompare(`${b.createdAt}#${b.tripId}`))
      .slice(0, limit)
      .map((t) => structuredClone(t));
  }

  async commitEvaluation(input: CommitEvaluationInput): Promise<'OK' | 'CONFLICT'> {
    const current = this.trips.get(input.tripId);
    if (!current || current.version !== input.expectedVersion) {
      return 'CONFLICT';
    }
    const updated: TripRecord = {
      ...current,
      state: input.nextState,
      improveStreak: input.improveStreak,
      lastAssessment: structuredClone(input.lastAssessment),
      lastAlternatives: structuredClone(input.lastAlternatives),
      version: input.expectedVersion + 1,
      status: input.close ? 'CLOSED' : current.status,
      ...(input.lastLiveRecordA !== undefined ? { lastLiveRecordA: structuredClone(input.lastLiveRecordA) } : {}),
      ...(input.lastLiveRecordB !== undefined ? { lastLiveRecordB: structuredClone(input.lastLiveRecordB) } : {}),
      ...(input.lastSourceA !== undefined ? { lastSourceA: structuredClone(input.lastSourceA) } : {}),
      ...(input.lastSourceB !== undefined ? { lastSourceB: structuredClone(input.lastSourceB) } : {}),
      ...(input.lastDebugA !== undefined ? { lastDebugA: structuredClone(input.lastDebugA) } : {}),
      ...(input.lastDebugB !== undefined ? { lastDebugB: structuredClone(input.lastDebugB) } : {}),
      ...(input.lastLiveRefreshAt !== undefined ? { lastLiveRefreshAt: input.lastLiveRefreshAt } : {}),
      ...(input.liveAlternatives !== undefined ? { liveAlternatives: structuredClone(input.liveAlternatives) } : {}),
      ...(input.liveAlternativesNote !== undefined ? { liveAlternativesNote: input.liveAlternativesNote } : {}),
    };
    this.trips.set(input.tripId, updated);
    if (input.event) {
      const arr = this.events.get(input.tripId) ?? [];
      arr.push({
        sk: evtSk(input.event.at, input.eventSeq),
        event: structuredClone(input.event),
      });
      this.events.set(input.tripId, arr);
    }
    return 'OK';
  }

  async closeTrip(tripId: string): Promise<boolean> {
    const current = this.trips.get(tripId);
    if (!current) return false;
    this.trips.set(tripId, { ...current, status: 'CLOSED' });
    return true;
  }
}

let cachedStore: TripStore | null = null;
export function getStore(): TripStore {
  if (!cachedStore) {
    const tableName = process.env.TABLE_NAME;
    cachedStore = tableName ? new DynamoTripStore(tableName) : new MemoryTripStore();
  }
  return cachedStore;
}
