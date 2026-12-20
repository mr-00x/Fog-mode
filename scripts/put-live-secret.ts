/**
 * npm run live:secret
 * Copies RAILRADAR_API_KEY and RAILCORE_API_KEY from the repo-root .env into AWS Secrets Manager
 * (secret fog-mode/live-api-keys, JSON). Creates the secret the first time, updates it after that.
 * The values go through a temporary file that is deleted at once; they are never printed.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aws, loadDotEnv, REGION } from './aws-cli';

const SECRET = process.env.LIVE_KEYS_SECRET_NAME ?? 'fog-mode/live-api-keys';

if (!loadDotEnv()) {
  console.error('No .env in the repo root. Create it with RAILRADAR_API_KEY and RAILCORE_API_KEY (see LIVE_DATA_ROUTER.md).');
  process.exit(1);
}
const keys = { RAILRADAR_API_KEY: process.env.RAILRADAR_API_KEY ?? '', RAILCORE_API_KEY: process.env.RAILCORE_API_KEY ?? '' };
const missing = Object.entries(keys).filter(([, v]) => !v).map(([k]) => k);
if (missing.length === 2) {
  console.error('Neither RAILRADAR_API_KEY nor RAILCORE_API_KEY is set in .env. Nothing to store.');
  process.exit(1);
}
if (missing.length) console.warn(`Warning: ${missing.join(', ')} not set in .env; that source will be skipped in AWS.`);

const dir = mkdtempSync(join(tmpdir(), 'fog-secret-'));
const file = join(dir, 'secret.json');
try {
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  const uri = `file://${file.replace(/\\/g, '/')}`;
  let exists = true;
  try {
    aws(['secretsmanager', 'describe-secret', '--secret-id', SECRET], { quiet: true });
  } catch {
    exists = false;
  }
  if (exists) {
    aws(['secretsmanager', 'put-secret-value', '--secret-id', SECRET, '--secret-string', uri], { quiet: true });
    console.log(`Updated secret ${SECRET} in ${REGION}.`);
  } else {
    aws(['secretsmanager', 'create-secret', '--name', SECRET, '--description', 'Fog Mode live-data API keys (RailRadar, RailCore)', '--secret-string', uri, '--tags', 'Key=project,Value=fog-mode'], { quiet: true });
    console.log(`Created secret ${SECRET} in ${REGION}.`);
  }
  console.log('Stored keys: RAILRADAR_API_KEY, RAILCORE_API_KEY (values not printed).');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
