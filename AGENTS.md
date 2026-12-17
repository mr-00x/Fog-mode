# AGENTS.md: Fog Mode

You are building **Fog Mode** for the WeMakeDevs × AWS Winter Hacks (deadline: Sunday 20 Dec 2026, midnight IST). Read this whole file before writing code. Read `PREMORTEM.md` for the failure modes we are designing against.

**Product:** A traveller enters two train legs (feeder train arriving at a transfer station, onward train departing from it). Fog Mode watches both, estimates the probability the connection holds, sends **one** alert when risk changes, and lists the next services they could take.

**Judging priorities:** it must *work end to end*; one working feature beats five half-done ones. Clear UI for someone who isn't on the team. Visible use of AWS. A 3-minute video is all the judges see.

---

## 1. Golden rules (never violate)

1. **The risk engine is frozen.** `packages/core/src/engine.ts` and `engine.test.ts` are the source of truth. Do not edit them. If a task seems to need a change, **stop and ask a human**. You may *add* tests in a new file.
2. **Simple beats clever.** Fewest moving parts that satisfy the spec. No new AWS services beyond §4. No auth. No SSR. No SMS.
3. **Verify before claiming done.** Run `npm run verify` (test + typecheck + build + `sam validate --lint`). Paste the result. Never say "should work".
4. **Small steps.** One milestone at a time (§10). Commit after each green verify.
5. **Time is epoch ms UTC everywhere.** Convert to IST only at the UI edge. Use `istToEpoch()` from core. Never use local `Date` getters on the server.
6. **Be honest in the product.** The default train feed is a **simulator**; the UI labels it "Simulated feed". Timetable is a "Sample timetable". Never imply live accuracy we don't have.
7. **No secrets in git.** None are needed.

**Ask a human first before:** editing the engine; adding an AWS service; `sam delete`, `rm -rf`, `git push --force`, or deleting any stack/table; changing the API contract in §6; adding a dependency over 50 KB gzip to the frontend.

---

## 2. What the engine gives you (import, don't reimplement)

From `@fog/core` (`packages/core/src/engine.ts`):

| Export | Use |
|---|---|
| `assess(a, b, transferMin, now, params?)` → `Assessment` | Pure risk evaluation: `raw` state, `prob`, `slackMin`, `sigmaA/B`, `predictedArrival/Departure`, `qualityA/B`, `staleMinA/B`, `reasons[]` |
| `advance(prevMemory, assessment, params?)` → `Transition` | Hysteresis. Persist `state` and `improveStreak`. Write an event when `changed`. Send an alert only when `notify`. |
| `rankAlternatives(candidates, assessment, transferMin, now, params?, opts?)` | "Next services you could take" |
| `istToEpoch('YYYY-MM-DD', 'HH:mm', dayOffset?)` | IST wall-clock to epoch ms |
| `DEFAULT_PARAMS`, `Params` | Tunables; `fog` is the dense-fog multiplier |
| Types | `State` (SAFE, WATCH, AT_RISK, LIKELY_MISSED, MISSED, BROKEN, DONE), `Quality` (fresh, stale, blind, none), `Leg`, `Disruption` |

`DONE`, `MISSED`, `BROKEN` are final states. Stop evaluating a trip once final (set status `CLOSED`).

---

## 3. Repo layout and ownership

```
fog-mode/
├─ AGENTS.md  PREMORTEM.md  README.md
├─ package.json            # npm workspaces; scripts: verify, test, typecheck, build, dev:web, deploy:api, deploy:web
├─ .nvmrc (22)  .gitattributes  .gitignore
├─ packages/core/          # OWNER: logic lead   (pure TS, no I/O)
│  └─ src/ engine.ts  engine.test.ts  types.ts  timetable.ts  scenarios.ts  virtualClock.ts  index.ts
├─ services/backend/       # OWNER: backend lead (Node 22, TS, esbuild)
│  ├─ template.yaml  samconfig.toml
│  └─ src/ api.ts  checker.ts  db.ts  alerts.ts  provider/ { sim.ts, live.ts(stub) }
├─ apps/web/               # OWNER: frontend lead (Vite + React + TS)
└─ scripts/                # smoke.ts, sync-api-url.ts, deploy-web.ts
```

Stay inside your owner directory unless the task says otherwise. `packages/core` is shared: additive changes only.

---

## 4. Architecture (fixed)

```
Browser (React SPA, Amplify Hosting)
   │  HTTPS (JSON)
   ▼
API Gateway (HTTP API) ──► Lambda `api` (Node 22, arm64) ──► DynamoDB (single table, on-demand, TTL)
                                                              ▲
EventBridge rule rate(1 minute) ──► Lambda `checker` ─────────┤  (reads active trips via GSI, runs core engine,
                                         │                    │   writes state/events)
                                         └──► SNS topic (email, filter policy per tripId)
EventBridge rule rate(5 minutes) ──► Lambda `api` warm-up ping
```

- **Region:** `ap-south-1`.
- **Runtime:** `nodejs22.x` on `arm64` (fallback `nodejs20.x`). Memory 512 MB. `api` timeout 10 s. `checker` timeout 50 s, `ReservedConcurrentExecutions: 1`.
- **Bundling:** SAM `Metadata: { BuildMethod: esbuild, BuildProperties: { Minify: true, Target: es2022, Sourcemap: false, EntryPoints: [src/api.ts], External: ['@aws-sdk/*'] } }`. **No Docker.**
- **AWS SDK v3** (`@aws-sdk/lib-dynamodb`, `@aws-sdk/client-sns`), clients created at module scope.
- **Alerts:** in-app is primary (always works). SNS email is secondary. Per-trip email: `Subscribe` with `FilterPolicy {tripId:[id]}`; publish with a `tripId` message attribute. Recipient must confirm the subscription; the UI says so. **No SMS.**
- **No Cognito/auth.** A trip is addressed by an unguessable id (`nanoid`, 12+ chars) kept in `localStorage` and the URL. Add API Gateway throttling (burst 50, rate 25). Add a body size cap and input validation (zod).
- **Data source:** provider interface; **simulator is default**, `live.ts` is an optional stub (throws `NotConfigured`). Never scrape sites that forbid it.

### 4.1 DynamoDB (one table `FogTable`, on-demand, TTL attr `ttl` = created + 7 days)

| Item | pk | sk | Attributes |
|---|---|---|---|
| Trip | `TRIP#<id>` | `META` | `status` (ACTIVE/CLOSED), `legA`, `legB`, `transferMin`, `fog`, `scenarioId`, `simStart`, `simSpeed`, `createdAt`, `state`, `improveStreak`, `lastAssessment`, `lastAlternatives`, `version`, `email?`, `gsi1pk` (`ACTIVE` while active, removed on close), `gsi1sk` (`<createdAt>#<id>`), `ttl` |
| Event | `TRIP#<id>` | `EVT#<epochMs>` | `from`, `to`, `prob`, `reasons[]`, `notified`, `ttl` |

GSI1: `gsi1pk` (HASH) / `gsi1sk` (RANGE), projection ALL. Checker: `Query gsi1pk = ACTIVE`, never `Scan`.
Writes of trip state use a **conditional write on `version`** (optimistic lock) so overlapping runs cannot double-alert.

### 4.2 Virtual clock (core/virtualClock.ts)

```
virtualNow(trip, realNow) = trip.simStart + (realNow - trip.createdAt) * trip.simSpeed
```
Default demo `simSpeed` = 60 (one real second = one simulated minute), `1` for a "real-time" mode. Checker and API both use this single function, with a unit test. The engine always receives `now` explicitly.

### 4.3 Simulator (backend/provider/sim.ts + core/scenarios.ts)

A scenario is deterministic data: for each train, a list of `{ atMin: number /* minutes from scenario start */, delayMin?: number, disruption?: Disruption, actualAtTransfer?: boolean }` reports. `observe(train, virtualNow)` returns the **latest report with `atMin ≤ now`** as `{ delayMin, observedAt }`. Gaps between reports create genuine staleness. Ship these scenarios:

| id | Story | What it demonstrates |
|---|---|---|
| `dense-fog` (default demo) | Feeder delay creeps 8→15→25; feed goes silent for ~25 min; one false recovery report; delay resumes | Staleness widening, hysteresis (no flapping), WATCH → AT_RISK |
| `quiet-night` | Small delays, fresh updates | Stays SAFE, no alerts |
| `tight-squeak` | Feeder arrives just in time | WATCH, then DONE |
| `feeder-cancelled` | Cancellation reported late | BROKEN plus alternatives |
| `silent-feed` | No data at all for one train | `none` quality, never SAFE unless huge slack |

### 4.4 Timetable (core/timetable.ts)

Small bundled JSON, labelled "Sample timetable". One fog-belt corridor (e.g. New Delhi, Kanpur Central, Lucknow) with ~6 trains per direction at the transfer station, plus per-station default `transferMin` (5/10/20). Used for station/train autocomplete and for alternative candidates. Do not claim real schedules.

---

## 5. Checker algorithm (services/backend/src/checker.ts)

```
tick:
  trips = query GSI1 ACTIVE (limit 200)
  for chunk of 20, Promise.allSettled(trips):
     now   = virtualNow(trip, Date.now())
     obsA  = provider.observe(trip.legA.train, now); obsB = provider.observe(trip.legB.train, now)
     a, b  = toLeg(trip.legA, obsA), toLeg(trip.legB, obsB)
     p     = { ...DEFAULT_PARAMS, fog: trip.fog }
     asmt  = assess(a, b, trip.transferMin, now, p)
     tr    = advance({state: trip.state, improveStreak: trip.improveStreak}, asmt, p)
     alts  = rankAlternatives(candidatesFor(trip, now), asmt, trip.transferMin, now, p)
     conditional write (version) → state, improveStreak, lastAssessment, lastAlternatives, version+1
     if tr.changed: put EVT item
     if tr.notify: publish SNS (if email) with message from alerts.ts
     if tr.state in {DONE, MISSED, BROKEN}: set status CLOSED, remove gsi1pk
```
A single trip's failure is logged with the trip id and never aborts the batch. Log one structured JSON line per trip (`tripId, state, prob, staleA, staleB, ms`).

`POST /trips/{id}/evaluate` runs **exactly the same function** for one trip (shared code), so demos don't wait for the schedule.

---

## 6. API contract (HTTP API; do not change without approval)

All responses JSON. Errors: `{ "error": { "code": string, "message": string } }`. CORS enabled.

| Method + path | Body | Returns |
|---|---|---|
| `POST /trips` | `{ legA:{train,station,schedArrival}, legB:{train,station,schedDeparture}, transferMin, fog?, scenarioId?, simSpeed?, email? }` (times as ISO strings with +05:30) | `201 { tripId }` (also runs one evaluation) |
| `GET /trips/{id}` | none | `{ trip, assessment, alternatives, events[], simNow }` |
| `POST /trips/{id}/evaluate` | none | same as GET after a fresh evaluation |
| `DELETE /trips/{id}` | none | `204` (sets CLOSED) |
| `GET /meta` | none | `{ scenarios[], stations[], trains[], defaults }` |

Validation (zod): train id 3 to 6 digits, `transferMin` 3 to 60, `fog` 0.5 to 2, legB departure after legA arrival − 120 min, email optional and valid. Reject bodies over 8 KB.

---

## 7. Frontend

### 7.1 Stack (optimised for latency and beauty)

- **Vite + React 18 + TypeScript**: static SPA, no SSR (fastest first paint, no server cold starts).
- **Tailwind CSS + shadcn/ui** (Radix primitives), **lucide-react** icons, **motion** (Framer Motion) for transitions, **TanStack Query** for polling (5 s) and optimistic UI, **react-router**.
- Charts are **custom SVG** (small, exact), not a chart library.
- Fonts self-hosted via `@fontsource-variable/inter` and `@fontsource-variable/fraunces` (or Geist). No Google Fonts request.
- Initial JS < 200 KB gzip. Lazy-load `/lab`. `<link rel="preconnect">` to the API origin. Skeletons, never spinners on a blank page.
- **MCPs/tools to use if available in Antigravity** (verify they connect; don't block on them): the **shadcn MCP server** (`npx shadcn@latest mcp init`) to fetch real components; a UI inspiration MCP (e.g. 21st.dev Magic) for polish; AWS documentation / serverless MCP servers for SAM and API questions. If an MCP fails, continue with the shadcn CLI (`npx shadcn@latest add button card badge slider tabs sonner skeleton`).

### 7.2 Design direction: "Fog"

Calm, trustworthy, a little cinematic. Think a travel app made for a cold platform at 6 AM. Mobile-first (390 px), then desktop. **Dark by default**, light mode supported.

Tokens (CSS variables, HSL in the shadcn style):

| Token | Dark | Light |
|---|---|---|
| `--bg` | `#0B1220` | `#F4F7FB` |
| `--surface` | `#121B2D` | `#FFFFFF` |
| `--fog` (decorative gradient/blur) | `#8FA3BF` at 12 to 30% | `#B7C4D6` at 35% |
| `--text` / `--muted` | `#E8EEF7` / `#93A1B8` | `#0F1A2B` / `#51607A` |
| `--safe` | `#34D399` | `#059669` |
| `--watch` | `#FBBF24` | `#B45309` |
| `--risk` | `#FB923C` | `#C2410C` |
| `--missed` | `#F87171` | `#B91C1C` |
| `--accent` | `#7DD3FC` | `#0369A1` |

Rules: radius 16 px cards, 12 px controls. Large numerals (tabular figures) for times and probabilities. Soft fog layers (blurred radial gradients, slow drift, disabled under `prefers-reduced-motion`). **Status is never colour-only**: pair every status with an icon and a word. Min tap target 44 px. WCAG AA contrast.

### 7.3 Screens and components

1. **`/` Create trip**: hero line ("Know before the fog costs you your connection"), a one-tap **"Try the fog demo"** button (creates the `dense-fog` trip with preset trains), and the manual form (station/train autocomplete from `/meta`, times, transfer-time preset chips: Same platform 5 · Cross-platform 10 · Big station 20, fog density slider, optional email). A visible "Simulated feed · Sample timetable" badge.
2. **`/t/:id` Live trip** (the money screen):
   - `StatusHero`: big state word + icon + one-line plain-language summary ("Your connection is at risk. Train 1 is running ~22 min late."), probability as a **band label** first (Safe/Watch/At risk) and the percentage secondary.
   - `FogTimeline`: horizontal SVG time axis showing Train 1 predicted arrival and Train 2 predicted departure as markers with **translucent uncertainty bands (±sigma)** that visibly widen when data is stale, the required transfer window shaded between them, and a "now" line. Colours follow status.
   - `FreshnessChips`: "Train 1 · last heard 22 min ago" with quality badge (fresh / stale / blind / no data). Pulsing dot when fresh.
   - `ReasonsList`: the engine's `reasons[]`.
   - `Alternatives`: cards "Next you could take": train, predicted departure, wait, catch probability. Empty state: "No safe alternative found. Ask station staff."
   - `EventLog`: timeline of transitions (when, from → to, why).
   - Actions: **Refresh now** (calls `/evaluate`), **Stop watching**, "Alerts: in-app ✓ · email pending confirmation".
   - In-app alert: a sonner toast plus a sticky banner when `notify` produced a new event (compare event ids; persist last-seen id).
3. **`/lab` Scenario Lab** (runs the **engine in the browser**, no backend): sliders for Train 1 delay, data age, fog density, transfer time; live `assess()` output with the same FogTimeline and status. Explains why stale data widens risk. This doubles as the offline demo backup.
4. **About/How it works**: short panel with the architecture diagram and "what's simulated".

States to design: loading skeleton, API error with Retry, trip not found, trip closed (final outcome card), offline.

### 7.4 Performance and UX requirements

- First contentful paint < 1.5 s on a throttled "Fast 4G" run (Lighthouse mobile, performance ≥ 90).
- Create-trip to first status ≤ 2 s (create already evaluates once).
- Poll `GET /trips/{id}` every 5 s while visible, pause when hidden (`refetchIntervalInBackground: false`), back off on errors.
- Optimistic UI on Stop watching. Never block the screen on a refetch.
- Format all times with `Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })`.
- Environment: `VITE_API_URL` is required at build; the build **fails** if missing (`scripts/sync-api-url.ts` reads it from the stack output).

---

## 8. Infrastructure (services/backend/template.yaml)

Use `AWS::Serverless-2016-10-31`. Resources: `FogTable` (PAY_PER_REQUEST, TTL on `ttl`, GSI1), `HttpApi` (CORS: origins `*`, methods GET/POST/DELETE/OPTIONS, headers `content-type`; throttling), `ApiFunction`, `CheckerFunction` (Schedule `rate(1 minute)`, reserved concurrency 1), a warm-up Schedule event on `ApiFunction` (`rate(5 minutes)`, input `{"warmup":true}` and the handler returns immediately on it), `AlertTopic` (SNS), outputs `ApiUrl`, `TableName`, `TopicArn`.
Policies: `DynamoDBCrudPolicy` on the table; `SNSPublishMessagePolicy`; plus a scoped `sns:Subscribe` on the topic for `ApiFunction`. Tags: `project: fog-mode`.
`samconfig.toml`: stack `fog-mode`, region `ap-south-1`, `resolve_s3 = true`, `capabilities = "CAPABILITY_IAM"`, `confirm_changeset = false`.

Frontend hosting: **AWS Amplify Hosting, manual deploy** of the locally built `apps/web/dist` (no cloud build). `scripts/deploy-web.ts` builds with `VITE_API_URL` and uploads via the Amplify `create-deployment` / `start-deployment` flow (or the console zip upload the first time). SPA rewrite rule: `/<*>` → `/index.html` (200).

---

## 9. Quality gates

- `npm run verify` must pass: `vitest run` (core, backend), `tsc --noEmit` (all workspaces), `vite build`, `sam validate --lint`.
- Backend tests (add): `virtualClock` math; `toLeg` mapping; sim provider returns latest report ≤ now and creates staleness gaps; API validation rejects bad input; checker idempotency with a fake DB (second run with the same version does not re-notify); end-to-end scenario replay for `dense-fog` asserting the **sequence of states and exactly one notification per worsening**.
- `scripts/smoke.ts <API_URL>`: create trip, evaluate, get, delete; assert statuses; print latency per call. Run after **every** deploy. Target warm p95 < 300 ms.
- Frontend: Playwright smoke (create demo trip, status visible, refresh works) if time allows; otherwise manual checklist in README.

---

## 10. Milestones (each ends with `verify` green, a commit, and a deploy where noted)

| # | When (IST) | Goal | Done when |
|---|---|---|---|
| **M0** | Thu eve | Repo, workspaces, `.nvmrc`, core package with engine + tests copied in; CI-free `npm run verify` works | `verify` green on every teammate's machine |
| **M1** | Fri morning | **Hello deploy**: SAM stack with `api` (`GET /meta`) + DynamoDB + CORS; frontend shell deployed to Amplify calling `/meta` | Public URL shows data from AWS. *Do this before building features.* |
| **M2** | Fri midday | Backend core: `POST/GET/evaluate/DELETE`, DynamoDB, sim provider, virtual clock, scenarios | `smoke.ts` passes against the deployed API |
| **M3** | Fri evening | Checker + EventBridge + events + SNS email + conditional writes | `dense-fog` replays and produces exactly the expected transitions and one alert each |
| **M4** | Fri night to Sat morning | Frontend: create flow + Live trip screen (StatusHero, FogTimeline, FreshnessChips, Alternatives, EventLog) | The demo trip is watchable end to end on the deployed URL |
| **M5** | Sat midday | Scenario Lab, light/dark, error/empty/closed states, motion, mobile polish, Lighthouse ≥ 90 | A stranger can use it without instructions |
| **M6** | Sat afternoon | Warm-up, README, architecture diagram, **record video** (script in `PREMORTEM.md` §5) | Video under 3:00 uploaded |
| **M7** | Sat night to Sun | Fix, re-record if needed, student verification confirmed, repo public, submit by **Sun 18:00** | Submission confirmation received |

**Freeze rule:** after M5, no new features, only fixes. Stretch ideas (Telegram bot, live data provider, map view) stay parked until M7 is done.

---

## 11. Commands

```bash
npm install                     # root, installs all workspaces
npm run test                    # vitest (core + backend)
npm run typecheck
npm run dev:web                 # Vite dev server (uses VITE_API_URL or a local mock)
npm run verify                  # test + typecheck + build + sam validate --lint
npm run deploy:api              # cd services/backend && sam build && sam deploy
npm run sync:api-url            # writes apps/web/.env.production from stack outputs
npm run deploy:web              # build web then upload to Amplify
npm run smoke -- <API_URL>      # post-deploy checks with latency
```
Prereqs per machine: Node 22, AWS CLI configured for `ap-south-1`, SAM CLI. No Docker.

---

## 12. Definition of done (submission)

- Deployed frontend URL + API, `smoke` green.
- `dense-fog` demo plays end to end: SAFE → WATCH → AT_RISK with widening band, one alert, alternatives listed.
- Scenario Lab works offline.
- README: problem, who it's for, how it works (the model in plain language), architecture diagram, AWS services used and why, how to run locally, **limitations** (simulated feed, uncalibrated parameters, independence assumption), future work.
- 3-minute video, public repo, student verification complete for every teammate.
