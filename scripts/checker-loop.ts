import { FOG_TABLE_SCHEMA } from '../packages/core/src/schema';

function applyLocalDefaults(): void {
  process.env.AWS_ENDPOINT_URL ??= 'http://localhost:4566';
  process.env.AWS_REGION ??= 'ap-south-1';
  process.env.AWS_ACCESS_KEY_ID ??= 'test';
  process.env.AWS_SECRET_ACCESS_KEY ??= 'test';
  process.env.TABLE_NAME ??= FOG_TABLE_SCHEMA.defaultTableName;
  process.env.TOPIC_ARN ??= `arn:aws:sns:${process.env.AWS_REGION}:000000000000:${FOG_TABLE_SCHEMA.defaultTopicName}`;
  process.env.FOG_RUNTIME ??= 'local';
}

function parseArgNumber(flag: string, fallback?: number): number | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return fallback;
  const val = Number(process.argv[idx + 1]);
  return Number.isFinite(val) && val > 0 ? val : fallback;
}

function buildEventBridgeEvent(tickNumber: number) {
  return {
    version: '0',
    id: `local-tick-${tickNumber}-${Date.now()}`,
    'detail-type': 'Scheduled Event',
    source: 'aws.events',
    account: '000000000000',
    time: new Date().toISOString(),
    region: process.env.AWS_REGION ?? 'ap-south-1',
    resources: [
      `arn:aws:events:${process.env.AWS_REGION ?? 'ap-south-1'}:000000000000:rule/${FOG_TABLE_SCHEMA.defaultRuleName}`,
    ],
    detail: {},
  };
}

async function main() {
  applyLocalDefaults();
  const intervalSec = parseArgNumber('--interval', 60) ?? 60;
  const maxTicks = parseArgNumber('--ticks');

  console.log('========================================================================');
  console.log('Scheduler is simulated locally by this loop (EventBridge rule exists in LocalStack but does not invoke SAM-local Lambdas)');
  console.log(`Endpoint: ${process.env.AWS_ENDPOINT_URL} | Table: ${process.env.TABLE_NAME} | Interval: ${intervalSec}s`);
  console.log('========================================================================');

  const { handler } = await import('../services/backend/src/checker');

  let tick = 0;
  const runOne = async () => {
    tick++;
    try {
      const summary = await handler(buildEventBridgeEvent(tick));
      console.log(
        `[tick ${tick} @ ${new Date().toISOString()}] trips=${summary.processed} transitions=${summary.transitions} notifications=${summary.notifications}${summary.failed ? ` failed=${summary.failed}` : ''}`,
      );
    } catch (err) {
      console.error(`[tick ${tick} @ ${new Date().toISOString()}] error:`, err);
    }
  };

  await runOne();
  if (maxTicks && tick >= maxTicks) return;

  const timer = setInterval(async () => {
    await runOne();
    if (maxTicks && tick >= maxTicks) {
      clearInterval(timer);
    }
  }, intervalSec * 1000);
}

main().catch((err) => {
  console.error('checker-loop failed:', err);
  process.exit(1);
});
