/**
 * npm run aws:amplify
 * Finds the Amplify Hosting app (AMPLIFY_APP_ID from the environment or .env, else the app named "fog-mode"),
 * creates it if there is none, sets the single-page-app rewrite rule, makes sure branch "main" exists,
 * and prints the app id and URL. Manual deploys only (no Git connection); `npm run deploy:web` uploads.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aws, loadDotEnv, REGION } from './aws-cli';

loadDotEnv();
const NAME = 'fog-mode';
const BRANCH = process.env.AMPLIFY_BRANCH ?? 'main';

// Rewrite every path that is not a static file to /index.html (client-side routes like /t/:id and /lab).
const rules = [{
  source: '</^[^.]+$|\\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json|webp)$)([^.]+$)/>',
  target: '/index.html',
  status: '200',
}];

const dir = mkdtempSync(join(tmpdir(), 'fog-amplify-'));
try {
  const rulesFile = join(dir, 'rules.json');
  writeFileSync(rulesFile, JSON.stringify(rules));
  const rulesUri = `file://${rulesFile.replace(/\\/g, '/')}`;

  let appId = (process.env.AMPLIFY_APP_ID ?? '').trim();
  if (!appId) {
    const apps = JSON.parse(aws(['amplify', 'list-apps', '--output', 'json'], { quiet: true })) as { apps: { appId: string; name: string }[] };
    appId = apps.apps.find((a) => a.name === NAME)?.appId ?? '';
  }
  if (appId) {
    aws(['amplify', 'update-app', '--app-id', appId, '--custom-rules', rulesUri, '--output', 'json'], { quiet: true });
    console.log(`Using Amplify app ${appId}; rewrite rule set.`);
  } else {
    const created = JSON.parse(aws(['amplify', 'create-app', '--name', NAME, '--platform', 'WEB', '--custom-rules', rulesUri, '--tags', 'project=fog-mode', '--output', 'json'], { quiet: true })) as { app: { appId: string } };
    appId = created.app.appId;
    console.log(`Created Amplify app ${appId}.`);
  }

  try {
    aws(['amplify', 'get-branch', '--app-id', appId, '--branch-name', BRANCH, '--output', 'json'], { quiet: true });
  } catch {
    aws(['amplify', 'create-branch', '--app-id', appId, '--branch-name', BRANCH, '--stage', 'PRODUCTION', '--output', 'json'], { quiet: true });
    console.log(`Created branch ${BRANCH}.`);
  }

  console.log(`\nAMPLIFY_APP_ID=${appId}`);
  console.log(`Site URL (after deploy:web): https://${BRANCH}.${appId}.amplifyapp.com  (region ${REGION})`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
