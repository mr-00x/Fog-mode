import { pathToFileURL } from 'node:url';
import {
  CreateTableCommand,
  DescribeTableCommand,
  DescribeTimeToLiveCommand,
  DynamoDBClient,
  UpdateTimeToLiveCommand,
} from '@aws-sdk/client-dynamodb';
import { EventBridgeClient, PutRuleCommand } from '@aws-sdk/client-eventbridge';
import { CreateTopicCommand, SNSClient } from '@aws-sdk/client-sns';
import { FOG_TABLE_SCHEMA } from '../packages/core/src/schema';

export interface LocalInitClients {
  ddb: Pick<DynamoDBClient, 'send'>;
  sns: Pick<SNSClient, 'send'>;
  events: Pick<EventBridgeClient, 'send'>;
}

export interface LocalInitResult {
  tableName: string;
  tableArn?: string;
  topicName: string;
  topicArn?: string;
  ruleName: string;
  ruleArn?: string;
}

export interface LocalInitOptions {
  tableName?: string;
  topicName?: string;
  ruleName?: string;
}

export async function ensureLocalResources(
  clients: LocalInitClients,
  opts: LocalInitOptions = {},
): Promise<LocalInitResult> {
  const tableName = opts.tableName ?? process.env.TABLE_NAME ?? FOG_TABLE_SCHEMA.defaultTableName;
  const topicName = opts.topicName ?? FOG_TABLE_SCHEMA.defaultTopicName;
  const ruleName = opts.ruleName ?? FOG_TABLE_SCHEMA.defaultRuleName;

  // 1. DynamoDB Table (idempotent)
  let tableArn: string | undefined;
  let tableExists = false;
  try {
    const desc = await clients.ddb.send(new DescribeTableCommand({ TableName: tableName }));
    tableExists = true;
    tableArn = desc.Table?.TableArn;
  } catch (err: unknown) {
    if ((err as { name?: string }).name !== 'ResourceNotFoundException') {
      throw err;
    }
  }

  if (!tableExists) {
    const created = await clients.ddb.send(
      new CreateTableCommand({
        TableName: tableName,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: FOG_TABLE_SCHEMA.pk, AttributeType: 'S' },
          { AttributeName: FOG_TABLE_SCHEMA.sk, AttributeType: 'S' },
          { AttributeName: FOG_TABLE_SCHEMA.gsi1pk, AttributeType: 'S' },
          { AttributeName: FOG_TABLE_SCHEMA.gsi1sk, AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: FOG_TABLE_SCHEMA.pk, KeyType: 'HASH' },
          { AttributeName: FOG_TABLE_SCHEMA.sk, KeyType: 'RANGE' },
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: FOG_TABLE_SCHEMA.gsi1Name,
            KeySchema: [
              { AttributeName: FOG_TABLE_SCHEMA.gsi1pk, KeyType: 'HASH' },
              { AttributeName: FOG_TABLE_SCHEMA.gsi1sk, KeyType: 'RANGE' },
            ],
            Projection: { ProjectionType: 'ALL' },
          },
        ],
        Tags: [{ Key: 'project', Value: 'fog-mode' }],
      }),
    );
    tableArn = created.TableDescription?.TableArn;
  }

  // Ensure TTL is enabled on `ttl`
  const ttlStatus = await clients.ddb.send(new DescribeTimeToLiveCommand({ TableName: tableName }));
  if (
    ttlStatus.TimeToLiveDescription?.TimeToLiveStatus !== 'ENABLED' &&
    ttlStatus.TimeToLiveDescription?.TimeToLiveStatus !== 'ENABLING'
  ) {
    await clients.ddb.send(
      new UpdateTimeToLiveCommand({
        TableName: tableName,
        TimeToLiveSpecification: {
          AttributeName: FOG_TABLE_SCHEMA.ttlAttr,
          Enabled: true,
        },
      }),
    );
  }

  // 2. SNS Topic (CreateTopic is natively idempotent)
  const topicRes = await clients.sns.send(
    new CreateTopicCommand({
      Name: topicName,
      Tags: [{ Key: 'project', Value: 'fog-mode' }],
    }),
  );

  // 3. EventBridge rule (PutRule is natively idempotent)
  const ruleRes = await clients.events.send(
    new PutRuleCommand({
      Name: ruleName,
      ScheduleExpression: 'rate(1 minute)',
      State: 'ENABLED',
      Description: 'Triggers Fog Mode checker every minute (emulated locally by checker-loop)',
    }),
  );

  return {
    tableName,
    tableArn,
    topicName,
    topicArn: topicRes.TopicArn,
    ruleName,
    ruleArn: ruleRes.RuleArn,
  };
}

async function main() {
  const endpoint = process.env.AWS_ENDPOINT_URL ?? 'http://localhost:4566';
  const region = process.env.AWS_REGION ?? 'ap-south-1';
  const clientConfig = {
    region,
    endpoint,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? 'test',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? 'test',
    },
  };

  const res = await ensureLocalResources({
    ddb: new DynamoDBClient(clientConfig),
    sns: new SNSClient(clientConfig),
    events: new EventBridgeClient(clientConfig),
  });

  console.log('LocalStack initialization complete:');
  console.log(`  DynamoDB Table : ${res.tableName}${res.tableArn ? ` (${res.tableArn})` : ''}`);
  console.log(`  SNS Topic      : ${res.topicName}${res.topicArn ? ` (${res.topicArn})` : ''}`);
  console.log(`  EventBridge    : ${res.ruleName}${res.ruleArn ? ` (${res.ruleArn})` : ''}`);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main().catch((err) => {
    console.error('local-init failed:', err);
    process.exit(1);
  });
}
