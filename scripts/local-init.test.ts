import { describe, it, expect } from 'vitest';
import {
  CreateTableCommand,
  DescribeTableCommand,
  DescribeTimeToLiveCommand,
  UpdateTimeToLiveCommand,
} from '@aws-sdk/client-dynamodb';
import { PutRuleCommand } from '@aws-sdk/client-eventbridge';
import { CreateTopicCommand } from '@aws-sdk/client-sns';
import { ensureLocalResources } from './local-init';

describe('local-init idempotency', () => {
  it('creates resources on first run and skips table/TTL creation on re-run', async () => {
    let tableCreated = false;
    let ttlEnabled = false;
    const ops: string[] = [];

    const ddb = {
      async send(cmd: unknown) {
        if (cmd instanceof DescribeTableCommand) {
          ops.push('DescribeTable');
          if (!tableCreated) {
            const err = new Error('Table not found');
            err.name = 'ResourceNotFoundException';
            throw err;
          }
          return { Table: { TableArn: 'arn:aws:dynamodb:ap-south-1:000000000000:table/FogTable' } };
        }
        if (cmd instanceof CreateTableCommand) {
          ops.push('CreateTable');
          tableCreated = true;
          return { TableDescription: { TableArn: 'arn:aws:dynamodb:ap-south-1:000000000000:table/FogTable' } };
        }
        if (cmd instanceof DescribeTimeToLiveCommand) {
          ops.push('DescribeTTL');
          return { TimeToLiveDescription: { TimeToLiveStatus: ttlEnabled ? 'ENABLED' : 'DISABLED' } };
        }
        if (cmd instanceof UpdateTimeToLiveCommand) {
          ops.push('UpdateTTL');
          ttlEnabled = true;
          return {};
        }
        throw new Error(`Unexpected DDB command: ${String(cmd)}`);
      },
    };

    const sns = {
      async send(cmd: unknown) {
        if (cmd instanceof CreateTopicCommand) {
          ops.push('CreateTopic');
          return { TopicArn: 'arn:aws:sns:ap-south-1:000000000000:fog-mode-alerts' };
        }
        throw new Error(`Unexpected SNS command: ${String(cmd)}`);
      },
    };

    const events = {
      async send(cmd: unknown) {
        if (cmd instanceof PutRuleCommand) {
          ops.push('PutRule');
          return { RuleArn: 'arn:aws:events:ap-south-1:000000000000:rule/fog-checker-every-minute' };
        }
        throw new Error(`Unexpected EventBridge command: ${String(cmd)}`);
      },
    };

    // First run: creates table, enables TTL, creates topic and rule
    const first = await ensureLocalResources({ ddb, sns, events });
    expect(first.tableName).toBe('FogTable');
    expect(first.topicArn).toBe('arn:aws:sns:ap-south-1:000000000000:fog-mode-alerts');
    expect(first.ruleName).toBe('fog-checker-every-minute');
    expect(ops).toEqual(['DescribeTable', 'CreateTable', 'DescribeTTL', 'UpdateTTL', 'CreateTopic', 'PutRule']);

    ops.length = 0;

    // Second run: skips CreateTable & UpdateTTL, stays idempotent
    const second = await ensureLocalResources({ ddb, sns, events });
    expect(second).toEqual(first);
    expect(ops).toEqual(['DescribeTable', 'DescribeTTL', 'CreateTopic', 'PutRule']);
  });
});
