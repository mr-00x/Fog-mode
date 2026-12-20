# Fog Mode

**Know before the fog costs you your connection.**

Fog Mode watches a two-train rail transfer (a **feeder train** arriving at a transfer station and an **onward train** departing from it). During North Indian winter fog, delays creep upward while live train feeds go quiet for 20–40+ minutes. Fog Mode models both delay drift and telemetry staleness, refuses to claim a connection is safe when data is stale or missing, sends **one** calm alert when risk worsens, and lists the next services you can still catch.

> **Honesty note:** The default mode uses a **simulated feed** and a **sample timetable** (clearly badged in the UI). An optional **Live trains (beta)** mode integrates the unofficial RailCore API alongside a fitted statistical model (`v2`) trained on real winter data through Kanpur Central (`CNB`). Never use this app for safety-critical decisions.

---

## Table of Contents

- [Who it is for & the problem](#who-it-is-for--the-problem)
- [Two modes side by side](#two-modes-side-by-side)
- [Quick Start (choose one path)](#quick-start-choose-one-path)
  - [Path 1: Zero-Docker local demo (fastest)](#path-1-zero-docker-local-demo-fastest)
  - [Path 2: Local AWS emulation (LocalStack + Node API / SAM CLI)](#path-2-local-aws-emulation-localstack--node-api--sam-cli)
  - [Path 3: Enable Live trains (beta) with RailCore](#path-3-enable-live-trains-beta-with-railcore)
  - [Path 4: Deploy to AWS cloud (`ap-south-1`)](#path-4-deploy-to-aws-cloud-ap-south-1)
- [Architecture](#architecture)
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
- [Further reading](#further-reading)
- [Licence](#licence)

---

## Who it is for & the problem

Travellers changing trains along fog-prone Indian rail corridors (e.g., `NDLS → CNB → LKO`) face two compounding problems:

1. **Creeping delays:** A 10-minute delay 60–120 minutes before a transfer tends to grow in dense fog.
2. **Patchy telemetry:** Feeds often go silent for long stretches. Treating "no new update" as "still on time" gives false confidence (`SAFE`) right before a missed connection.

Fog Mode keeps time as **UTC epoch milliseconds** everywhere on the backend and converts to **IST (`Asia/Kolkata`)** only at the UI and alert-formatting edge.

---

## Two modes side by side

Mode is selected **per trip** on the home screen (`/`). The default is always **Simulated demo**.

| Feature | Simulated demo (default) | Live trains (beta) (optional) |
|---|---|---|
| **Data source** | Deterministic `SimProvider` (5 scenarios) | RailCore API (`GET /v1/trains/{train}/live`) |
| **Risk engine** | **v1** (`engine.ts`, frozen heuristic) | **v2** (`engineV2.ts`, fitted on 2021–2025 winters) |
| **Fog slider** | Enabled (`0.5×`–`2.0×`) | Disabled (v2 does not use `fog`) |
| **Clock** | Virtual clock (`60×` demo or `1×` real-time) | Real wall-clock time (`simSpeed = 1`) |
| **Alternatives** | Ranked by `rankAlternatives()` from sample timetable | Live station board (`window_hours=8`, no catch probability) |
| **Fallback on error** | N/A | **Never** falls back to simulated data |
| **Kill switch** | — | `RISK_ENGINE_LIVE=v1` switches live trips back to v1 |

---

## Quick Start (choose one path)

### Prerequisites

- **Node.js 22** (see `.nvmrc`; `engines` allows `>=20`) and **npm**
- **Docker Desktop** (only for Path 2 — LocalStack or `local:api:sam`)
- **AWS CLI v2** and **AWS SAM CLI** (only for Path 2 with SAM or Path 4 cloud deploy; **Docker is not needed for cloud deploy** because Lambda functions bundle with `esbuild`)

Clone and install dependencies first:

```bash
git clone <your-repo-url>
cd <repo-dir>
npm install
```

> **Windows PowerShell tip:** If PowerShell blocks `npm.ps1`, use `npm.cmd` instead.

---

### Path 1: Zero-Docker local demo (fastest)

Runs the real `@fog/backend` API handler with an in-memory DynamoDB store, a 5-second background checker loop, and console-logged SNS email alerts.

**Terminal 1 — Backend API & checker loop (port `8787`):**

```bash
npm run dev:api
```

**Terminal 2 — Frontend SPA (port `5173`):**

```bash
# macOS / Linux (bash/zsh)
VITE_API_URL=http://127.0.0.1:8787 npm run dev:web

# Windows PowerShell
$env:VITE_API_URL='http://127.0.0.1:8787'; npm.cmd run dev:web
```

Open **http://localhost:5173/** and click **Try the fog demo**.

> **Ultra-fast single-command option:** Running `npm run dev:web` alone (without `VITE_API_URL`) automatically activates a built-in browser simulator backed by `@fog/core`. No backend process required.

---

### Path 2: Local AWS emulation (LocalStack + Node API / SAM CLI)

Runs against **LocalStack** (`DynamoDB`, `SNS`, `EventBridge`, `STS`, `IAM`) on `http://localhost:4566`.

```bash
# 1. Create .env from template (add LOCALSTACK_AUTH_TOKEN= if required by your image)
cp .env.example .env

# 2. Start LocalStack and wait until healthy
npm run local:up

# 3. Create FogTable (with GSI1 + TTL), AlertTopic, and EventBridge rule (idempotent)
npm run local:init
```

Then start three terminals:

```bash
# Terminal 1: Unified local API on port 3000 (loads .env, supports Simulated v1 & Live v2)
npm run local:api

# Terminal 2: 1-minute checker loop invoking services/backend/src/checker.ts
npm run local:checker

# Terminal 3: Vite web app pointed at http://localhost:3000
npm run local:web
```

Open **http://localhost:5173/**. The header shows **Local AWS emulation · SAM CLI + LocalStack**.

**Optional variants:**
- Run API via SAM CLI inside Docker (`--docker-network fog-net`): `npm run local:api:sam`
- Run smoke test against port `3000`: `npm run local:smoke`
- Run checker loop faster for testing: `npx tsx scripts/checker-loop.ts --interval 10 --ticks 5`
- Print AWS CLI inspection commands: `npm run local:inspect`
- Stop LocalStack (keeps data volume): `npm run local:down`

*(Note: EventBridge in LocalStack stores the `fog-checker-every-minute` rule for visibility, while `scripts/checker-loop.ts` invokes the real `checker.ts` handler locally because LocalStack does not invoke SAM-local Lambda containers.)*

---

### Path 3: Enable Live trains (beta) with RailCore

Both Simulated and Live trips run inside the **same** API server (`npm run local:api`).

1. Obtain a RailCore API key and add it to your root `.env` (gitignored):

   ```env
   RAILCORE_API_KEY=your_key_here
   ```

2. Restart `npm run local:api`. The API enables live mode automatically whenever `RAILCORE_API_KEY` is non-empty. (Without it, the **Live trains (beta)** button in the UI stays disabled with `"Live feed needs a RailCore key on the server"`.)
3. Create a live trip on `/`: enter both train numbers, transfer station code (default `CNB`), origin departure dates, and required transfer buffer.
4. Test a single train directly from the CLI:

   ```bash
   npm run live:fetch -- 12301 2026-12-19 CNB
   ```

**How RailCore live integration protects data quality & quota:**
- **Only `timing_basis === 'reported'` stations** upstream of the transfer station are used as observations. Top-level `delay_minutes`, `last_reported_at`, and back-filled `estimated`/`predicted` stations are ignored for engine math and kept only in debug metadata.
- **Slim records (~1 KB):** The ~130 KB raw response is immediately parsed into `LiveLegRecord` (`packages/core/src/types.ts`). Raw bodies and API keys are never stored, cached, returned, or logged.
- **Adaptive cache** per `(train, runStartDate)`: `> 6 h` to transfer → **60 min**, `1–6 h` → **15 min**, `< 1 h` → **5 min**. Station board cache is **10 min**.
- **Manual refresh cooldown:** `POST /trips/{id}/evaluate` bypasses the cache at most once every **2 minutes** per live trip.
- **Hard limits:** **80 calls/day** cap persisted in `.data/railcore-quota.json` (gitignored), **4 s** timeout, max **1 retry**, circuit breaker after **3** consecutive failures (open for **5 min**), serialized single-request queue.
- **Onward train assumption:** If Train 2 has no upstream reported station yet, the parser supplies an assumed on-time observation aged **31 minutes** (`ASSUMED_AGE_MIN`), so the engine classifies it as `blind` and refuses to mark it `SAFE` unless `P >= 0.98`.
- **Automatic run-date resolution:** If `transfer.day > 1` or a date returns `404`, the client retries `D - 1` / `D - 2` / `D - (day - 1)` automatically.

---

### Path 4: Deploy to AWS cloud (`ap-south-1`)

Uses `services/backend/template.yaml` and `services/backend/samconfig.toml` (stack `fog-mode`, region `ap-south-1`, Node 22 on `arm64`, `esbuild` bundling — **no Docker required**).

```bash
# 1. Build @fog/backend with esbuild, then sam build && sam deploy
npm run deploy:api

# 2. Fetch ApiUrl from CloudFormation outputs -> apps/web/.env.production
npm run sync:api-url

# 3. Verify the deployed API end to end (prints latency per call)
npm run smoke -- https://<api-id>.execute-api.ap-south-1.amazonaws.com

# 4. Build apps/web and zip (auto-uploads if AMPLIFY_APP_ID is set)
AMPLIFY_APP_ID=<your-app-id> npm run deploy:web
```

For Amplify Hosting SPA routing, add the rewrite rule `/<*>` → `/index.html` (`200 Rewrite`). Full teardown and first-time setup steps are in [`DEPLOYMENT.md`](./DEPLOYMENT.md).

---

## Architecture

```mermaid
flowchart LR
  Browser["React SPA (Vite)\nAmplify Hosting / Vite Dev"] -->|JSON HTTPS/HTTP| ApiGw["API Gateway\nHTTP API v2"]
  ApiGw --> ApiFn["Lambda: api\nNode 22 arm64 · 512 MB"]
  EbWarm["EventBridge\nrate(5 minutes)"] -.->|prod warm-up ping| ApiFn
  EbTick["EventBridge / checker-loop.ts\nrate(1 minute)"] --> CheckerFn["Lambda: checker\nReservedConcurrency: 1"]
  ApiFn --> Ddb[("DynamoDB: FogTable\nGSI1 ACTIVE · TTL 7d")]
  CheckerFn --> Ddb
  ApiFn -->|sns:Subscribe\nFilterPolicy email| Sns["SNS: AlertTopic\nEmail alerts"]
  CheckerFn -->|sns:Publish\nemail attr| Sns
  CheckerFn -.->|Live trips only| RailCore["RailCore API\n(optional)"]
  ApiFn -.->|Live trips only| RailCore
```

| AWS Service | Role | Cloud (`ap-south-1`) | Local mode |
|---|---|---|---|
| **API Gateway (HTTP API v2)** | REST endpoints with CORS & throttling (burst `50`, rate `25`) | Managed HTTP API | `local-api-node.ts` (port `3000`) or `sam local start-api` |
| **AWS Lambda (`api` & `checker`)** | `api` (timeout `30 s`), `checker` (timeout `50 s`, `ReservedConcurrentExecutions: 1`) | `nodejs22.x` (`arm64`) | Node process (`local:api` + `local:checker`) or Docker (`local:api:sam`) |
| **Amazon DynamoDB (`FogTable`)** | Single-table store (`PAY_PER_REQUEST`, `GSI1`, optimistic `version` lock, 7-day `ttl`) | Managed DynamoDB | LocalStack (`:4566`) or `MemoryTripStore` (`dev:api`) |
| **Amazon EventBridge** | `rate(1 minute)` checker tick + `rate(5 minutes)` API warm-up | Managed rules | Rule in LocalStack + `scripts/checker-loop.ts` |
| **Amazon SNS (`AlertTopic`)** | Optional per-trip email alerts (`FilterPolicy` on lowercase email) | Managed SNS | LocalStack SNS or console logger (`dev:api`) |
| **AWS Amplify Hosting** | Hosts static SPA bundle `apps/web/dist` | Manual zip deploy | Vite dev server (`:5173`) |

---

## Risk engines: v1 (handpicked) vs v2 (fitted)

Both engines are pure, deterministic TypeScript modules in `@fog/core` with **no I/O, no `Date.now()`, and no randomness**. Both return the same `Assessment` shape and feed the same `advance()` hysteresis state machine.

| Aspect | Engine v1 (`packages/core/src/engine.ts`) | Engine v2 (`packages/core/src/engineV2.ts`) |
|---|---|---|
| **Status** | **Frozen** source of truth for Simulator & Scenario Lab | Used by **Live trains (beta)** (set `RISK_ENGINE_LIVE=v1` to fall back) |
| **Parameters** | Heuristic `DEFAULT_PARAMS` | Fitted `paramsV2.json` (`v2-cnb-winter-2021-2025`, 403 chains) |
| **Mean delay** | `observed + driftPerMin * fog * minsLeft` | `a + b*x + c*Δ` (plus partial-pooled local chain offset when `Δ >= 120` min) |
| **Uncertainty (σ)** | `fog * sqrt(σ₀² + stalenessCoef² * stale + horizonCoef² * minsLeft)` | `e^ℓ * Δ^p * (1 + max(0, x))^q` with partial-pooling variance term |
| **No live report** | `delay = 0`, `staleMin = 120`, `quality = 'none'` | Historical prior (`mean = 97.34 min`, `sd = 165.15 min`), `quality = 'none'` |
| **Connection `P`** | `Φ(slack / sqrt(σA² + σB²))` | `Φ(slack / sqrt(σA² + σB² - 2ρσAσB))` (`ρ = 0` currently) |
| **Departures** | Train 2 delay floored at `0` (never departs early) | Train 2 delay floored at `0` |
| **Final states** | `DONE`, `MISSED`, `BROKEN` stop evaluation & close trip | Same |

**Hysteresis (`advance()`) & blind-data guard (shared by v1 & v2):**
- Thresholds: `SAFE` `P >= 0.85`, `WATCH` `P >= 0.60`, `AT_RISK` `P >= 0.25`, else `LIKELY_MISSED`.
- **Blind-data guard:** If either leg is `blind` (`> 30 min` old) or `none`, `SAFE` is downgraded to `WATCH` unless `P >= 0.98`.
- **No flapping:** Worsening transitions apply immediately and emit **one** alert; improving requires exceeding the target floor by `+0.05` (`upgradeMargin`) for `2` consecutive evaluations (`upgradeStreak`).

**Backtest headline (from [`docs/ENGINE_V2.pdf`](./docs/ENGINE_V2.pdf)):**  
Fitted on winters 2021–22 to 2024–25 (`70,382` pairs, `12,045` runs, `134` trains at `CNB`) and evaluated on the unseen winter 2025–26 (`37,523` pairs):

| Metric | v1 (`fog = 1`) | v2 (`C2`) | Better |
|---|---:|---:|---|
| 80% interval coverage (actual inside range) | `0.272` | `0.778` | Closer to `0.80` |
| CRPS (minutes) | `32.248` | `24.838` | Lower |
| Brier score ("connection made?") | `0.1522` | `0.1149` | Lower |
| Missed despite `SAFE` (`P >= 0.85`) | `0.122` | `0.040` | Lower |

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

---

## API contract

All responses are JSON. Errors use `{ "error": { "code": string, "message": string } }`. CORS is enabled (`*`). Request bodies over **8 KB** are rejected with `413 PAYLOAD_TOO_LARGE`.

| Method & Path | Body / Params | Response |
|---|---|---|
| `GET /meta` | — | `200 { runtime, scenarios[], stations[], trains[], defaults, notice, liveModeLabel, liveEnabled }` |
| `POST /trips` | `{ legA: { train, station, schedArrival, runStartDate? }, legB: { train, station, schedDeparture, runStartDate? }, transferMin, fog?, scenarioId?, simSpeed?, email?, dataSource?, mode? }` | `201 { tripId }` (also runs initial evaluation; live trips validate route & dates) |
| `GET /trips/{id}` | — | `200 { trip, assessment, alternatives, events[], simNow, mode, dataSource, engine, model, paramsVersion?, paramSourceA?, paramSourceB?, nextRefreshAt?, liveAlternatives?, liveAlternativesNote?, sources, debug? }` |
| `POST /trips/{id}/evaluate` | — | Same payload as `GET /trips/{id}` after a fresh evaluation (live bypass throttled to once per 2 min per trip) |
| `DELETE /trips/{id}` | — | `204` (sets trip `CLOSED` and removes `gsi1pk`/`gsi1sk`) |

**Validation (`zod` in `services/backend/src/api.ts`):**
- Train ID: 3–6 digits (`/^\d{3,6}$/`)
- `transferMin`: `3` to `60`
- `fog`: `0.5` to `2.0`
- `schedArrival` / `schedDeparture`: ISO datetime with explicit offset (e.g., `+05:30` or `Z`)
- `runStartDate` (optional, live): `YYYY-MM-DD`
- `legB.schedDeparture` must be `>= legA.schedArrival - 120 min`
- Live trips additionally reject `NOT_ON_ROUTE`, `DATE_MISMATCH`, `INVALID_CONNECTION_ORDER`, and `INVALID_CONNECTION_WINDOW` (`> 12 h`)

---

## DynamoDB single-table schema

Defined in `packages/core/src/schema.ts` and `services/backend/src/db.ts`. Table name: `FogTable`, billing: `PAY_PER_REQUEST`, TTL attribute: `ttl` (epoch seconds, `createdAt + 7 days`).

| Item | `pk` | `sk` | Key Attributes |
|---|---|---|---|
| **Trip** | `TRIP#<tripId>` | `META` | `status` (`ACTIVE`/`CLOSED`), `legA`, `legB`, `transferMin`, `fog`, `scenarioId`, `simStart`, `simSpeed`, `state`, `improveStreak`, `lastAssessment`, `lastAlternatives`, `version`, `email?`, `mode`, `dataSource`, `engine`, `lastLiveRecordA/B?`, `lastSourceA/B?`, `lastDebugA/B?`, `liveAlternatives?`, `gsi1pk` (`ACTIVE` while active, removed on close), `gsi1sk` (`<createdAt>#<tripId>`), `ttl` |
| **Event** | `TRIP#<tripId>` | `EVT#<epochMs13>#<seq4>` | `id`, `at`, `from`, `to`, `prob`, `reasons[]`, `notified`, `ttl` |

- **GSI1:** `gsi1pk` (HASH) / `gsi1sk` (RANGE), projection `ALL`. The checker queries `gsi1pk = ACTIVE` (limit `200`), never `Scan`.
- **Optimistic locking:** State updates and `EVT#` inserts run inside a single `TransactWriteCommand` conditioned on `version = :expectedVer`, preventing duplicate alerts on overlapping runs.

---

## Repository structure

```text
.
├─ packages/core/                 # @fog/core — pure TS, zero I/O (shared by Lambda & browser)
│  └─ src/
│     ├─ engine.ts                # FROZEN risk engine v1 (assess, advance, rankAlternatives, istToEpoch)
│     ├─ engine.test.ts           # FROZEN v1 test suite
│     ├─ engineV2.ts              # Fitted risk engine v2 (assessV2, projectV2, chainKey)
│     ├─ paramsV2.json            # Fitted parameters (v2-cnb-winter-2021-2025, 403 chains)
│     ├─ engineV2.test.ts         # v2 tests
│     ├─ scenarios.ts             # 5 deterministic simulator scenarios
│     ├─ timetable.ts             # Sample fog-belt corridor timetable (CNB, NDLS, LKO, PRYJ, GZB)
│     ├─ virtualClock.ts          # virtualNow() helper
│     ├─ schema.ts                # FogTable key/GSI/TTL constants
│     ├─ types.ts                 # Shared API, trip, observation, LiveLegRecord types
│     └─ index.ts                 # Package barrel export
├─ services/backend/              # @fog/backend — Node 22, esbuild, AWS SDK v3
│  ├─ template.yaml               # AWS SAM template (FogTable, HttpApi, ApiFunction, CheckerFunction, AlertTopic)
│  ├─ samconfig.toml              # SAM deploy config (stack: fog-mode, region: ap-south-1)
│  ├─ env.local.json              # LocalStack overrides for SAM local start-api
│  └─ src/
│     ├─ api.ts                   # HTTP API v2 router + zod validation + CORS
│     ├─ checker.ts               # Shared evaluateTrip() + EventBridge runCheckerTick()
│     ├─ db.ts                    # DynamoTripStore + MemoryTripStore
│     ├─ alerts.ts                # SnsAlertNotifier + NoopAlertNotifier + message formatter
│     └─ provider/
│        ├─ sim.ts                # Deterministic SimProvider (default)
│        ├─ live.ts               # LiveProvider wrapper (never falls back to sim)
│        ├─ railcore.ts           # RailCore client, slim parser, adaptive cache, breaker, daily cap
│        ├─ railcoreBoard.ts      # Station board parser + 10-min cache for live alternatives
│        └─ types.ts              # TrainProvider interface & toLeg()
├─ apps/web/                      # @fog/web — Vite + React 18 + TypeScript + Tailwind CSS
│  ├─ vite.config.ts              # Requires VITE_API_URL on build; dev proxy /api -> :3000
│  └─ src/
│     ├─ pages/                   # HomePage (/), TripPage (/t/:id), LabPage (/lab), HowPage (/how, /about)
│     ├─ components/              # StatusHero, FogTimeline (SVG), FreshnessChips, AlternativesCard, LiveAlternativesCard, EventLog, HowItWorksPanel
│     └─ lib/                     # api.ts (with dev mock), format.ts (IST formatting), mode.tsx
├─ scripts/
│  ├─ dev-api.ts                  # Zero-Docker local Node API + 5s checker loop (:8787)
│  ├─ local-up.ts                 # Starts LocalStack via docker compose and waits for health
│  ├─ local-init.ts               # Idempotently creates FogTable, AlertTopic, EventBridge rule
│  ├─ local-api-node.ts           # Local Node HTTP server wrapping api.ts against LocalStack (:3000)
│  ├─ checker-loop.ts             # Local 1-min scheduler invoking checker.ts
│  ├─ live-fetch.ts               # CLI tester for one RailCore train query
│  ├─ smoke.ts                    # End-to-end API smoke test with per-call latency
│  ├─ sync-api-url.ts             # Writes apps/web/.env.production from CloudFormation outputs
│  └─ deploy-web.ts               # Builds apps/web, zips dist, uploads to Amplify Hosting
├─ docs/
│  ├─ ENGINE_V2.pdf               # Full technical reference for fitted engine v2
│  ├─ LIVE_RAILCORE.md            # RailCore field mapping & design decisions
│  └─ TODAY.md                    # Live-mode rollout plan & prompt log
├─ docker-compose.yml             # LocalStack container on network `fog-net` (:4566)
├─ record-demo.mjs                # Playwright scripted demo recorder
├─ DEPLOYMENT.md                  # Cloud deployment guide
├─ HowToRunTheDemo.md             # Zero-Docker walkthrough guide
├─ AGENTS.md                      # Engineering rules & architecture spec
└─ PREMORTEM.md                   # Failure modes, mitigations & video script
```

---

## Environment variables

Root `.env` is read by `scripts/local-api-node.ts` and `scripts/live-fetch.ts` (never committed).

| Variable | Default | Used by | Purpose |
|---|---|---|---|
| `LOCALSTACK_AUTH_TOKEN` | — | `docker-compose.yml` | Auth token for `localstack/localstack:latest` |
| `RAILCORE_API_KEY` | — | `api.ts`, `railcore.ts`, `live-fetch.ts` | Enables **Live trains (beta)** mode |
| `RAILCORE_BASE_URL` | `https://ir.railcore.tech/v1` | `railcore.ts` | Override RailCore API base URL |
| `RAILCORE_QUOTA_FILE` | `.data/railcore-quota.json` | `railcore.ts`, `live-fetch.ts` | Disk path for daily 80-call quota counter |
| `FOG_RUNTIME` | `aws` (`local` in local scripts) | `api.ts`, `db.ts` | Switches AWS SDK endpoint config & UI runtime badge |
| `FOG_PROVIDER` | `sim` | `provider/index.ts` | Global default provider (`sim` or `live`) |
| `RISK_ENGINE_LIVE` | `v2` | `api.ts` | Kill switch (`v1` forces live trips to use engine v1) |
| `TABLE_NAME` | `FogTable` (unset → memory in `dev:api`) | `db.ts` | DynamoDB table name |
| `TOPIC_ARN` | — | `alerts.ts` | SNS topic ARN for email alerts |
| `LOCAL_AWS_ENDPOINT` / `AWS_ENDPOINT_URL` | `http://localstack:4566` / `http://localhost:4566` | `db.ts`, `local-init.ts` | LocalStack endpoint override |
| `AWS_REGION` | `ap-south-1` | `db.ts`, `sync-api-url.ts`, `deploy-web.ts` | Target AWS region |
| `PORT` | `3000` (`local:api`) / `8787` (`dev:api`) | Local API scripts | HTTP listening port |
| `CHECK_INTERVAL_MS` | `5000` | `dev-api.ts` | Background checker interval for `dev:api` |
| `VITE_API_URL` | *(required on prod build)* | `apps/web` | Backend API base URL (unset in dev → browser mock) |
| `AMPLIFY_APP_ID` / `AMPLIFY_BRANCH` | — / `main` | `deploy-web.ts` | Optional Amplify auto-upload target |
| `STACK_NAME` | `fog-mode` | `sync-api-url.ts` | CloudFormation stack name |

---

## NPM scripts reference

| Command | Description |
|---|---|
| `npm run test` | Run all Vitest unit & integration tests (`core`, `backend`, `scripts`) |
| `npm run typecheck` | Run `tsc --noEmit` across all workspaces |
| `npm run build` | Build all workspaces (`core`, `backend` esbuild, `web` Vite) |
| `npm run verify:sam` | Run `sam validate --lint` inside `services/backend` |
| `npm run verify` | Full gate: `test` + `typecheck` + `build` + `verify:sam` |
| `npm run dev:api` | Start zero-Docker local API + 5 s checker on `:8787` |
| `npm run dev:web` | Start Vite dev server on `:5173` |
| `npm run local:up` | Start LocalStack via `docker compose up -d` and wait for healthcheck |
| `npm run local:init` | Idempotently create LocalStack `FogTable`, `AlertTopic`, and EventBridge rule |
| `npm run local:api` | Start local Node API backed by LocalStack on `:3000` (supports Simulated & Live) |
| `npm run local:api:sam` | Start SAM CLI local API in Docker on `:3000` (`--docker-network fog-net`) |
| `npm run local:checker` | Run local 1-minute checker loop against LocalStack |
| `npm run local:web` | Start Vite dev server pointed at `http://localhost:3000` |
| `npm run tunnel:web` | Start Vite dev server using relative `/api` proxy (forwards to `:3000`) |
| `npm run local:smoke` | Run `scripts/smoke.ts` against `http://localhost:3000` |
| `npm run local:inspect` | Print AWS CLI commands to inspect LocalStack resources |
| `npm run local:down` | Stop LocalStack (`docker compose down`) |
| `npm run live:fetch -- <train> <YYYY-MM-DD> <station>` | Fetch & print one slim RailCore live record from CLI |
| `npm run deploy:api` | Build backend and run `sam build && sam deploy` |
| `npm run sync:api-url` | Write `apps/web/.env.production` from CloudFormation stack outputs |
| `npm run deploy:web` | Build `apps/web`, package zip, and optionally upload to Amplify Hosting |
| `npm run smoke -- <API_URL>` | Run end-to-end smoke check with latency timings |

---

## Testing & verification

Run the full quality gate from the repository root:

```bash
npm run verify
```

This runs:
1. `vitest run` — engine v1 & v2 tests, virtual clock, scenarios, API validation, RailCore parser/cache/breaker/quota, station board parser, LocalStack init idempotency, and end-to-end `dense-fog` replay.
2. `npm run typecheck --workspaces --if-present` — strict TypeScript checks across `@fog/core`, `@fog/backend`, and `@fog/web`.
3. `npm run build --workspaces --if-present` — TypeScript build, `esbuild` Lambda bundles, and Vite production build (`VITE_API_URL` required).
4. `cd services/backend && sam validate --lint` — CloudFormation/SAM template validation.

**Smoke test any running API:**

```bash
npm run smoke -- http://localhost:3000
```

Tests `GET /meta`, `POST /trips`, `POST /trips/:id/evaluate`, `GET /trips/:id`, and `DELETE /trips/:id` and prints latency per request.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `VITE_API_URL is required for production builds` | Missing env var when running `vite build` | Run `npm run sync:api-url` or pass `VITE_API_URL=<url>`. |
| **Live trains (beta)** button disabled | `RAILCORE_API_KEY` is missing or empty | Add `RAILCORE_API_KEY=...` to root `.env` and restart `npm run local:api`. |
| `live quota reached today` | Hit the 80/day safety cap | Counter resets at midnight IST; tracked in `.data/railcore-quota.json`. |
| **Docker not running** during `local:up` | Docker Desktop / daemon stopped | Start Docker Desktop (with WSL 2 on Windows) or use **Path 1** (`dev:api` + `dev:web`). |
| LocalStack auth error | Missing/invalid `LOCALSTACK_AUTH_TOKEN` | Set `LOCALSTACK_AUTH_TOKEN` in `.env`, or pin `image: localstack/localstack:4.12` in `docker-compose.yml`. |
| Port `3000`, `4566`, or `5173` already in use | Stale server or container | Stop the conflicting process or run `npm run local:down`. |
| SAM local Lambda can't reach LocalStack | Not on `fog-net` or using `localhost` | Use `npm run local:api:sam` (`--docker-network fog-net`) and keep `http://localstack:4566` in `services/backend/env.local.json`. |
| CloudFormation `ROLLBACK_COMPLETE` | First deploy failed | Inspect the first failed event in AWS Console, run `sam delete --stack-name fog-mode --region ap-south-1`, fix, and redeploy. |

---

## Known limitations

- **Simulated default:** Default trips use deterministic scenarios over a sample timetable (`CNB`, `NDLS`, `LKO`, `PRYJ`, `GZB`). Live accuracy is never claimed for simulated trips.
- **Engine v1 parameters are heuristic:** `DEFAULT_PARAMS` in `engine.ts` are hand-picked, not calibrated to historical delays.
- **Engine v2 is fitted to `CNB` winters only:** `paramsV2.json` was trained on Dec–Feb 2021–2025 runs arriving at Kanpur Central (`CNB`). Outside that corridor or season, predictions extrapolate (and the UI shows a warning badge).
- **Independence assumption:** Both engines currently assume Train 1 and Train 2 delays are independent (`ρ = 0`), though shared fog widens both bands in v1.
- **Unofficial live feed:** RailCore data is unofficial, sparse (`reported` stations can be hours apart), and may be delayed or wrong. Station board alternatives do **not** show catch probabilities because their delays are projections rather than upstream reports.
- **Local scheduler emulation:** In local mode, `scripts/checker-loop.ts` invokes `checker.ts` directly rather than LocalStack EventBridge triggering a Lambda container.
- **No auth & no SMS:** Trips are addressed by unguessable 14-char `nanoid` IDs with API Gateway throttling and 8 KB body limits. Alerts are in-app (primary) and SNS email (optional; requires recipient confirmation).

---

## Further reading

- [`HowToRunTheDemo.md`](./HowToRunTheDemo.md) — Guided walkthrough of the zero-Docker demo and every screen.
- [`DEPLOYMENT.md`](./DEPLOYMENT.md) — Step-by-step AWS cloud deployment (`ap-south-1`) and Amplify Hosting setup.
- [`docs/ENGINE_V2.pdf`](./docs/ENGINE_V2.pdf) — Full mathematical specification, fitting pipeline, and backtest results for Engine v2.
- [`docs/LIVE_RAILCORE.md`](./docs/LIVE_RAILCORE.md) — Real RailCore payload analysis and observation rules.
- [`PREMORTEM.md`](./PREMORTEM.md) — Failure modes, engineering safeguards, and demo script.
- [`AGENTS.md`](./AGENTS.md) — Frozen-engine rule, architecture spec, and repo conventions.

---

## Licence

MIT
