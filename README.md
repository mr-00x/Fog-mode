# Fog Mode

**Know before the fog costs you your connection.**

Fog Mode watches a two-train rail transfer (a feeder train arriving at a transfer station and an onward train departing from it). During North Indian winter fog, live train feeds often go stale or silent right when delays worsen. Fog Mode models both delay drift and telemetry staleness, sends **one** calm alert when your connection risk worsens, and lists the next catchable services from a sample timetable.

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

| AWS Service | What it does | Cloud (`sam deploy`) | Local AWS Mode (`local-aws-mode`) |
|---|---|---|---|
| **API Gateway (HTTP API v2)** | REST endpoints (`/trips`, `/trips/{id}`, `/trips/{id}/evaluate`, `/meta`) with CORS & throttling | Live AWS (`ap-south-1`) | Emulated by `npm run local:api` (or `npm run local:api:sam` with Docker) |
| **AWS Lambda (`api` & `checker`)** | `nodejs22.x` (`arm64`) handlers bundled with `esbuild` | Live AWS | Executed locally by SAM CLI in Docker (`--docker-network fog-net`) |
| **Amazon DynamoDB (`FogTable`)** | Single-table store with `GSI1` (`gsi1pk = ACTIVE`), optimistic `version` locking, and 7-day `ttl` | Live AWS (On-demand) | Emulated by **LocalStack** (`http://localhost:4566`) |
| **Amazon EventBridge** | `fog-checker-every-minute` (`rate(1 minute)`) + `api` 5-min warm-up | Live AWS | Rule created in LocalStack; ticks invoked locally by `scripts/checker-loop.ts` |
| **Amazon SNS (`AlertTopic`)** | Optional per-trip email alerts (`FilterPolicy` on normalized email) | Live AWS | Emulated by **LocalStack** |
| **AWS Amplify Hosting** | Static SPA hosting target for `apps/web/dist` (`/<*> -> /index.html`) | Live AWS (manual zip deploy) | Vite dev server (`npm run local:web`) |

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

## Cloud deploy (`sam deploy` unchanged)

Production AWS deployment to **`ap-south-1`** uses the exact same backend code and `services/backend/template.yaml` (`FOG_RUNTIME=aws`):

```bash
npm run deploy:api      # builds @fog/backend with esbuild, runs sam build && sam deploy
npm run sync:api-url    # writes VITE_API_URL from CloudFormation stack outputs
npm run smoke -- <API_URL>
npm run deploy:web      # builds apps/web and uploads dist zip to Amplify Hosting
```

See [DEPLOYMENT.md](./DEPLOYMENT.md) for full cloud setup and teardown steps.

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
- **Uncalibrated model parameters**: `DEFAULT_PARAMS` in `packages/core/src/engine.ts` are heuristic values, not calibrated against historical Indian Railways delay distributions.
- **Independence assumption**: Train 1 and Train 2 delays are treated as independent conditional on the shared `fog` multiplier.
- **Scheduler simulated by loop in local mode**: LocalStack stores the `fog-checker-every-minute` EventBridge rule for visibility, while `scripts/checker-loop.ts` invokes the real `checker.ts` handler locally (EventBridge in LocalStack does not invoke SAM-local Lambda containers).

---

## Tools used

- **Antigravity** (agentic coding assistant) and **Claude** (planning & code review)
- **AWS SAM CLI**, **LocalStack**, **Docker Compose**, **Vite**, **React 18**, **Tailwind CSS**, **Radix UI**, **TanStack Query**, **Vitest**, **esbuild**

---

## Licence

MIT
