# Fog Mode

**Know before the fog costs you your connection.**

Fog Mode watches a two-train rail transfer (a feeder train arriving at a transfer station and an onward train departing from it). During North Indian winter fog, live train feeds often go stale or silent right when delays worsen. Fog Mode models both delay drift and telemetry staleness, fires **one** calm alert when your risk genuinely worsens, and lists the next catchable services from a sample timetable.

---

## Who it is for & the problem

Travellers changing trains along fog-prone corridors (such as New Delhi → Kanpur Central → Lucknow) face two compounding problems:

1. **Creeping delays**: A 10-minute delay 90 minutes out tends to grow in dense fog.
2. **Patchy telemetry**: Feeds go quiet for 20–40 minutes. Treating "no new update" as "on time" gives false confidence (`SAFE`) right before a missed connection.

---

## How it works

### 1. Probability & staleness model (`@fog/core`)

- **Frozen deterministic engine** (`packages/core/src/engine.ts`) runs identically in AWS Lambda and in the browser (Scenario Lab).
- Each leg's arrival or departure is modeled as a Normal distribution:
  - **Mean**: `scheduled + lastObservedDelay + fogDrift * minutesLeft`
  - **Uncertainty ($\sigma$)**: grows with base uncertainty (`sigma0`), $\sqrt{\text{stalenessMin}}$, and $\sqrt{\text{minutesLeft}}$, scaled by the user's `fog` density multiplier.
- Because Train 1 arrival and Train 2 departure are modeled as independent Normal estimates, slack $S = T_2 - T_1 - \text{transferMin}$ is Normal with $\sigma = \sqrt{\sigma_A^2 + \sigma_B^2}$, giving $P(\text{connection holds}) = \Phi(\mu / \sigma)$.
- **Honest uncertainty**: When telemetry is `blind` (> 30 min old) or `none`, the engine refuses to classify the trip as `SAFE` unless $P \ge 0.98$.
- **No flapping (hysteresis)**: Worsening transitions apply immediately and emit one alert; improving requires exceeding the next threshold by a `5%` margin for `2` consecutive evaluations.

### 2. Architecture & AWS services

```mermaid
flowchart LR
  Browser["React SPA (Vite)\nAWS Amplify Hosting"] -->|HTTPS JSON| ApiGw["API Gateway\nHTTP API v2"]
  ApiGw --> ApiFn["Lambda: api\nNode 22 arm64"]
  EbWarm["EventBridge\nrate(5 minutes)"] -->|warmup| ApiFn
  EbTick["EventBridge\nrate(1 minute)"] --> CheckerFn["Lambda: checker\nReservedConcurrency: 1"]
  ApiFn --> Ddb[("DynamoDB: FogTable\nGSI1 ACTIVE · TTL 7d")]
  CheckerFn --> Ddb
  ApiFn -->|Subscribe FilterPolicy| Sns["SNS: AlertTopic\nEmail alerts"]
  CheckerFn -->|Publish tripId| Sns
```

| AWS Service | Role in Fog Mode |
|---|---|
| **AWS Amplify Hosting** | Hosts the static Vite + React SPA (`apps/web/dist`) with SPA fallback routing (`/<*> -> /index.html`). |
| **Amazon API Gateway (HTTP API)** | Exposes `/trips`, `/trips/{id}`, `/trips/{id}/evaluate`, and `/meta` with CORS and rate/burst throttling (rate 25, burst 50). |
| **AWS Lambda (`api` & `checker`)** | `nodejs22.x` on `arm64`, bundled with `esbuild` (no Docker). `api` handles REST requests and 5-minute warm-up pings; `checker` runs every minute (`ReservedConcurrentExecutions: 1`). |
| **Amazon DynamoDB (`FogTable`)** | Single-table design (`PAY_PER_REQUEST`, 7-day TTL). Active trips are queried via `GSI1` (`gsi1pk = ACTIVE`) without table scans, and state transitions use optimistic version locking (`TransactWriteCommand`). |
| **Amazon EventBridge** | Triggers `checker` every 1 minute and pings `api` every 5 minutes to minimize cold starts. |
| **Amazon SNS (`AlertTopic`)** | Optional per-trip email alerts using `FilterPolicy: { tripId: [id] }` (in-app alerts are primary and always work). |

---

## Repo layout

```text
├─ packages/core/          # @fog/core: frozen risk engine, virtual clock, sample timetable, 5 scenarios
├─ services/backend/       # @fog/backend: SAM template, api/checker Lambdas, DynamoDB store, SNS, sim provider
├─ apps/web/               # @fog/web: Vite + React 18 + Tailwind + Radix UI + custom SVG FogTimeline
└─ scripts/                # smoke.ts, sync-api-url.ts, deploy-web.ts
```

---

## Running locally

See [HowToRunTheDemo.md](./HowToRunTheDemo.md) for the complete step-by-step walkthrough to run the full local demo (local API + 5s checker + React UI).

**Quick start (Prerequisites: Node 22 / 20+):**

```bash
# 1. Install workspace dependencies
npm install

# 2. Run all unit tests (core + backend)
npm test

# 3. Typecheck all workspaces
npm run typecheck

# 4. Run the full local demo (Terminal 1: backend API, Terminal 2: web UI)
npm run dev:api
VITE_API_URL=http://127.0.0.1:8787 npm run dev:web
```

> **Note:** Production builds (`npm run build`) enforce `VITE_API_URL` so a deployed frontend never ships without an API target. For local production build checks before deploying AWS, pass a URL such as `VITE_API_URL=https://api.example.com npm run build`.

---

## Deploying to AWS

See [DEPLOYMENT.md](./DEPLOYMENT.md) for the complete step-by-step guide covering SAM deployment (`ap-south-1`), `sync:api-url`, `smoke` verification, and Amplify Hosting upload.

---

## Manual verification checklist (UI)

- [ ] On `/`, click **Try the fog demo** → redirects to `/t/:id` within 2 s showing `Safe`.
- [ ] Watch live updates (or click **Refresh now**) → status moves `Safe → Watch → At risk`, uncertainty band widens during the silent gap, and **one** in-app alert banner/toast appears per worsening.
- [ ] Verify **Next you could take** lists catchable onward trains from the sample timetable.
- [ ] Visit `/lab` → drag **Train 1 data age** from `2 min` to `45 min` and confirm the uncertainty band widens and status degrades honestly.
- [ ] Toggle Dark / Light mode and test on a 390 px mobile viewport.

---

## Limitations & future work

### Known limitations

- **Simulated feed & sample timetable**: The default `SimProvider` replays five deterministic scenarios (`dense-fog`, `quiet-night`, `tight-squeak`, `feeder-cancelled`, `silent-feed`) over a bundled sample corridor timetable. Real-time accuracy is never claimed.
- **Uncalibrated parameters**: `DEFAULT_PARAMS` in `packages/core/src/engine.ts` are heuristic values, not fitted to historical Indian Railways delay distributions.
- **Independence assumption**: The model treats Train 1 and Train 2 delays as independent conditional on the shared `fog` multiplier; extreme corridor-wide disruptions can correlate both legs beyond what `fog` captures.

### Future work

- Implement `services/backend/src/provider/live.ts` against a licensed live rail telemetry feed.
- Calibrate `sigma0`, `stalenessCoef`, `horizonCoef`, and `driftPerMin` against historical winter fog delay datasets.
- Add optional Telegram bot alerts alongside SNS email and in-app notifications.
