import { execSync } from 'node:child_process';

const HEALTH_URL = 'http://localhost:4566/_localstack/health';
const TIMEOUT_MS = 90_000;

async function waitForHealth() {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(HEALTH_URL);
      if (res.ok) {
        const body = (await res.json()) as { services?: Record<string, string> };
        console.log('LocalStack is healthy:', JSON.stringify(body.services ?? body));
        return;
      }
    } catch {
      // retry until healthy
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  console.error(`Timed out waiting for LocalStack healthcheck at ${HEALTH_URL}`);
  process.exit(1);
}

execSync('docker compose up -d', { stdio: 'inherit' });
console.log(`Waiting for LocalStack healthcheck at ${HEALTH_URL}...`);
waitForHealth().catch((err) => {
  console.error(err);
  process.exit(1);
});
