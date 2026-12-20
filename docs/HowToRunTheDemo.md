# How to Run the Fog Mode Local Demo

This guide walks anyone who clones the repository through running the **entire Fog Mode demo locally**—no AWS account or Docker required.

---

## Option A: Full-stack local demo (Local Backend API + Checker + Web UI)

This runs the real `@fog/backend` API handler, an in-memory DynamoDB store, a 5-second background checker loop (simulating EventBridge), console-logged SNS alerts, and the Vite React frontend.

### 1. Prerequisites & install

- **Node.js 22** (Node 20+ supported; see `.nvmrc`)

```bash
git clone <your-repo-url>
cd WinterHack-26
npm install
```

### 2. Terminal 1 — Start the local backend API & checker

```bash
npm run dev:api
```

You should see:
```text
Local Fog Mode API listening at http://127.0.0.1:8787
Background checker tick running every 5s
```

*(On Windows PowerShell if `.ps1` scripts are restricted by execution policy, use `npm.cmd run dev:api`.)*

### 3. Terminal 2 — Start the web app pointed at the local API

**macOS / Linux (bash/zsh):**
```bash
VITE_API_URL=http://127.0.0.1:8787 npm run dev:web
```

**Windows PowerShell:**
```powershell
$env:VITE_API_URL='http://127.0.0.1:8787'; npm.cmd run dev:web
```

Open **http://localhost:5173/** in your browser.

### 4. (Optional) Terminal 3 — Run the smoke test against the local API

```bash
npm run smoke -- http://127.0.0.1:8787
```

---

## Option B: Quick single-command UI demo (built-in browser simulator)

If you only want to run the frontend without starting `dev:api`, run:

```bash
npm run dev:web
```

When `VITE_API_URL` is unset in `vite` dev mode, `apps/web` automatically uses an in-browser simulator backed by the same `@fog/core` risk engine.

---

## Walkthrough of everything to try in the browser

1. **One-tap Fog Demo (`/`):**
   - Click **Try the fog demo**. This creates a `dense-fog` trip (`12420` arriving at `CNB` → `22434` departing `CNB`, `10 min` transfer buffer, `1.4×` fog, `60×` clock speed so **1 real second = 1 simulated minute**).
2. **Watch the live connection (`/t/:id`):**
   - Starts at **Safe** (~98% hold probability).
   - Over the next ~15–45 seconds (or using **Refresh now**), watch the status transition **Safe → Watch → At risk** as Train 1's delay grows and telemetry goes silent for ~25 simulated minutes.
   - Notice the **FogTimeline** ±1σ uncertainty halo widening during the silent gap, **FreshnessChips** switching from `Fresh` to `Stale`/`Blind`, the **in-app alert toast + sticky banner** firing once per worsening, **Next you could take** alternatives updating, and **EventLog** recording each transition.
   - If you entered an email on `/`, check **Terminal 1** (`dev:api`) to see the simulated SNS subscription and formatted alert email printed to the console.
   - Click **Stop watching** to test optimistic close (`DELETE /trips/:id`).
3. **Test all 5 simulator scenarios (`/`):**
   - `dense-fog`: Creep delay + silent feed + false recovery report (no flapping).
   - `quiet-night`: Fresh updates, stays **Safe** with zero alerts.
   - `tight-squeak`: Runs tight (`Watch`), then feeder arrives in time and Train 2 departs (`Connected` / `DONE`).
   - `feeder-cancelled`: Late cancellation (`Broken`) with onward alternatives.
   - `silent-feed`: No telemetry at all for Train 1 (`No data` warning; refuses to report `Safe`).
4. **Offline Scenario Lab (`/lab`):**
   - Click **Scenario Lab** in the top bar (works completely offline).
   - Toggle **1. Fresh feed (15m late, 2m old)** vs **2. Blind feed (15m late, 45m old)** or drag the sliders to see `@fog/core` react instantaneously.
5. **Architecture & themes (`/about`):**
   - Open **How it works** to inspect the AWS architecture diagram and model assumptions, and toggle Dark / Light mode using the sun/moon icon in the header.
