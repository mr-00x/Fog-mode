/**
 * npm run aws:budget -- <email>
 * Creates the AWS Budget "fog-mode-credits": $100/month of usage measured BEFORE credits (IncludeCredit=false,
 * otherwise the credits hide all spend and no alert ever fires). Emails at 25%, 50% and 80% ($25, $50, $80).
 * Does nothing if the budget already exists.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMAIL_RE, loadDotEnv } from './aws-cli';

loadDotEnv();
const email = (process.argv[2] ?? process.env.OPS_EMAIL ?? '').trim();
if (!EMAIL_RE.test(email)) {
  console.error('Usage: npm run aws:budget -- <email>   (or set OPS_EMAIL in .env)');
  process.exit(1);
}
const NAME = 'fog-mode-credits';
// Budgets is a global service; its API lives in us-east-1.
const budgets = (args: string[]) => execFileSync('aws', [...args, '--region', 'us-east-1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const account = execFileSync('aws', ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'], { encoding: 'utf8' }).trim();
try {
  budgets(['budgets', 'describe-budget', '--account-id', account, '--budget-name', NAME]);
  console.log(`Budget ${NAME} already exists in account ${account}; nothing to do.`);
  process.exit(0);
} catch {
  // not found: create it below
}

const dir = mkdtempSync(join(tmpdir(), 'fog-budget-'));
try {
  const budgetFile = join(dir, 'budget.json');
  const notifFile = join(dir, 'notifications.json');
  writeFileSync(budgetFile, JSON.stringify({
    BudgetName: NAME,
    BudgetLimit: { Amount: '100', Unit: 'USD' },
    TimeUnit: 'MONTHLY',
    BudgetType: 'COST',
    CostTypes: { IncludeCredit: false, IncludeRefund: false },
  }));
  writeFileSync(notifFile, JSON.stringify([25, 50, 80].map((t) => ({
    Notification: { NotificationType: 'ACTUAL', ComparisonOperator: 'GREATER_THAN', Threshold: t, ThresholdType: 'PERCENTAGE' },
    Subscribers: [{ SubscriptionType: 'EMAIL', Address: email }],
  }))));
  const uri = (p: string) => `file://${p.replace(/\\/g, '/')}`;
  budgets(['budgets', 'create-budget', '--account-id', account, '--budget', uri(budgetFile), '--notifications-with-subscribers', uri(notifFile)]);
  console.log(`Created budget ${NAME} (account ${account}): alerts to ${email} at $25, $50, $80 of usage before credits.`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
