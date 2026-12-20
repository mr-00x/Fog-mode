# Fog Mode

**Know before the fog costs you your connection.**

Fog Mode watches a two-train rail transfer (a feeder train arriving at a transfer station and an onward train departing from it). During North Indian winter fog, live train feeds often go stale or silent right when delays worsen. Fog Mode models both delay drift and telemetry staleness, sends **one** calm alert when your connection risk worsens, and lists the next catchable services from a sample timetable.

**Live demo: https://main.d1gh11akt625ef.amplifyapp.com/**

Running on AWS in ap-southeast-2 (Sydney). Click **Run the fog demo** to watch a simulated foggy trip go from Safe to At risk, or open the **Scenario Lab** to move the sliders yourself. How it's deployed: [DEPLOYMENT.md](./DEPLOYMENT.md).

---

## Documentation map

| Topic | Read | Code |
|---|---|---|
| **The whole project, in plain words** | [PROJECT_EXPLAINED.md](./PROJECT_EXPLAINED.md) | |
| **Risk engine v1** (hand-picked parameters, used by the simulated demo and the Scenario Lab) | [The probability & staleness model](#the-probability--staleness-model) below | [`packages/core/src/engine.ts`](./packages/core/src/engine.ts), tests in [`engine.test.ts`](./packages/core/src/engine.test.ts) |
| **Risk engine v2** (parameters fitted on real delay data, used by Live trains) | Short: [MODEL_V2_BRIEF.md](./MODEL_V2_BRIEF.md). Full reference: [ENGINE_V2.md](./ENGINE_V2.md) | [`packages/core/src/engineV2.ts`](./packages/core/src/engineV2.ts), [`paramsV2.json`](./packages/core/src/paramsV2.json), tests in [`engineV2.test.ts`](./packages/core/src/engineV2.test.ts) |
| **How v2 was researched and fitted** | [MODEL_PLAN.md](./MODEL_PLAN.md), [research/README.md](./research/README.md) | [`research/`](./research/) |
| **Live trains (beta)**: RailCore running status for real trips | [Live trains (beta)](#live-trains-beta-optional) below | [`provider/railcore.ts`](./services/backend/src/provider/railcore.ts), [`provider/live.ts`](./services/backend/src/provider/live.ts), [`provider/railcoreBoard.ts`](./services/backend/src/provider/railcoreBoard.ts) |
| **Live data router**: `GET /live/{train}`, RailRadar, then RailCore, then the timetable | [LIVE_DATA_ROUTER.md](./LIVE_DATA_ROUTER.md) | [`provider/liveRouter.ts`](./services/backend/src/provider/liveRouter.ts), AWS wiring in [`provider/awsLive.ts`](./services/backend/src/provider/awsLive.ts) |
| **Deploying to AWS** (humans) | [DEPLOYMENT.md](./DEPLOYMENT.md) | [`services/backend/template.yaml`](./services/backend/template.yaml), [`scripts/`](./scripts/) |
| **Deploying to AWS** (step-by-step prompt for an AI agent) | [DEPLOY_AWS_PROMPT.md](./DEPLOY_AWS_PROMPT.md) | |
| **Running the demo locally** | [Run locally](#run-locally-in-5-commands) below, [HowToRunTheDemo.md](./HowToRunTheDemo.md) | [`scripts/dev-api.ts`](./scripts/dev-api.ts), [`scripts/local-api-node.ts`](./scripts/local-api-node.ts) |
| **UI design system** (glass panels, video background, tokens) | [DESIGN.md](./DESIGN.md) | [`apps/web/src/index.css`](./apps/web/src/index.css), [`apps/web/src/components/`](./apps/web/src/components/) |
| **API, checker and storage** | [API contract (AGENTS.md section 6)](./AGENTS.md#6-api-contract-http-api-do-not-change-without-approval) | [`services/backend/src/api.ts`](./services/backend/src/api.ts), [`checker.ts`](./services/backend/src/checker.ts), [`db.ts`](./services/backend/src/db.ts) |
| **Rules for contributors and coding agents** | [AGENTS.md](./AGENTS.md) | |
| **What could sink the project, and the fallbacks** | [PREMORTEM.md](./PREMORTEM.md) | |

---

## What it is and who it's for

Travellers changing trains along fog-prone corridors (such as New Delhi → Kanpur Central → Lucknow) face two compounding problems:

1. **Creeping delays**: A 10-minute delay 90 minutes out tends to grow in dense fog.
2. **Patchy telemetry**: Feeds go quiet for 20–40 minutes. Treating "no new update" as "on time" gives false confidence (`SAFE`) right before a missed connection.

Fog Mode is designed for rail travellers and ops demos who need honest uncertainty rather than silent optimism.

---

## How it works

In plain language: Fog Mode takes the last reported delay for both trains, estimates how much extra delay may accumulate before arrival/departure, widens the uncertainty band whenever updates go stale, and computes the probability $P(\text{connection holds})$. See [The probability & staleness model](#the-probability--staleness-model) below for the exact details.

### The probability & staleness model

- **Frozen deterministic engine** ([`packages/core/src/engine.ts`](./packages/core/src/engine.ts)) runs identically in AWS Lambda, SAM local, and the browser (`/lab` Scenario Lab).
- Each leg's arrival or departure is modeled as a Normal distribution:
  - **Mean**: `scheduled + lastObservedDelay + fogDrift * minutesLeft`
  - **Uncertainty ($\sigma$)**: grows with base uncertainty (`sigma0`), $\sqrt{\text{stalenessMin}}$, and $\sqrt{\text{minutesLeft}}$, scaled by the user's `fog` density multiplier.
- Slack $S = T_2 - T_1 - \text{transferMin}$ is Normal with $\sigma = \sqrt{\sigma_A^2 + \sigma_B^2}$, giving $P(\text{connection holds}) = \Phi(\mu / \sigma)$.
- **Honest uncertainty**: When telemetry is `blind` (> 30 min old) or `none`, the engine refuses to classify the trip as `SAFE` unless $P \ge 0.98$.
- **No flapping (hysteresis)**: Worsening transitions apply immediately and emit **one** alert; improving requires exceeding the next threshold by a `5%` margin for `2` consecutive evaluations.

### Engine v1 and engine v2

| | Engine v1 (handpicked) | Engine v2 (fitted) |
|---|---|---|
| Used by | Simulated demo trips and the Scenario Lab | Live trains (beta) trips |
| Parameters | Hand-picked `DEFAULT_PARAMS` in [`engine.ts`](./packages/core/src/engine.ts) (frozen, see [AGENTS.md](./AGENTS.md)) | Fitted on past running data, per train where there is enough history, otherwise global: [`paramsV2.json`](./packages/core/src/paramsV2.json) |
| Same inputs and output shape | Yes | Yes. Same `Assessment` and states; v2 also says where each parameter came from (`paramSourceA/B`). |
| Details | This section | [ENGINE_V2.md](./ENGINE_V2.md) (model, backtest, v1 vs v2 differences) and [MODEL_V2_BRIEF.md](./MODEL_V2_BRIEF.md) |

The header and footer of the app always say which engine produced the numbers on screen.

---

## Architecture diagram

```mermaid
flowchart LR
  Browser["React SPA (Vite)\nAmplify Hosting (prod) / Vite Dev (local)"] -->|HTTPS / HTTP JSON| ApiGw["API Gateway HTTP API v2\n(SAM local start-api locally)"]
  ApiGw --> ApiFn["Lambda: api\nNode 22 arm64"]
  EbWarm["EventBridge\nrate(5 minutes)"] -.->|prod warm-up| ApiFn
  EbTick["EventBridge / Local Loop\nrate(1 minute)"] --> CheckerFn["Lambda: checker\nReservedConcurrency: 1"]
  ApiFn --> Ddb[("DynamoDB: FogTable\nGSI1 ACTIVE · TTL 7d")]
  CheckerFn --> Ddb
  ApiFn -->|Subscribe FilterPolicy| Sns["SNS: AlertTopic\nEmail alerts"]
  CheckerFn -->|Publish email attr| Sns
```

---

## AWS services used and where

The live deployment runs in **ap-southeast-2 (Sydney)**. Full list, with what creates each resource: [DEPLOYMENT.md, "What gets deployed"](./DEPLOYMENT.md#what-gets-deployed).

| AWS Service | What it does | Cloud (`npm run deploy:api:live`) | Local AWS Mode |
|---|---|---|---|
| **API Gateway (HTTP API v2)** | REST endpoints (`/trips`, `/trips/{id}`, `/trips/{id}/evaluate`, `/meta`, `/live/{train}`) with CORS & throttling | Live AWS | Emulated by `npm run local:api` (or `npm run local:api:sam` with Docker) |
| **AWS Lambda (`api` & `checker`)** | `nodejs22.x` (`arm64`) handlers bundled with `esbuild` | Live AWS | Executed locally by SAM CLI in Docker (`--docker-network fog-net`) |
| **Amazon DynamoDB (`FogTable`)** | Single-table store with `GSI1` (`gsi1pk = ACTIVE`), optimistic `version` locking, and 7-day `ttl` | Live AWS (On-demand) | Emulated by **LocalStack** (`http://localhost:4566`) |
| **Amazon EventBridge** | `fog-checker-every-minute` (`rate(1 minute)`) + `api` 5-min warm-up | Live AWS | Rule created in LocalStack; ticks invoked locally by `scripts/checker-loop.ts` |
| **Amazon SNS (`AlertTopic`)** | Optional per-trip email alerts (`FilterPolicy` on normalized email) | Live AWS | Emulated by **LocalStack** |
| **AWS Amplify Hosting** | Static SPA hosting target for `apps/web/dist` (`/<*> -> /index.html`) | Live AWS (manual zip deploy) | Vite dev server (`npm run local:web`) |
| **AWS Secrets Manager** | `fog-mode/live-api-keys`: RailRadar and RailCore keys for the live data router | Live AWS | Keys read from the git-ignored `.env` |
| **Amazon S3** | Gzipped train timetable, the last fallback for `/live` lookups | Live AWS | Local file under `research/data/` |
| **Amazon CloudWatch** | Logs, `FogMode/Live` metrics, the `fog-mode-live` dashboard and 3 alarms (to the `OpsTopic` SNS topic) | Live AWS | Console logs |
| **AWS X-Ray** | Tracing on both Lambdas | Live AWS | Not used |
| **AWS Budgets** | `fog-mode-credits`: emails at $25, $50 and $80 | Live AWS | Not used |

---

## Run locally in 5 commands

Run the full AWS stack locally with **AWS SAM CLI** + **LocalStack** (no AWS account required):

```bash
# 1. Create .env and add your LocalStack auth token (edit LOCALSTACK_AUTH_TOKEN=)
cp .env.example .env

# 2. Install workspace dependencies
npm install

# 3. Start LocalStack (DynamoDB, SNS, EventBridge, STS, IAM) and wait until healthy
npm run local:up

# 4. Create FogTable, SNS AlertTopic, and EventBridge rule in LocalStack (idempotent)
npm run local:init
```

Then open **three separate terminals** for the API, scheduler loop, and web UI:

```bash
# Terminal 1: Start unified local API on port 3000 (supports both Simulated v1 and Live v2 per trip)
npm run local:api

# Terminal 2: Start the simulated 1-minute checker loop
npm run local:checker

# Terminal 3: Start Vite web UI pointed at http://localhost:3000
npm run local:web
```

Open **http://localhost:5173/**. The header displays both **Simulated feed · Sample timetable** and **Local AWS emulation · SAM CLI + LocalStack**.

### Live trains (beta) (optional)

Simulated demo trips always use the simulator and engine `v1`. Live trips use the optional RailCore provider and fitted engine `v2`. Both run in the **same** API server (`npm run local:api`):

- Set `RAILCORE_API_KEY=...` in `.env` to enable **Live trains (beta)**.
- If `RAILCORE_API_KEY` is missing, the Live option in the UI is disabled (`"Live feed needs a RailCore key on the server"`) and Simulated demo continues to work.
- Test one train manually from the CLI: `npm run live:fetch -- 12511 2026-12-20 CNB` (counts against the 80/day cap stored in `.data/railcore-quota.json`, gitignored).
- Use `npm run local:api:sam` if you specifically want the Docker/SAM local API container instead.

### Useful local inspection & cleanup commands

```bash
# Verify the local API end to end
npm run local:smoke

# Print AWS CLI inspect commands for LocalStack
npm run local:inspect

# Directly inspect LocalStack resources:
aws --endpoint-url http://localhost:4566 dynamodb scan --table-name FogTable
aws --endpoint-url http://localhost:4566 sns list-topics
aws --endpoint-url http://localhost:4566 events list-rules

# Stop LocalStack without deleting your state volume
npm run local:down
```

See also [HowToRunTheDemo.md](./HowToRunTheDemo.md) for a zero-Docker Node-only dev demo (`npm run dev:api` + `npm run dev:web`).

---

## Cloud deploy

Live at **https://main.d1gh11akt625ef.amplifyapp.com/** (API in ap-southeast-2). The cloud uses the same backend code as local mode, with `services/backend/template.yaml` and `FOG_RUNTIME=aws`. To update it, with AWS credentials configured:

```bash
export AWS_REGION=ap-southeast-2   # the live deployment's region; the repo default is ap-south-1
npm run deploy:api:live            # builds @fog/backend and deploys the fog-mode stack
npm run sync:api-url               # writes VITE_API_URL from the stack outputs
npm run smoke -- <API_URL>
AMPLIFY_APP_ID=d1gh11akt625ef npm run deploy:web   # builds apps/web and uploads it to Amplify
```

The first deploy also has one-time steps (Secrets Manager keys, timetable upload, Amplify app, budget), and Live trains needs one Lambda setting. All of it is in **[DEPLOYMENT.md](./DEPLOYMENT.md)**, with checks, known issues, troubleshooting and teardown.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| **Docker not running** | Docker Desktop / daemon is stopped | Start Docker Desktop (with WSL 2 backend on Windows) before `npm run local:up`. |
| **Token missing or invalid** | `LOCALSTACK_AUTH_TOKEN` unset in `.env` or auth endpoint fails | Set `LOCALSTACK_AUTH_TOKEN` in `.env`, or switch `image:` in `docker-compose.yml` to `localstack/localstack:4.12`. |
| **Port `3000` or `4566` in use** | Another process or previous container holds the port | Stop the conflicting process or run `npm run local:down` before retrying. |
| **Lambda cannot reach LocalStack** | SAM Lambda container is not on `fog-net` or uses `localhost` | Ensure `npm run local:api` passes `--docker-network fog-net` and `services/backend/env.local.json` uses `http://localstack:4566` (not `localhost`). |
| **First request slow** | Docker image pull and Lambda container cold start | Wait for the initial pull/boot; `--warm-containers EAGER` keeps containers warm after first boot, or use `npm run local:api:node`. |
| **Windows path / Docker mount issues** | Windows paths or line endings slow/break SAM mounts | Keep the repo inside **WSL** (e.g., `~/winterhack-26`) and run `local:up` / `local:api` from WSL, or use `npm run local:api:node`. |

---

## Limitations

- **Simulated feed & sample timetable**: The default `SimProvider` replays five deterministic scenarios (`dense-fog`, `quiet-night`, `tight-squeak`, `feeder-cancelled`, `silent-feed`) over a bundled sample timetable. Real-time rail accuracy is never claimed.
- **Uncalibrated model parameters (engine v1)**: `DEFAULT_PARAMS` in `packages/core/src/engine.ts` are heuristic values, not calibrated against historical Indian Railways delay distributions. Engine v2 fits its parameters on past data; see [ENGINE_V2.md](./ENGINE_V2.md) for the backtest and its limits.
- **Live trains (beta) uses unofficial data**: RailCore is a third-party API, not Indian Railways. It can be delayed or wrong, and the free plan allows 100 calls a day. Not for safety-critical decisions. Known deployment issues: [DEPLOYMENT.md](./DEPLOYMENT.md#known-issues).
- **Independence assumption**: Train 1 and Train 2 delays are treated as independent conditional on the shared `fog` multiplier.
- **Scheduler simulated by loop in local mode**: LocalStack stores the `fog-checker-every-minute` EventBridge rule for visibility, while `scripts/checker-loop.ts` invokes the real `checker.ts` handler locally (EventBridge in LocalStack does not invoke SAM-local Lambda containers).

---

## Tools used

- **Antigravity** (agentic coding assistant) and **Claude** (planning & code review)
- **AWS SAM CLI**, **LocalStack**, **Docker Compose**, **Vite**, **React 18**, **Tailwind CSS**, **Radix UI**, **TanStack Query**, **Vitest**, **esbuild**

---

## Licence

MIT
