<div align="center">

<img src="docs/fog-mode-banner.svg" alt="Fog Mode: will you make your connection?" width="100%">

# Fog Mode

**Know before the fog costs you your connection.**

<p>
<a href="https://main.d1gh11akt625ef.amplifyapp.com/"><img alt="Live demo" src="https://img.shields.io/badge/Live%20demo-open%20the%20app-6c4cf5?style=flat-square"></a>
<a href="https://youtu.be/MzeeUVemKW4"><img alt="Demo video" src="https://img.shields.io/badge/Demo%20video-watch%20on%20YouTube-ff0000?style=flat-square&logo=youtube&logoColor=white"></a>
<img alt="AWS" src="https://img.shields.io/badge/AWS-serverless%20%28SAM%29-ff8a4c?style=flat-square&logo=amazonaws&logoColor=white">
<img alt="Region" src="https://img.shields.io/badge/region-ap--south--1-46c6f2?style=flat-square">
<img alt="Node" src="https://img.shields.io/badge/Node.js-22-2fcfa0?style=flat-square&logo=nodedotjs&logoColor=white">
<img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white">
<img alt="React" src="https://img.shields.io/badge/React-18-61dafb?style=flat-square&logo=react&logoColor=white">
<img alt="Tests" src="https://img.shields.io/badge/tests-Vitest-ffc93c?style=flat-square&logo=vitest&logoColor=white">
<img alt="License" src="https://img.shields.io/badge/license-MIT-ff5fa2?style=flat-square">
</p>

<a href="https://main.d1gh11akt625ef.amplifyapp.com/"><b>Live demo</b></a> &nbsp;·&nbsp; <a href="#secondary-path-run-locally-with-localstack">Run locally</a> &nbsp;·&nbsp; <a href="#deploy-to-aws-ap-south-1--primary-path">Deploy to AWS</a> &nbsp;·&nbsp; <a href="#aws-architecture">Architecture</a> &nbsp;·&nbsp; <a href="#risk-engines-v1-handpicked-vs-v2-fitted">Risk engines</a> &nbsp;·&nbsp; <a href="#api-contract">API</a>

</div>


Fog Mode watches a two-train rail transfer (a **feeder train** arriving at a transfer station and an **onward train** departing from it). During North Indian winter fog, delays creep upward while live train feeds go quiet for 20–40+ minutes. Fog Mode models both delay drift and telemetry staleness, refuses to claim a connection is safe when data is stale or missing, sends **one** calm alert when risk worsens, and lists the next services you can still catch.

| **2** | **5** | **12** | **1** |
|:---:|:---:|:---:|:---:|
| risk engines<br>v1 handpicked, v2 fitted | simulator scenarios<br>deterministic, virtual clock | AWS services<br>one SAM stack | alert per change<br>guarded by a DynamoDB transaction |


> [!NOTE]
> **Status:** Fog Mode is **deployed on AWS (`ap-south-1`)** using the full serverless stack described in [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) (branch `aws-deploy`).

> [!TIP]
> **Live demo:** [https://main.d1gh11akt625ef.amplifyapp.com/](https://main.d1gh11akt625ef.amplifyapp.com/) (also noted in `readme_partial.md` as running in `ap-southeast-2` Sydney). Click **Run the fog demo** to watch a simulated foggy trip go from Safe to At risk, or open the **Scenario Lab** to move the sliders yourself.

> [!WARNING]
> **Honesty note:** The default trip monitor uses a **simulated feed** and a **sample timetable** (clearly badged in the UI). Live train lookups are optional, use unofficial upstream APIs (`RailRadar` / `RailCore`) with a DataMeet S3 timetable fallback, and must never be used for safety-critical decisions.

---

## Table of Contents

- [Documentation map](#documentation-map)
- [Who it is for & the problem](#who-it-is-for--the-problem)
- [Two modes side by side](#two-modes-side-by-side)
- [Deploy to AWS (`ap-south-1`) — Primary Path](#deploy-to-aws-ap-south-1--primary-path)
  - [Prerequisites](#prerequisites)
  - [Step-by-step deployment](#step-by-step-deployment)
  - [Verify every AWS service](#verify-every-aws-service)
  - [Re-deploying later](#re-deploying-later)
  - [Quick update for the `ap-southeast-2` live demo](#quick-update-for-the-ap-southeast-2-live-demo)
- [Secondary path: Run locally with LocalStack](#secondary-path-run-locally-with-localstack)
  - [Optional: Live trains (beta) in LocalStack](#optional-live-trains-beta-in-localstack)
  - [Zero-Docker Node-only dev demo](#zero-docker-node-only-dev-demo)
- [AWS Architecture](#aws-architecture)
- [Risk engines: v1 (handpicked) vs v2 (fitted)](#risk-engines-v1-handpicked-vs-v2-fitted)
- [Simulator scenarios](#simulator-scenarios)
- [API contract](#api-contract)
- [DynamoDB single-table schema](#dynamodb-single-table-schema)
- [Repository structure](#repository-structure)
- [Environment variables](#environment-variables)
- [NPM scripts reference](#npm-scripts-reference)
- [Testing & verification](#testing--verification)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Tools used](#tools-used)
- [Further reading](#further-reading)
- [Licence](#licence)

---

## Documentation map

| Topic | Read | Code |
|---|---|---|
| **Risk engine v1** (hand-picked parameters, used by the simulated demo and the Scenario Lab) | [Risk engines: v1 (handpicked) vs v2 (fitted)](#risk-engines-v1-handpicked-vs-v2-fitted) below | [`packages/core/src/engine.ts`](./packages/core/src/engine.ts), tests in [`packages/core/src/engine.test.ts`](./packages/core/src/engine.test.ts) |
| **Risk engine v2** (parameters fitted on real delay data, used by Live trains) | Full reference: [`docs/ENGINE_V2.md`](./docs/ENGINE_V2.md) (`MODEL_V2_BRIEF.md` not present in this repo) | [`packages/core/src/engineV2.ts`](./packages/core/src/engineV2.ts), [`packages/core/src/paramsV2.json`](./packages/core/src/paramsV2.json), tests in [`packages/core/src/engineV2.test.ts`](./packages/core/src/engineV2.test.ts) |
| **Live trains (beta)**: RailCore running status for real trips | [Optional: Live trains (beta) in LocalStack](#optional-live-trains-beta-in-localstack) below | [`services/backend/src/provider/railcore.ts`](./services/backend/src/provider/railcore.ts), [`services/backend/src/provider/live.ts`](./services/backend/src/provider/live.ts), [`services/backend/src/provider/railcoreBoard.ts`](./services/backend/src/provider/railcoreBoard.ts) |
| **Live data router**: `GET /live/{train}`, RailRadar → RailCore → timetable | [API contract](#api-contract) below (`LIVE_DATA_ROUTER.md` not present in this repo) | [`services/backend/src/provider/liveRouter.ts`](./services/backend/src/provider/liveRouter.ts), AWS wiring in [`services/backend/src/provider/awsLive.ts`](./services/backend/src/provider/awsLive.ts), fallback in [`services/backend/src/provider/datameet.ts`](./services/backend/src/provider/datameet.ts) |
| **Deploying to AWS** | [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) | [`services/backend/template.yaml`](./services/backend/template.yaml), [`scripts/`](./scripts/) |
| **Running the demo locally** | [Secondary path: Run locally with LocalStack](#secondary-path-run-locally-with-localstack) below, [`docs/HowToRunTheDemo.md`](./docs/HowToRunTheDemo.md) | [`scripts/dev-api.ts`](./scripts/dev-api.ts), [`scripts/local-api-node.ts`](./scripts/local-api-node.ts) |
| **UI design system** (glass panels, video background, tokens) | (`DESIGN.md` not present in this repo) | [`apps/web/src/index.css`](./apps/web/src/index.css), [`apps/web/src/components/`](./apps/web/src/components/) |
| **API, checker and storage** | [API contract](#api-contract) & [DynamoDB single-table schema](#dynamodb-single-table-schema) | [`services/backend/src/api.ts`](./services/backend/src/api.ts), [`services/backend/src/checker.ts`](./services/backend/src/checker.ts), [`services/backend/src/db.ts`](./services/backend/src/db.ts) |
| **Other docs referenced in `readme_partial.md`** | `PROJECT_EXPLAINED.md`, `MODEL_PLAN.md`, `research/README.md`, `DEPLOY_AWS_PROMPT.md`, `AGENTS.md`, `PREMORTEM.md` *(not present in this repo)* | — |

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Who it is for & the problem

Travellers changing trains along fog-prone Indian rail corridors (e.g., `NDLS → CNB → LKO`) face two compounding problems:

1. **Creeping delays:** A 10-minute delay 60–120 minutes before a transfer tends to grow in dense fog.
2. **Patchy telemetry:** Feeds often go silent for long stretches. Treating "no new update" as "still on time" gives false confidence (`SAFE`) right before a missed connection.

Fog Mode is designed for **rail travellers and ops demos** who need honest uncertainty rather than silent optimism. It keeps time as **UTC epoch milliseconds** everywhere on the backend and converts to **IST (`Asia/Kolkata`)** only at the UI and alert-formatting edge.

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Two modes side by side

Mode is selected **per trip** on the home screen (`/`). The default is always **Simulated demo**.

| Feature | Simulated demo (default) | Live trains (beta) (optional) |
|---|---|---|
| **Data source** | Deterministic `SimProvider` (5 scenarios) | RailCore API / AWS live router (`RailRadar → RailCore → S3 timetable`) |
| **Risk engine** | **v1** (`engine.ts`, frozen heuristic) | **v2** (`engineV2.ts`, fitted on 2021–2025 winters) |
| **Fog slider** | Enabled (`0.5×`–`2.0×`) | Disabled (v2 does not use `fog`) |
| **Clock** | Virtual clock (`60×` demo or `1×` real-time) | Real wall-clock time (`simSpeed = 1`) |
| **Alternatives** | Ranked by `rankAlternatives()` from sample timetable | Live station board (`window_hours=8`, no catch probability) |
| **Fallback on error** | N/A | Trip checker never falls back to simulated data |
| **Kill switch** | — | `RISK_ENGINE_LIVE=v1` switches live trips back to v1 |

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Deploy to AWS (`ap-south-1`) — Primary Path

This is the exact production deployment workflow followed in [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) on branch **`aws-deploy`**. It deploys **CloudFormation/SAM, Lambda + X-Ray, API Gateway, DynamoDB, EventBridge, SNS, Secrets Manager, S3, CloudWatch (metrics, dashboard, 3 alarms), Amplify Hosting, and AWS Budgets** in **`ap-south-1`**.

> [!NOTE]
> **Windows shell note:** Use **Git Bash** for the bash commands below (or run `npm run deploy:web` from PowerShell if `Compress-Archive` is not on `PATH` in Git Bash).

> [!CAUTION]
> **Safety rules:** Never commit or print API keys, never run `sam delete` / `delete-stack` / `git push --force` without approval, and always deploy via `npm run deploy:api:live` (plain `sam deploy` drops `OpsEmail`).

### Prerequisites

- **Git 2.x**, **Node.js 22** (`.nvmrc`; `>=20.12` works), **npm 10+**
- **AWS CLI v2** configured for **`ap-south-1`** (`aws configure` or `aws configure sso`) with permissions for CloudFormation, IAM, Lambda, API Gateway, DynamoDB, SNS, EventBridge, S3, Secrets Manager, CloudWatch, X-Ray, Amplify, and Budgets
- **AWS SAM CLI 1.x** (**Docker is NOT required** for cloud deployment; Lambda functions ship prebuilt `esbuild` bundles from `dist/`)
- **Root `.env` file** (gitignored) containing `RAILRADAR_API_KEY`, `RAILCORE_API_KEY`, and `OPS_EMAIL` (team email for SNS alarms and budget alerts)

### Step-by-step deployment

```bash
# 1. Verify tools
git --version; node -v; npm -v; aws --version; sam --version

# 2. Confirm AWS identity and region (must be ap-south-1)
aws sts get-caller-identity --query "[Account,Arn]" --output text
aws configure get region   # if not ap-south-1: aws configure set region ap-south-1

# 3. Clone & switch to the deployment branch
git clone https://github.com/mr-00x/Fog-mode.git
cd Fog-mode
git fetch origin
git switch aws-deploy
git pull --ff-only origin aws-deploy

# 4. Verify .env keys exist (by NAME only — never print values) and add OPS_EMAIL
grep -c -E "^(RAILRADAR_API_KEY|RAILCORE_API_KEY)=.+" .env   # expect: 2
git check-ignore .env                                        # expect: .env
grep -q "^OPS_EMAIL=" .env || printf "\nOPS_EMAIL=%s\n" "you@example.com" >> .env

# 5. Install dependencies (fall back to `npm install` if `npm ci` hits workspace bug)
npm ci

# 6. Run local quality checks before deploying
npm run test
npm run typecheck
npm run build --workspace=@fog/backend
npm run verify:sam

# 7. Store API keys in AWS Secrets Manager (secret: fog-mode/live-api-keys)
npm run live:secret

# 8. Build the DataMeet rail timetable index (downloads ~82 MB once per machine, CC0)
ls research/data/datameet/timetable_index.json 2>/dev/null || npm run timetable:index

# 9. Deploy the SAM backend stack (ALWAYS use deploy:api:live, not plain sam deploy)
#    Outputs: ApiUrl, TableName, TopicArn, TimetableBucketName, OpsTopicArn, DashboardUrl
npm run deploy:api:live

# 10. Upload the gzipped timetable (~2 MB) to S3
npm run timetable:upload

# 11. Sync ApiUrl into apps/web/.env.production
npm run sync:api-url
export API_URL=$(sed -n 's/^VITE_API_URL=//p' apps/web/.env.production)

# 12. Smoke-test the deployed API (note: keep smoke:live runs <= 3 to preserve free quotas)
npm run smoke -- "$API_URL"
npm run smoke:live -- "$API_URL"

# 13. Create/reuse Amplify app and deploy the React SPA
#     (export AMPLIFY_APP_ID=<id> first if the app already exists)
npm run aws:amplify
export AMPLIFY_APP_ID=<printed-app-id>
npm run deploy:web

# Wait until status prints SUCCEED:
aws amplify list-jobs --app-id "$AMPLIFY_APP_ID" --branch-name main --max-items 1 \
  --region ap-south-1 --query "jobSummaries[0].status" --output text

# Verify SPA rewrite rule works (both must print 200):
curl -s -o /dev/null -w "%{http_code}\n" "https://main.$AMPLIFY_APP_ID.amplifyapp.com/"
curl -s -o /dev/null -w "%{http_code}\n" "https://main.$AMPLIFY_APP_ID.amplifyapp.com/lab"

# 14. Create AWS Budgets alert ($25 / $50 / $80 of usage before credits)
npm run aws:budget -- "you@example.com"
```

> [!IMPORTANT]
> **Don't forget:** AWS sends a **"Subscription Confirmation"** email to `OPS_EMAIL` for the `Fog Mode Ops` SNS topic. Click **Confirm subscription** to receive CloudWatch alarm emails. Budget alerts require no confirmation.

### Verify every AWS service

After deploying and running `smoke:live`, confirm all AWS services are active (metrics/traces can take up to 5 minutes to appear):

```bash
R="--region ap-south-1"
TABLE=$(aws cloudformation describe-stacks --stack-name fog-mode $R --query "Stacks[0].Outputs[?OutputKey=='TableName'].OutputValue" --output text)
BUCKET=$(aws cloudformation describe-stacks --stack-name fog-mode $R --query "Stacks[0].Outputs[?OutputKey=='TimetableBucketName'].OutputValue" --output text)

aws lambda list-functions $R --query "Functions[?starts_with(FunctionName,'fog-mode')].[FunctionName,TracingConfig.Mode]" --output table
aws secretsmanager describe-secret --secret-id fog-mode/live-api-keys $R --query Name --output text
aws s3 ls "s3://$BUCKET/" $R
aws dynamodb scan --table-name "$TABLE" $R --filter-expression "begins_with(pk, :p)" --expression-attribute-values '{":p":{"S":"LIVE"}}' --projection-expression "pk,sk" --output table
aws cloudwatch list-metrics --namespace FogMode/Live $R --query "Metrics[].[MetricName,Dimensions[0].Value]" --output table
aws cloudwatch describe-alarms --alarm-name-prefix fog-mode $R --query "MetricAlarms[].[AlarmName,StateValue]" --output table
aws sns list-subscriptions $R --query "Subscriptions[?contains(TopicArn,'fog-mode')].[Protocol,SubscriptionArn]" --output table
aws events list-rules $R --query "Rules[?contains(Name,'fog-mode')].[Name,ScheduleExpression,State]" --output table
aws xray get-trace-summaries $R --start-time $(date -u -d '-30 min' +%s) --end-time $(date -u +%s) --query "length(TraceSummaries)"
```

Expected: both Lambdas show `Active` X-Ray tracing, `timetable_index.json.gz` is in S3, DynamoDB contains `LIVE#...` and `LIVECAP#...` items, `FogMode/Live` metrics and 3 alarms exist, 2 EventBridge rules are `ENABLED`, and trace count is `> 0`.

### Re-deploying later

After pulling new commits on `aws-deploy`:
- Re-run tests + `npm run deploy:api:live` + smoke tests.
- Run `npm run deploy:web` if the frontend changed.
- Re-run `npm run live:secret` **only** when API keys change.

### Quick update for the `ap-southeast-2` live demo

If updating the existing demo deployment at [https://main.d1gh11akt625ef.amplifyapp.com/](https://main.d1gh11akt625ef.amplifyapp.com/) (region **`ap-southeast-2`**, Sydney; repo default is `ap-south-1`):

```bash
export AWS_REGION=ap-southeast-2   # the live deployment's region; the repo default is ap-south-1
npm run deploy:api:live            # builds @fog/backend and deploys the fog-mode stack
npm run sync:api-url               # writes VITE_API_URL from the stack outputs
npm run smoke -- <API_URL>
AMPLIFY_APP_ID=d1gh11akt625ef npm run deploy:web   # builds apps/web and uploads it to Amplify
```

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Secondary path: Run locally with LocalStack

To run Fog Mode locally without an AWS account, **LocalStack** emulates `DynamoDB`, `SNS`, `EventBridge`, `STS`, and `IAM` on `http://localhost:4566`.

**Prerequisites:** Node.js 22, Docker Desktop, AWS CLI v2 (optional for inspection), and AWS SAM CLI (if using `local:api:sam`).

```bash
# 1. Install dependencies & configure .env (add LOCALSTACK_AUTH_TOKEN= if required by your image)
npm install
cp .env.example .env

# 2. Start LocalStack and wait until healthy
npm run local:up

# 3. Create FogTable (GSI1 + TTL), AlertTopic, and EventBridge rule (idempotent)
npm run local:init
```

Open **three separate terminals**:

```bash
# Terminal 1: Local API on port 3000 backed by LocalStack
npm run local:api

# Terminal 2: 1-minute checker loop invoking services/backend/src/checker.ts
npm run local:checker

# Terminal 3: Vite web app pointed at http://localhost:3000
npm run local:web
```

Open **http://localhost:5173/**. The header shows **Local AWS emulation · SAM CLI + LocalStack**.

**Useful LocalStack commands:**

```bash
npm run local:api:sam    # Run API via AWS SAM CLI in Docker (--docker-network fog-net)
npm run local:smoke      # Smoke-test http://localhost:3000
npm run local:inspect    # Print AWS CLI commands to inspect LocalStack resources
npm run local:down       # Stop LocalStack without deleting your data volume

# Direct AWS CLI inspection against LocalStack:
aws --endpoint-url http://localhost:4566 dynamodb scan --table-name FogTable
aws --endpoint-url http://localhost:4566 sns list-topics
aws --endpoint-url http://localhost:4566 events list-rules
```

> [!NOTE]
> In local mode, EventBridge in LocalStack stores the `fog-checker-every-minute` rule for visibility, while `scripts/checker-loop.ts` invokes the real `checker.ts` handler locally because LocalStack does not invoke SAM-local Lambda containers.

### Optional: Live trains (beta) in LocalStack

Set `RAILCORE_API_KEY=your_key_here` in `.env` and restart `npm run local:api`. If `RAILCORE_API_KEY` is missing, the Live option in the UI is disabled (`"Live feed needs a RailCore key on the server"`) and Simulated demo continues to work. Test a single train directly from the CLI with:

```bash
npm run live:fetch -- 12301 2026-12-19 CNB
```

- Uses slim `LiveLegRecord` (~1 KB) parsed **only** from `timing_basis === 'reported'` upstream stations.
- Adaptive cache per `(train, runStartDate)`: `> 6 h` → **60 min**, `1–6 h` → **15 min**, `< 1 h` → **5 min**. Station board cache: **10 min**.
- Manual refresh bypasses cache at most once every **2 min** per live trip.
- Enforces an **80 calls/day** cap persisted in `.data/railcore-quota.json` (gitignored; RailCore free plan allows 100 calls/day), **4 s** timeout, max **1 retry**, and a circuit breaker (3 failures → 5 min open).

### Zero-Docker Node-only dev demo

For a quick demo without Docker or LocalStack, run the Node-only dev API and Vite UI (see [`docs/HowToRunTheDemo.md`](./docs/HowToRunTheDemo.md)):

```bash
npm run dev:api   # scripts/dev-api.ts
npm run dev:web   # apps/web Vite dev server
```

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## AWS Architecture

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#ece5ff','primaryBorderColor':'#6c4cf5','primaryTextColor':'#1d1a45','lineColor':'#6c4cf5','secondaryColor':'#ffe6d6','tertiaryColor':'#d8f6ec','fontFamily':'Inter, Helvetica, Arial, sans-serif'}}}%%
flowchart LR
  Browser["React SPA (Vite)\nAmplify Hosting"] -->|HTTPS JSON| ApiGw["API Gateway\nHTTP API v2"]
  ApiGw --> ApiFn["Lambda: api\nNode 22 arm64 · X-Ray"]
  EbWarm["EventBridge\nrate(5 minutes)"] -.->|warm-up ping| ApiFn
  EbTick["EventBridge\nrate(1 minute)"] --> CheckerFn["Lambda: checker\nReservedConcurrency: 1 · X-Ray"]
  ApiFn --> Ddb[("DynamoDB: FogTable\nTrips · Events · Live Cache · Caps")]
  CheckerFn --> Ddb
  ApiFn --> Secrets["Secrets Manager\nfog-mode/live-api-keys"]
  ApiFn --> S3[("S3: TimetableBucket\ntimetable_index.json.gz")]
  ApiFn -.->|Live router| Upstreams["RailRadar → RailCore"]
  ApiFn -->|Subscribe FilterPolicy| AlertSns["SNS: AlertTopic\nTrip email alerts"]
  CheckerFn -->|Publish email attr| AlertSns
  ApiFn --> Cw["CloudWatch\nLogs · FogMode/Live · Dashboard · 3 Alarms"]
  Cw --> OpsSns["SNS: OpsTopic\nTeam ops alerts"]
```

| AWS Service | Role in Fog Mode | Created by | Local AWS Mode |
|---|---|---|---|
| **CloudFormation (SAM)** | Single stack `fog-mode` in `ap-south-1` | `npm run deploy:api:live` | — |
| **Lambda (`api` & `checker`)** | `api`: HTTP API (incl. `GET /live/{train}`). `checker`: 1-min evaluator (`ReservedConcurrentExecutions: 1`) | Stack | `npm run local:api` (Node) or SAM CLI in Docker (`--docker-network fog-net`) |
| **API Gateway (HTTP API v2)** | Public HTTPS endpoint, CORS, throttling (burst `50`, rate `25`) | Stack | Emulated by `npm run local:api` / `npm run local:api:sam` |
| **DynamoDB (`FogTable`)** | Trips, events (`GSI1 ACTIVE`, TTL 7d), plus shared live cache, cooldowns, and daily caps | Stack | Emulated by **LocalStack** (`http://localhost:4566`) |
| **EventBridge** | 2 rules: checker `rate(1 minute)`, API warm-up `rate(5 minutes)` | Stack | Rule created in LocalStack; ticks invoked locally by [`scripts/checker-loop.ts`](./scripts/checker-loop.ts) |
| **SNS** | `AlertTopic` (trip alerts by email) + `OpsTopic` (CloudWatch alarm emails) | Stack | Emulated by **LocalStack** |
| **Secrets Manager** | `fog-mode/live-api-keys` (`RAILRADAR_API_KEY`, `RAILCORE_API_KEY`) | `npm run live:secret` | Keys read from gitignored `.env` |
| **S3** | `timetable_index.json.gz` (DataMeet CC0 fallback timetable) | Stack + `npm run timetable:upload` | Local file under `research/data/` |
| **CloudWatch** | Logs, metrics namespace `FogMode/Live`, dashboard `fog-mode-live`, 3 alarms | Stack | Console logs |
| **X-Ray** | Active tracing on both Lambda functions | Stack | Not used |
| **Amplify Hosting** | Static React SPA with `/<*>` → `/index.html` (`200`) rewrite | `npm run aws:amplify` + `npm run deploy:web` | Vite dev server (`npm run local:web`) |
| **AWS Budgets** | `fog-mode-credits`: emails at `$25`, `$50`, `$80` usage before credits | `npm run aws:budget` | Not used |

> [!TIP]
> Expected hackathon cost: well under **$10** of $100 AWS credits (Secrets Manager ~$0.40/mo, alarms ~$0.10/mo each; remaining services pennies or free tier).

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Risk engines: v1 (handpicked) vs v2 (fitted)

Both engines are pure, deterministic TypeScript modules in `@fog/core` with **no I/O, no `Date.now()`, and no randomness**. Both return the same `Assessment` shape and feed the same `advance()` hysteresis state machine. The **header and footer of the app** always show which engine produced the numbers on screen.

| Aspect | Engine v1 (`packages/core/src/engine.ts`) | Engine v2 (`packages/core/src/engineV2.ts`) |
|---|---|---|
| **Status** | **Frozen** source of truth for Simulator & Scenario Lab | Used by **Live trains (beta)** (kill switch: `RISK_ENGINE_LIVE=v1`) |
| **Parameters** | Heuristic `DEFAULT_PARAMS` | Fitted `paramsV2.json` (`v2-cnb-winter-2021-2025`, 403 chains; per-train where enough history exists, else global, reported via `paramSourceA/B`) |
| **Mean delay** | `observed + driftPerMin * fog * minsLeft` | `a + b*x + c*Δ` (plus partial-pooled chain offset when `Δ >= 120` min) |
| **Uncertainty (σ)** | `fog * sqrt(σ₀² + stalenessCoef² * stale + horizonCoef² * minsLeft)` | `e^ℓ * Δ^p * (1 + max(0, x))^q` with partial-pooling variance term |
| **No live report** | `delay = 0`, `staleMin = 120`, `quality = 'none'` | Historical prior (`mean = 97.34 min`, `sd = 165.15 min`), `quality = 'none'` |
| **Connection `P`** | `Φ(slack / sqrt(σA² + σB²))` | `Φ(slack / sqrt(σA² + σB² - 2ρσAσB))` (`ρ = 0` currently) |
| **Departures** | Train 2 delay floored at `0` (never departs early) | Train 2 delay floored at `0` |

**Slack & hysteresis (`advance()`) with blind-data guard:**
- Slack $S = T_2 - T_1 - \text{transferMin}$ is Normal with $\sigma = \sqrt{\sigma_A^2 + \sigma_B^2}$, giving $P(\text{connection holds}) = \Phi(\mu / \sigma)$.
- Thresholds: `SAFE` `P >= 0.85`, `WATCH` `P >= 0.60`, `AT_RISK` `P >= 0.25`, else `LIKELY_MISSED`.
- If either leg is `blind` (`> 30 min` old) or `none`, `SAFE` is downgraded to `WATCH` unless `P >= 0.98`.
- Worsening applies immediately and emits **one** alert; improving requires exceeding the target floor by `+0.05` (`upgradeMargin`) for `2` consecutive checks (`upgradeStreak`).

**Backtest headline ([`docs/ENGINE_V2.md`](./docs/ENGINE_V2.md)):** Fitted on winters 2021–22 to 2024–25 (`70,382` pairs, `134` trains at `CNB`) and scored on unseen winter 2025–26 (`37,523` pairs):

| Metric | v1 (`fog = 1`) | v2 (`C2`) | Better |
|---|---:|---:|---|
| 80% interval coverage (actual inside range) | `0.272` | `0.778` | Closer to `0.80` |
| CRPS (minutes) | `32.248` | `24.838` | Lower |
| Brier score ("connection made?") | `0.1522` | `0.1149` | Lower |
| Missed despite `SAFE` (`P >= 0.85`) | `0.122` | `0.040` | Lower |

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Simulator scenarios

Defined in [`packages/core/src/scenarios.ts`](./packages/core/src/scenarios.ts) using virtual time (`virtualNow(trip, realNow) = simStart + (realNow - createdAt) * simSpeed`, default `60×` so **1 real second = 1 simulated minute**):

| Scenario ID | Default fog | Story | What it demonstrates |
|---|---:|---|---|
| `dense-fog` *(default)* | `1.4×` | Feeder delay creeps `4 → 8 → 15 → 12 → 16`, goes silent ~26 min, then `25 → 28` | Widening uncertainty halo, hysteresis (no flapping on false recovery), `SAFE → WATCH → AT_RISK` |
| `quiet-night` | `1.0×` | Small delays, frequent fresh updates | Stays `SAFE` with zero alerts |
| `tight-squeak` | `1.1×` | Feeder runs ~20 min late, arrives just in time | `WATCH → DONE` |
| `feeder-cancelled` | `1.2×` | Creeping delay followed by cancellation notice | `BROKEN` + onward alternatives |
| `silent-feed` | `1.2×` | Zero reports for Train 1 | `none` quality; never reports `SAFE` without huge slack |

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## API contract

All responses are JSON. Errors use `{ "error": { "code": string, "message": string } }`. CORS is enabled (`*`). Request bodies over **8 KB** return `413 PAYLOAD_TOO_LARGE`.

| Method & Path | Body / Query | Response |
|---|---|---|
| `GET /meta` | — | `200 { runtime, scenarios[], stations[], trains[], defaults, notice, liveModeLabel, liveEnabled }` |
| `POST /trips` | `{ legA: { train, station, schedArrival, runStartDate? }, legB: { train, station, schedDeparture, runStartDate? }, transferMin, fog?, scenarioId?, simSpeed?, email?, dataSource?, mode? }` | `201 { tripId }` (also runs initial evaluation; live trips validate route & dates) |
| `GET /trips/{id}` | — | `200 { trip, assessment, alternatives, events[], simNow, mode, dataSource, engine, model, paramsVersion?, paramSourceA?, paramSourceB?, nextRefreshAt?, liveAlternatives?, liveAlternativesNote?, sources, debug? }` |
| `POST /trips/{id}/evaluate` | — | Same as `GET /trips/{id}` after a fresh evaluation (live cache bypass throttled to once per 2 min per trip) |
| `DELETE /trips/{id}` | — | `204` (sets trip `CLOSED` and removes `gsi1pk`/`gsi1sk`) |
| `GET /live/{train}` *(deployed on `aws-deploy`)* | `?station=CNB&side=arrival\|departure[&date=YYYY-MM-DD]` | `200 { ok, query, source, live, data, quota?, attempts, error? }` (`400` / `404` / `502`) |

**Live router behavior (`GET /live/{train}` on AWS):** tries **RailRadar → RailCore → S3 DataMeet timetable**. Results are cached in DynamoDB for **10 minutes**; cooldowns skip a failing source for **10 min** (on 401/403/429) or **1 min** (on timeout/5xx). Daily caps in DynamoDB: **15 RailRadar** and **60 RailCore** calls.

**Validation (`zod` in `services/backend/src/api.ts`):**
- Train ID: 3–6 digits (`/^\d{3,6}$/`)
- `transferMin`: `3` to `60`
- `fog`: `0.5` to `2.0`
- `schedArrival` / `schedDeparture`: ISO datetime with explicit offset (e.g., `+05:30` or `Z`)
- `runStartDate` (optional, live): `YYYY-MM-DD`
- `legB.schedDeparture >= legA.schedArrival - 120 min`

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## DynamoDB single-table schema

Defined in `packages/core/src/schema.ts` and `services/backend/src/db.ts`. Table: `FogTable`, billing: `PAY_PER_REQUEST`, TTL attribute: `ttl` (`createdAt + 7 days`).

| Item | `pk` | `sk` | Key Attributes |
|---|---|---|---|
| **Trip** | `TRIP#<tripId>` | `META` | `status`, `legA`, `legB`, `transferMin`, `fog`, `scenarioId`, `simStart`, `simSpeed`, `state`, `improveStreak`, `lastAssessment`, `lastAlternatives`, `version`, `email?`, `mode`, `dataSource`, `engine`, `lastLiveRecordA/B?`, `lastSourceA/B?`, `lastDebugA/B?`, `liveAlternatives?`, `gsi1pk` (`ACTIVE` when open), `gsi1sk`, `ttl` |
| **Event** | `TRIP#<tripId>` | `EVT#<epochMs13>#<seq4>` | `id`, `at`, `from`, `to`, `prob`, `reasons[]`, `notified`, `ttl` |
| **Live cache** *(AWS)* | `LIVE#<source>:<train>` | `CACHE` | Shared 10-minute cached live lookup result |
| **Live quota** *(AWS)* | `LIVECAP#<source>#<date>` | `COUNT` | Shared daily call counter (`15` RailRadar / `60` RailCore) |

- **GSI1:** `gsi1pk` (HASH) / `gsi1sk` (RANGE), projection `ALL`. The checker queries `gsi1pk = ACTIVE` (limit `200`), never `Scan`.
- **Optimistic locking:** State updates and `EVT#` inserts run inside `TransactWriteCommand` conditioned on `version = :expectedVer`.

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Repository structure

<details>
<summary><b>Show the full repository tree</b></summary>

```text
.
├─ packages/core/                 # @fog/core — pure TS, zero I/O (shared by Lambda & browser)
│  └─ src/
│     ├─ engine.ts                # FROZEN risk engine v1 (assess, advance, rankAlternatives, istToEpoch)
│     ├─ engine.test.ts           # FROZEN v1 test suite
│     ├─ engineV2.ts              # Fitted risk engine v2 (assessV2, projectV2, chainKey)
│     ├─ paramsV2.json            # Fitted parameters (v2-cnb-winter-2021-2025, 403 chains)
│     ├─ scenarios.ts             # 5 deterministic simulator scenarios
│     ├─ timetable.ts             # Sample fog-belt corridor timetable (CNB, NDLS, LKO, PRYJ, GZB)
│     ├─ virtualClock.ts          # virtualNow() helper
│     ├─ schema.ts                # FogTable key/GSI/TTL constants
│     └─ types.ts                 # Shared API, trip, observation, LiveLegRecord types
├─ services/backend/              # @fog/backend — Node 22, esbuild, AWS SDK v3
│  ├─ template.yaml               # AWS SAM template
│  ├─ samconfig.toml              # SAM deploy config (stack: fog-mode, region: ap-south-1)
│  ├─ env.local.json              # LocalStack overrides for SAM local start-api
│  └─ src/
│     ├─ api.ts                   # HTTP API v2 router + zod validation + CORS
│     ├─ checker.ts               # Shared evaluateTrip() + EventBridge runCheckerTick()
│     ├─ db.ts                    # DynamoTripStore + MemoryTripStore
│     ├─ alerts.ts                # SnsAlertNotifier + message formatter
│     └─ provider/                # sim.ts, live.ts, liveRouter.ts, awsLive.ts, datameet.ts, railcore.ts, railcoreBoard.ts, railcoreLive.ts, railradar.ts, types.ts
├─ apps/web/                      # @fog/web — Vite + React 18 + TypeScript + Tailwind CSS
│  ├─ vite.config.ts              # Requires VITE_API_URL on build; dev proxy /api -> :3000
│  └─ src/
│     ├─ pages/                   # HomePage (/), TripPage (/t/:id), LabPage (/lab), HowPage (/how, /about)
│     ├─ components/              # StatusHero, FogTimeline (SVG), FreshnessChips, AlternativesCard, LiveAlternativesCard, EventLog, HowItWorksPanel
│     └─ lib/                     # api.ts, format.ts (IST formatting), mode.tsx
├─ scripts/                       # dev-api, local-up, local-init, local-api-node, checker-loop, live-fetch, smoke, smoke-live, sync-api-url, deploy-web, deploy-api-live, amplify-setup, create-budget, put-live-secret, build-timetable-index, upload-timetable
├─ docs/                          # DEPLOYMENT.md, ENGINE_V2.md, HowToRunTheDemo.md
├─ docker-compose.yml             # LocalStack container on network `fog-net` (:4566)
├─ readme_partial.md              # Partial README kept for reference
└─ record-demo.mjs                # Demo recording script
```

</details>

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Environment variables

<details>
<summary><b>Show all environment variables</b></summary>

Root `.env` is gitignored and never printed or committed. In AWS production, `RAILRADAR_API_KEY` and `RAILCORE_API_KEY` live in **Secrets Manager** (`fog-mode/live-api-keys`).

| Variable | Default | Purpose |
|---|---|---|
| `RAILRADAR_API_KEY` | — | RailRadar API key (stored in Secrets Manager on AWS) |
| `RAILCORE_API_KEY` | — | RailCore API key (enables Live mode; stored in Secrets Manager on AWS) |
| `OPS_EMAIL` | — | Recipient email for `Fog Mode Ops` SNS alarms and AWS Budgets |
| `LOCALSTACK_AUTH_TOKEN` | — | Auth token for LocalStack (`docker-compose.yml`) |
| `FOG_RUNTIME` | `aws` (`local` in local scripts) | Switches AWS SDK endpoint config & UI runtime badge |
| `FOG_PROVIDER` | `sim` | Global default provider (`sim` or `live`) |
| `RISK_ENGINE_LIVE` | `v2` | Kill switch (`v1` forces live trips to use engine v1) |
| `RAILCORE_BASE_URL` | `https://ir.railcore.tech/v1` | Override RailCore API base URL |
| `RAILCORE_QUOTA_FILE` | `.data/railcore-quota.json` | Local disk path for daily 80-call quota counter |
| `TABLE_NAME` | `FogTable` | DynamoDB table name |
| `TOPIC_ARN` | — | SNS topic ARN for trip email alerts |
| `LOCAL_AWS_ENDPOINT` / `AWS_ENDPOINT_URL` | `http://localstack:4566` / `http://localhost:4566` | LocalStack endpoint override |
| `AWS_REGION` | `ap-south-1` | Target AWS region |
| `PORT` | `3000` | Local API HTTP port (`local-api-node.ts`) |
| `VITE_API_URL` | *(required on prod build)* | Backend API base URL |
| `AMPLIFY_APP_ID` / `AMPLIFY_BRANCH` | — / `main` | Amplify deployment target |
| `STACK_NAME` | `fog-mode` | CloudFormation stack name |

</details>

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## NPM scripts reference

<details>
<summary><b>Show all npm scripts</b></summary>

| Command | Description |
|---|---|
| `npm run verify` | Full gate: `test` + `typecheck` + `build` + `verify:sam` |
| `npm run test` | Run all Vitest test suites |
| `npm run typecheck` | Run `tsc --noEmit` across all workspaces |
| `npm run build` | Build all workspaces (`core`, `backend` esbuild, `web` Vite) |
| `npm run verify:sam` | Run `sam validate --lint` in `services/backend` |
| `npm run live:secret` *(aws-deploy)* | Store `RAILRADAR_API_KEY` & `RAILCORE_API_KEY` in Secrets Manager |
| `npm run timetable:index` *(aws-deploy)* | Build DataMeet timetable index JSON |
| `npm run deploy:api:live` *(aws-deploy)* | Build & deploy full AWS stack with `OpsEmail` parameter |
| `npm run timetable:upload` *(aws-deploy)* | Gzip & upload timetable index to S3 |
| `npm run sync:api-url` | Write `apps/web/.env.production` from CloudFormation outputs |
| `npm run aws:amplify` *(aws-deploy)* | Create or reuse Amplify app with SPA rewrite rule |
| `npm run deploy:web` | Build `apps/web`, package zip, upload to Amplify Hosting |
| `npm run aws:budget -- <email>` *(aws-deploy)* | Create `fog-mode-credits` budget alerts (`$25 / $50 / $80`) |
| `npm run smoke -- <API_URL>` | Smoke-test core `/meta` & `/trips` endpoints with latency |
| `npm run smoke:live -- <API_URL>` *(aws-deploy)* | Smoke-test `/live/{train}` cache & validation |
| `npm run local:up` | Start LocalStack and wait for healthcheck |
| `npm run local:init` | Idempotently create LocalStack `FogTable`, `AlertTopic`, EventBridge rule |
| `npm run local:api` | Start local Node API backed by LocalStack on `:3000` |
| `npm run local:api:sam` | Start SAM CLI local API in Docker on `:3000` |
| `npm run local:checker` | Run local 1-minute checker loop against LocalStack |
| `npm run local:web` | Start Vite dev server pointed at `http://localhost:3000` |
| `npm run local:smoke` | Run `smoke.ts` against `http://localhost:3000` |
| `npm run local:inspect` | Print AWS CLI commands to inspect LocalStack resources |
| `npm run local:down` | Stop LocalStack (`docker compose down`) |
| `npm run live:fetch -- <train> <YYYY-MM-DD> <station>` | Fetch & print one slim RailCore live record from CLI |

</details>

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Testing & verification

```bash
npm run verify
```

Runs `vitest run`, `tsc --noEmit` across all workspaces, production builds (`@fog/core`, `@fog/backend`, `@fog/web`), and `sam validate --lint`.

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Troubleshooting

<details>
<summary><b>Show the troubleshooting table</b></summary>

| Symptom | Likely cause | Fix |
|---|---|---|
| `npm ci` → `Cannot read properties of null (reading 'location')` | npm workspaces bug | Run `npm install` instead. |
| `deploy:api:live` → `ROLLBACK_COMPLETE` | Earlier first deploy failed | Inspect failed events with CloudFormation; ask a human before deleting the stack. |
| `smoke:live` `502` with `RAILRADAR_API_KEY not set` | Secret missing or stale container | Re-run `npm run live:secret`, wait 1 min, retry `smoke:live`. |
| `smoke:live` `failed:401` | Wrong API key in `.env` | Fix `.env`, re-run `npm run live:secret`, wait 10 min (cooldown). |
| `smoke:live` `daily call cap reached` | Hit 15 RailRadar / 60 RailCore cap | Normal quota protection; fallback source should still answer. |
| `datameet` failed with `NoSuchKey` | Timetable not uploaded to S3 | Run `npm run timetable:upload`. |
| `deploy:web` → `VITE_API_URL is missing` | `sync:api-url` skipped | Run `npm run sync:api-url` first. |
| `deploy:web` → `Compress-Archive` error on Windows | PowerShell missing from Git Bash `PATH` | Run `npm run deploy:web` from PowerShell with `$env:AMPLIFY_APP_ID='<id>'`. |
| Site `/lab` returns `404` | Amplify SPA rewrite rule missing | Re-run `npm run aws:amplify` (or add `/<*>` → `/index.html` `200`). |
| `aws:budget` → `AccessDenied` | IAM lacks billing permissions | Create budget manually in Billing & Cost Management console (see [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) step 16). |
| LocalStack auth error | Missing/invalid `LOCALSTACK_AUTH_TOKEN` | Set `LOCALSTACK_AUTH_TOKEN` in `.env`, or pin `image: localstack/localstack:4.12` in `docker-compose.yml`. |
| Docker not running (`local:up`) | Docker Desktop stopped | Start Docker Desktop (WSL 2 on Windows) before `npm run local:up`. |
| Port `3000` or `4566` in use | Another process or previous container holds the port | Stop the conflicting process or run `npm run local:down` before retrying. |
| Lambda cannot reach LocalStack | SAM Lambda container is not on `fog-net` or uses `localhost` | Ensure `npm run local:api:sam` passes `--docker-network fog-net` and `services/backend/env.local.json` uses `http://localstack:4566` (not `localhost`). |
| First request slow (SAM local) | Docker image pull and Lambda container cold start | Wait for the initial pull/boot; `--warm-containers EAGER` keeps containers warm after first boot, or use `npm run local:api` (Node-only). |
| Windows path / Docker mount issues | Windows paths or line endings slow/break SAM mounts | Keep the repo inside **WSL** (e.g., `~/winterhack-26`) and run `local:up` / `local:api:sam` from WSL, or use `npm run local:api`. |

</details>

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Known limitations

- **Simulated default:** Default trips use deterministic scenarios over a sample timetable (`CNB`, `NDLS`, `LKO`, `PRYJ`, `GZB`). Live accuracy is never claimed for simulated trips.
- **Engine v1 parameters are heuristic:** `DEFAULT_PARAMS` in `engine.ts` are hand-picked, not calibrated to historical delays.
- **Engine v2 is fitted to `CNB` winters only:** `paramsV2.json` was trained on Dec–Feb 2021–2025 runs arriving at Kanpur Central (`CNB`). Outside that corridor or season, predictions extrapolate (and the UI shows a warning badge).
- **Independence assumption:** Both engines assume Train 1 and Train 2 delays are independent (`ρ = 0`), though shared fog widens both bands in v1.
- **Unofficial live feeds:** RailRadar and RailCore are unofficial, rate-limited, and may be delayed or wrong. Station board alternatives do **not** show catch probabilities.
- **No auth & no SMS:** Trips use unguessable 14-char `nanoid` IDs with API Gateway throttling and 8 KB body limits. Alerts are in-app (primary) and SNS email (optional; requires recipient confirmation).

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Tools used

- **Antigravity** (agentic coding assistant) and **Claude** (planning & code review)
- **AWS SAM CLI**, **LocalStack**, **Docker Compose**, **Vite**, **React 18**, **Tailwind CSS**, **Radix UI**, **TanStack Query**, **Vitest**, **esbuild**

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Further reading

- [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) — Exact step-by-step runbook used for the real AWS production deployment (`aws-deploy`).
- [`docs/ENGINE_V2.md`](./docs/ENGINE_V2.md) — Full mathematical specification, fitting pipeline, and backtest results for Engine v2.
- [`docs/HowToRunTheDemo.md`](./docs/HowToRunTheDemo.md) — Zero-Docker Node-only dev demo (`npm run dev:api` + `npm run dev:web`).
- `docs/LIVE_RAILCORE.md`, `docs/ENGINE_V2.pdf`, `Deployment steps.md`, `DEPLOYMENT.md`, `PREMORTEM.md`, `AGENTS.md`, `PROJECT_EXPLAINED.md`, `MODEL_V2_BRIEF.md`, `MODEL_PLAN.md`, `LIVE_DATA_ROUTER.md`, `DEPLOY_AWS_PROMPT.md`, `DESIGN.md` — *(referenced previously across `README.md` / `readme_partial.md`, not present in this repo)*.

<p align="right"><a href="#fog-mode">&uarr; Back to top</a></p>

---

## Licence

MIT
