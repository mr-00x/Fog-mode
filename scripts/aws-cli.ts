/** Small helpers shared by the AWS deploy scripts. They shell out to the AWS CLI v2 (`aws`) and SAM CLI (`sam`). */
import { execFileSync, execSync } from 'node:child_process';

export const REGION = process.env.AWS_REGION ?? 'ap-south-1';
export const STACK = process.env.STACK_NAME ?? 'fog-mode';

/** Run `aws <args>` and return stdout. Throws (with stderr) on a non-zero exit. */
export function aws(args: string[], opts: { quiet?: boolean } = {}): string {
  return execFileSync('aws', [...args, '--region', REGION], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', opts.quiet ? 'pipe' : 'inherit'],
  });
}

/** Run a shell command with output shown (used for `sam`, which is a .cmd wrapper on Windows). */
export function sh(cmd: string, cwd?: string): void {
  execSync(cmd, { stdio: 'inherit', cwd });
}

/** One CloudFormation output of the stack, or exits with a clear message. */
export function stackOutput(key: string): string {
  let value = '';
  try {
    value = aws(['cloudformation', 'describe-stacks', '--stack-name', STACK, '--query', `Stacks[0].Outputs[?OutputKey=='${key}'].OutputValue`, '--output', 'text'], { quiet: true }).trim();
  } catch (err) {
    console.error(`Could not read stack '${STACK}' in ${REGION}. Deploy it first (npm run deploy:api:live).\n${String(err)}`);
    process.exit(1);
  }
  if (!value || value === 'None') {
    console.error(`Stack '${STACK}' has no output '${key}'. Redeploy with the current template (npm run deploy:api:live).`);
    process.exit(1);
  }
  return value;
}

/** Load the repo-root .env into process.env (Node >= 20.12). Returns false when there is no .env. */
export function loadDotEnv(): boolean {
  try {
    process.loadEnvFile('.env');
    return true;
  } catch {
    return false;
  }
}

export const EMAIL_RE = /^[^\s@'"`$;&|<>]+@[^\s@'"`$;&|<>]+\.[A-Za-z]{2,}$/;
