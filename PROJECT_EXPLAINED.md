# Fog Mode: how this project works

This guide describes the checked-out `local-aws-mode` branch. Fog Mode is a demo for a traveller changing from one train to another. It watches the arriving train and the departing train, estimates whether there is enough time to transfer, shows why the estimate changed, and suggests later services from a sample timetable.

**The train reports are simulated.** The timetable is sample data. The displayed probability is a model estimate, not a live railway prediction.

## The whole system at a glance

```mermaid
flowchart LR
    User[Traveller in React app] --> API[Trip API]
    API --> Store[(Trip and event store)]
    API --> Check[Trip evaluation]
    Tick[Periodic checker] --> Check
    Check --> Sim[Simulated train reports]
    Check --> Core[Shared risk engine]
    Check --> Store
    Check --> Alert[In-app event and optional email]
    Core --> Alt[Sample timetable alternatives]
    Lab[Scenario Lab in browser] --> Core
```

The React app is in `apps/web`. The API, checker, storage adapters, and alert code are in `services/backend`. The shared engine, scenarios, types, and timetable are in `packages/core`. The root `package.json` ties these together with npm workspaces and run scripts.

## What happens when you create a trip

1. On the home page (`apps/web/src/pages/HomePage.tsx`), you choose two trains, a transfer station, required transfer minutes, a fog level, a scenario, and a clock speed. The **Try the fog demo** action fills in a sample trip.
2. The browser sends `POST /trips`. The API (`services/backend/src/api.ts`) validates the request, creates a trip ID, stores the trip, and immediately evaluates it once. It returns the ID, which becomes the `/t/:id` URL.
3. The evaluator (`services/backend/src/checker.ts`) asks the train provider for the latest simulated report for each train. A report has a delay, the time it was observed, and sometimes an arrival, departure, or disruption. Missing updates remain missing; the provider does not invent fresh reports.
4. The evaluator passes those observations to the shared risk engine (`packages/core/src/engine.ts`). It stores the new assessment, status, suggested alternatives, and a status-change event. A version check prevents two simultaneous evaluations from committing the same change twice.
5. The trip page (`apps/web/src/pages/TripPage.tsx`) polls `GET /trips/:id` every five seconds while the page is active. This reads the **last stored assessment**; the background checker or **Refresh now** (`POST /trips/:id/evaluate`) performs a new evaluation.

The trip page shows a status and percentage, predicted arrival and departure on a timeline, uncertainty bands, the age of each train report, reasons for the assessment, alternatives, and a history of status changes. It shows an in-app toast/banner for newly marked alert events. **Stop watching** calls `DELETE /trips/:id`, which closes the trip.

## How the risk estimate is calculated

The engine starts with the scheduled arrival and departure, adds the last reported delay, and allows a small amount of further delay to accumulate in fog. It also assigns uncertainty to each predicted time. That uncertainty grows when a report is old or when the train still has a long way to go; the fog setting scales both drift and uncertainty.

It then calculates **slack**:

```text
slack = predicted departure - predicted arrival - required transfer time
```

Positive slack means there is expected time to make the transfer. The engine treats the two predicted times as uncertain and turns the slack into an estimated probability that the connection holds. The model assumes the train delays are independent after applying the shared fog setting; its parameters are heuristic rather than calibrated from real railway history.

The raw states are `SAFE`, `WATCH`, `AT_RISK`, and `LIKELY_MISSED`. `DONE` means the connection was feasible after the onward train left; `MISSED` means it was not; `BROKEN` covers cancellation or another disruption. Those last three are final states and close the trip. A stale or missing report makes the model more cautious. Worsening states take effect immediately, while an improvement needs a margin and repeated confirmation to avoid rapid status changes from a single optimistic report.

The code uses UTC epoch milliseconds internally. The UI and alert text format times for India (`Asia/Kolkata`). A **virtual clock** makes demos move quickly: at the default `60x` speed, one real second advances the scenario by one simulated minute (`packages/core/src/virtualClock.ts`).

## Where the train data and alternatives come from

`packages/core/src/scenarios.ts` contains five deterministic stories: `dense-fog`, `quiet-night`, `tight-squeak`, `feeder-cancelled`, and `silent-feed`. `services/backend/src/provider/sim.ts` returns the latest report whose scenario time has passed. Gaps between reports make data genuinely stale. The live provider is only a stub (`services/backend/src/provider/live.ts`); there is no live rail feed configured.

`packages/core/src/timetable.ts` contains sample stations and trains. The evaluator finds later candidate trains at the transfer station and uses the same uncertainty model to rank those that appear catchable. These suggestions are examples for the demo, not a complete or verified train schedule.

The `/lab` page runs the shared engine directly in the browser. Its sliders change delay, report age, fog, transfer time, and the scheduled gap so you can see the estimate change without using the API.

## API and storage

| Endpoint | Purpose |
| --- | --- |
| `GET /meta` | Scenarios, stations, trains, defaults, and runtime label. |
| `POST /trips` | Validate, save, and initially evaluate a trip; return its ID. |
| `GET /trips/:id` | Read the saved trip, latest assessment, alternatives, events, and virtual time. |
| `POST /trips/:id/evaluate` | Evaluate this trip now, then return its updated details. |
| `DELETE /trips/:id` | Stop watching by closing the trip. |

In the AWS-backed modes, `services/backend/src/db.ts` stores a trip and its events in one DynamoDB table. The `GSI1` index lets the checker query active trips. Each evaluation uses the trip's `version` in a conditional transaction; if another evaluation won the race, the loser reads the latest result. Trip and event records have a seven-day TTL. The checker processes active trips in batches and logs a failure for one trip without stopping the rest.

Email is optional. In AWS-backed modes, `services/backend/src/alerts.ts` subscribes the given address to an SNS topic and publishes an email alert on selected state changes after the subscriber confirms. The subscription uses an email filter so one trip's alert is not sent to every subscriber. In-app alerts come from saved events and work without email.

## The three ways to run it

| Mode | Commands / URL | Data and infrastructure |
| --- | --- | --- |
| **Simple local demo** (the mode currently running here) | `npm run dev:api` on `127.0.0.1:8787`, then `VITE_API_URL=http://127.0.0.1:8787 npm run dev:web` on `localhost:5173` | Same API and checker logic, an **in-memory** trip store, a five-second checker loop, and console-printed email alerts. Trips disappear when the API process stops. |
| **Browser-only demo** | `npm run dev:web` with `VITE_API_URL` unset | The browser runs a mock trip store and simulator. It does not call a backend. The separate Scenario Lab also runs in the browser. |
| **Local AWS emulation** | `npm run local:up`, `npm run local:init`, then `local:api` (or `local:api:node`), `local:checker`, and `local:web` | LocalStack emulates DynamoDB, SNS, and EventBridge. SAM can run the API Lambda locally; the Node fallback uses the same API handler. A local loop invokes the checker because the LocalStack rule does not invoke SAM's local Lambda. The web app points to port 3000. |

The `local-aws-mode` branch adds that third mode; it does **not** automatically switch `dev:api` to LocalStack. Cloud deployment is a fourth environment: `services/backend/template.yaml` defines API Gateway, two Lambda functions, DynamoDB, EventBridge schedules, and SNS for AWS, while the static web build is intended for Amplify Hosting.

**Disk location note:** The simple demo's npm cache, temp files, and `node_modules` were kept inside this repository for this workspace. LocalStack uses a named Docker volume (`localstack-data` in `docker-compose.yml`), which Docker normally stores outside this repository. Do not start that mode if all project data must stay inside the repo.

## Useful files to open next

| File | Why it matters |
| --- | --- |
| `apps/web/src/pages/HomePage.tsx` | Trip creation and demo presets. |
| `apps/web/src/pages/TripPage.tsx` | Polling, alerts, refresh, stop, and trip display. |
| `apps/web/src/lib/api.ts` | HTTP client and browser-only mock mode. |
| `packages/core/src/engine.ts` | Probability, statuses, change smoothing, and alternative ranking. |
| `packages/core/src/scenarios.ts` | The exact simulated reports in each story. |
| `services/backend/src/api.ts` | Request validation and route handling. |
| `services/backend/src/checker.ts` | One evaluation and the periodic active-trip loop. |
| `services/backend/src/db.ts` | In-memory and DynamoDB storage implementations. |
| `services/backend/template.yaml` | The actual AWS resources. |

For a quick check, run `npm run test` and `npm run typecheck`. `npm run smoke -- http://127.0.0.1:8787` exercises all five API endpoints against the simple local demo. `README.md` and `HowToRunTheDemo.md` contain further setup instructions.
