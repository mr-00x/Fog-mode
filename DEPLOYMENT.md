# Fog Mode — Deployment Guide

This guide walks through deploying the **Fog Mode** backend (AWS SAM) and frontend (AWS Amplify Hosting) to **`ap-south-1` (Mumbai)** without Docker.

---

## 1. Prerequisites

Ensure the following are installed and configured on your machine:

- **Node.js 22** (see `.nvmrc`) and `npm`
- **AWS CLI v2** configured with credentials for your target account (`aws configure`, default region `ap-south-1`)
- **AWS SAM CLI** (`sam --version`) — **Docker is not required** because both Lambda functions use SAM's native `esbuild` build method.

> **Recommended safeguard:** Set a `$5` AWS Budgets billing alarm before deploying. All services used (`Lambda`, `HTTP API`, `DynamoDB PAY_PER_REQUEST`, `EventBridge`, `SNS`, `Amplify`) sit comfortably within free-tier / ultra-low on-demand limits.

---

## 2. Install & pre-flight validation

From the repository root:

```bash
npm install
npm test
npm run typecheck
cd services/backend && sam validate --lint
```

---

## 3. Deploy the backend (AWS SAM)

`services/backend/samconfig.toml` is pre-configured with:
- Stack name: `fog-mode`
- Region: `ap-south-1`
- `resolve_s3 = true`
- `capabilities = "CAPABILITY_IAM"`
- `confirm_changeset = false`

Run from the repo root:

```bash
npm run deploy:api
```

This runs `cd services/backend && sam build && sam deploy`. When it completes, CloudFormation outputs three values:

- `ApiUrl` — e.g. `https://<id>.execute-api.ap-south-1.amazonaws.com`
- `TableName` — the DynamoDB `FogTable` name
- `TopicArn` — the SNS `AlertTopic` ARN

> **Troubleshooting `ROLLBACK_COMPLETE`:** If a first deploy fails and leaves the stack in `ROLLBACK_COMPLETE`, inspect the first failed CloudFormation event in the AWS Console, delete the stack (`sam delete --stack-name fog-mode --region ap-south-1`), fix the cause, and run `npm run deploy:api` again.

---

## 4. Smoke test the deployed API

Run the end-to-end smoke script against your `ApiUrl` output:

```bash
npm run smoke -- https://<id>.execute-api.ap-south-1.amazonaws.com
```

This tests `GET /meta`, `POST /trips`, `POST /trips/:id/evaluate`, `GET /trips/:id`, and `DELETE /trips/:id` and prints round-trip latency per call.

---

## 5. Sync `VITE_API_URL` for the frontend

Fetch `ApiUrl` directly from the CloudFormation stack outputs and write `apps/web/.env.production`:

```bash
npm run sync:api-url
```

(`apps/web/.env.production` is gitignored so environment URLs are never committed.)

---

## 6. Deploy the frontend (AWS Amplify Hosting — manual zip deploy)

Fog Mode builds the static SPA locally and uploads the `dist` zip directly to Amplify Hosting (avoiding cloud-build queue delays or Node version mismatches).

### First-time Amplify app setup (once)

1. Open **AWS Amplify Console** in `ap-south-1`.
2. Choose **Create new app → Deploy without Git**.
3. Name the app (e.g. `fog-mode`) and branch `main`.
4. Under **Hosting → Rewrites and redirects**, add the SPA rewrite rule:
   - Source address: `/<*>`
   - Target address: `/index.html`
   - Type: `200 (Rewrite)`

### Build & upload with `deploy:web`

Once you have your Amplify App ID (`AMPLIFY_APP_ID`):

```bash
# Linux / macOS
AMPLIFY_APP_ID=<your-app-id> npm run deploy:web

# Windows PowerShell
$env:AMPLIFY_APP_ID="<your-app-id>"; npm.cmd run deploy:web
```

`scripts/deploy-web.ts`:
1. Verifies `VITE_API_URL` is present (fails if missing).
2. Builds `apps/web` (`vite build`).
3. Packages `apps/web/dist` into `.tmp-deploy/fog-mode-web.zip`.
4. Uploads and starts the Amplify deployment via `aws amplify create-deployment` / `start-deployment`.

*(If `AMPLIFY_APP_ID` is omitted, `npm run deploy:web` still builds `.tmp-deploy/fog-mode-web.zip` so you can drag-and-drop upload it manually in the Amplify Console.)*

---

## 7. Full verification & SNS demo email setup

1. **Confirm SNS email alerts (if demoing email):**
   Create a test trip with your demo email address, open the AWS SNS confirmation email in your inbox, and click **Confirm subscription**.
2. **Run full verification:**
   ```bash
   npm run verify
   ```
3. **Pre-demo warm-up:**
   Right before recording or demoing, run `npm run smoke -- <ApiUrl>` once to ensure Lambda containers are warm.

---

## 8. Tear down after judging

To remove all backend AWS resources (`FogTable`, Lambdas, HTTP API, EventBridge rules, SNS topic):

```bash
cd services/backend && sam delete --stack-name fog-mode --region ap-south-1
```

Delete the Amplify app from the AWS Amplify Console if no longer needed.
