import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

function loadProdApiUrl(): string | undefined {
  if (process.env.VITE_API_URL) return process.env.VITE_API_URL;
  const envPath = resolve(process.cwd(), 'apps/web/.env.production');
  if (!existsSync(envPath)) return undefined;
  const content = readFileSync(envPath, 'utf8');
  const match = content.match(/^VITE_API_URL=(.+)$/m);
  return match?.[1]?.trim();
}

async function main() {
  const apiUrl = loadProdApiUrl();
  if (!apiUrl) {
    console.error('VITE_API_URL is missing. Run `npm run sync:api-url` or set VITE_API_URL before deploying web.');
    process.exit(1);
  }

  console.log(`Building apps/web with VITE_API_URL=${apiUrl}...`);
  execSync('npm run build --workspace=apps/web', {
    stdio: 'inherit',
    env: { ...process.env, VITE_API_URL: apiUrl },
  });

  const distDir = resolve(process.cwd(), 'apps/web/dist');
  const tmpDir = resolve(process.cwd(), '.tmp-deploy');
  mkdirSync(tmpDir, { recursive: true });
  const zipPath = resolve(tmpDir, 'fog-mode-web.zip');
  if (existsSync(zipPath)) rmSync(zipPath);

  if (process.platform === 'win32') {
    execSync(`powershell -NoProfile -Command "Compress-Archive -Path '${distDir}\\*' -DestinationPath '${zipPath}' -Force"`, {
      stdio: 'inherit',
    });
  } else {
    execSync(`cd "${distDir}" && zip -r "${zipPath}" .`, { stdio: 'inherit' });
  }

  const appId = process.env.AMPLIFY_APP_ID;
  const branch = process.env.AMPLIFY_BRANCH ?? 'main';
  const region = process.env.AWS_REGION ?? 'ap-south-1';

  if (!appId) {
    console.log(`Built zip bundle at ${zipPath}.`);
    console.log('Set AMPLIFY_APP_ID (and optionally AMPLIFY_BRANCH) to upload automatically via AWS Amplify, or upload the zip in the AWS Amplify Console.');
    return;
  }

  const createOut = execSync(
    `aws amplify create-deployment --app-id ${appId} --branch-name ${branch} --region ${region} --output json`,
    { encoding: 'utf8' },
  );
  const { jobId, zipUploadUrl } = JSON.parse(createOut) as { jobId: string; zipUploadUrl: string };

  const zipBytes = readFileSync(zipPath);
  const uploadRes = await fetch(zipUploadUrl, {
    method: 'PUT',
    headers: { 'content-type': 'application/zip' },
    body: zipBytes,
  });
  if (!uploadRes.ok) {
    console.error(`Failed to upload deployment zip: ${uploadRes.status} ${await uploadRes.text()}`);
    process.exit(1);
  }

  execSync(
    `aws amplify start-deployment --app-id ${appId} --branch-name ${branch} --job-id ${jobId} --region ${region}`,
    { stdio: 'inherit' },
  );
  console.log(`Amplify deployment started (jobId=${jobId}).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
