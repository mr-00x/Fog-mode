# Fog Mode: Pre-mortem

Assume it is Sunday 11:30 PM and we lost. This file lists why, so we prevent it now. Each row has a **prevention** (do it) and a **fallback** (if it still happens).

Judging reminder: *one feature that works beats five that almost do*, and **the 3-minute video is all the judges see**.

---

## 0. The five things that most likely sink us

1. **Deploy not working until Saturday night.** Fix: deploy a "hello" stack in the first 2 hours of Friday, then redeploy at every milestone.
2. **Demo depends on live data or a 1-minute scheduler.** Fix: simulator with a virtual clock and a manual "evaluate now" button. The demo never waits.
3. **Vibe-coding agent quietly breaks the risk engine.** Fix: engine is frozen, tests gate every change.
4. **Video recorded last-minute.** Fix: script written Friday, recorded Saturday, re-recorded only if time remains.
5. **Student verification or submission-form problems.** Fix: verify today, submit by Sunday 6 PM, not midnight.

---

## 1. Logic and model risks

| # | Failure | Early warning | Prevention | Fallback |
|---|---|---|---|---|
| L1 | Alerts flap (SAFE↔WATCH every minute) and spam the user | Event log shows many transitions | Hysteresis in `advance()`: worsen immediately, improve only with margin and 2 consecutive confirmations. Covered by the flapping test. | Raise `upgradeStreak` to 3 |
| L2 | Silent feed treated as "no delay" and reports SAFE | A train shows no updates for 30+ min | Staleness widens sigma; `blind`/`none` data can only be SAFE if P ≥ 0.98. UI always shows "last heard X min ago". | Show an explicit "We can't see this train" banner |
| L3 | Delay reported at an earlier station is used as if it applied at the transfer station | Predicted arrival earlier than reality | Engine adds drift per minute still to run and widens sigma with distance (`horizonCoef`) | Increase `fog` multiplier |
| L4 | Train 2 "departs early" because of a negative delay | Predicted departure before schedule | Floored at 0 in the engine (tested) | n/a |
| L5 | Prediction lands in the past when a train is overdue | Negative waits in UI | Clamped to `now` (tested) | n/a |
| L6 | Overnight trains break date math | Arrival "before" departure by 24h | `istToEpoch(date, hhmm, dayOffset)`; all times stored as epoch ms UTC; format as IST only at the UI edge | Restrict demo to same-day trips |
| L7 | Transfer time is fixed but platform changes vary | Users miss despite "SAFE" | `transferMin` is user-adjustable with presets (Same platform 5, Cross-platform 10, Big station 20) and per-station defaults in the timetable | Add a "+5 min buffer" toggle |
| L8 | Model is uncalibrated and we imply false precision | A judge asks "how accurate is P?" | Be honest: P is a calibrated-in-spirit estimate. Parameters are in one `Params` object. State "calibrate on historical delays" as the next step. Never claim measured accuracy. | Show P as bands (Safe/Watch/At risk), not decimals, in the main UI |
| L9 | Independence assumption: both trains delayed by the same fog | Joint failures understated | Documented limitation. `fog` multiplier widens both. | Mention in writeup as a known limit |
| L10 | Alternatives suggested that are cancelled or already gone | Recommends a departed train | `rankAlternatives` skips disrupted candidates and requires P ≥ 0.6 | Show "no safe alternative found, ask station staff" |
| L11 | Duplicate alerts from overlapping checker runs | Two emails for one transition | Checker `reservedConcurrency: 1` plus conditional write on `version` | Dedup key = `tripId#state` |

---

## 2. Data risks

| # | Failure | Prevention | Fallback |
|---|---|---|---|
| D1 | No reliable free live train API in India. Unofficial APIs are flaky and may breach ToS. | Provider interface (`getObservation(train, station, now)`). **Simulator is the default.** Live provider is a stretch and optional. | Be upfront in the video: "simulated feed, real engine" |
| D2 | Seed timetable looks fake or wrong to a judge who knows the route | Label it "Sample timetable". Use a plausible fog-belt corridor (e.g. New Delhi → Kanpur → Lucknow). Never claim real-time accuracy. | Let the user type their own train numbers and times |
| D3 | Simulator scenarios feel scripted | Scenarios include feed gaps, a false recovery, and a late cancellation. That is exactly the "patchy data" hard part. | Add the Scenario Lab sliders so judges see it respond |
| D4 | Virtual clock bugs (speed, anchor) | Virtual now = `simStart + (realNow − createdAt) × speed`, computed in one function with a unit test | Use `speed = 1` and the manual evaluate endpoint |

---

## 3. Latency risks

| # | Failure | Prevention |
|---|---|---|
| P1 | Lambda cold start of 1.5 s+ on the first call (and the first call is in the video) | esbuild bundle + minify, arm64, 512 MB, AWS SDK v3 marked external (runtime provides it), clients created outside the handler, `api` function warmed by an EventBridge rule every 5 min. **Do a manual warm-up call right before recording.** |
| P2 | Frontend feels slow | Static SPA (Vite + React), no SSR. Route-split the Scenario Lab. Self-hosted fonts. Skeletons first. Target < 200 KB gzip initial JS. |
| P3 | Slow API from India | Region `ap-south-1` (Mumbai) for everything |
| P4 | UI waits for the 1-minute scheduler | The UI calls `POST /trips/{id}/evaluate` after create and on a "Refresh now" button, and polls `GET` every 5 s |
| P5 | DynamoDB scan in the checker slows as trips grow | GSI query on `ACTIVE`, not a scan. Cap active trips at 200 for the demo. |
| P6 | Checker takes longer than 1 minute | Timeout 50 s, process trips with `Promise.allSettled` in chunks of 20, one bad trip never fails the batch |

---

## 4. Build and deployment risks

| # | Failure | Early warning | Prevention | Fallback |
|---|---|---|---|---|
| B1 | AWS account creation needs a payment card even though Builder Center doesn't | A teammate has no card | Decide **today** who owns the AWS account. Set a budget alarm at $5. | Free 8-hour sandboxes from Builder Center; LocalStack + SAM local counts as "AWS open source" |
| B2 | `sam build` needs Docker | "Docker not found" | Use esbuild via `Metadata: BuildMethod: esbuild`, never `--use-container` | `npm run build` + zip manually |
| B3 | Stack stuck in `ROLLBACK_COMPLETE` | `sam deploy` says stack exists in failed state | Read the first failed event, delete the stack, redeploy. Never keep patching a rolled-back stack. | Rename stack |
| B4 | IAM permission errors | `AccessDenied` in CloudFormation events | Use `Policies:` SAM shorthand (`DynamoDBCrudPolicy`, `SNSPublishMessagePolicy`, plus a scoped `sns:Subscribe`) and deploy with `--capabilities CAPABILITY_IAM` | Temporarily widen, then tighten |
| B5 | CORS errors in the browser | "blocked by CORS policy" in console | `CorsConfiguration` on the HTTP API, tested from the deployed frontend, not only localhost | Use `*` origins (no credentials are used) |
| B6 | Frontend points at the wrong API URL | 404 or HTML returned for API calls | `VITE_API_URL` read from the SAM stack output by a script; build fails if it is missing | Hardcode after first deploy |
| B7 | Amplify cloud build is slow or fails | Build queue, Node version mismatch | **Build locally, deploy the `dist` zip to Amplify (manual deploy).** No cloud build in the critical path. | S3 + CloudFront, or Vercel/Netlify just for the frontend (say so honestly) |
| B8 | Node version mismatch between teammates and Lambda | Works on one laptop only | `.nvmrc` = 22, `engines` in package.json, Lambda runtime `nodejs22.x` (fallback `nodejs20.x`) | Pin to 20 everywhere |
| B9 | Windows path or line-ending issues | Scripts fail for one teammate | Scripts are Node (`tsx`), not bash, where possible. `.gitattributes` with `* text=auto eol=lf`. | Use WSL |
| B10 | New account service quotas / not-yet-active services | Throttling errors | Stay within Lambda, API GW, DynamoDB, SNS, EventBridge, Amplify. These are all basic. | Retry after 10 min |
| B11 | SNS email needs confirmation, so the demo email never arrives | No alert in the inbox | Subscribe and **confirm demo emails today**. Per-trip subscriptions use a filter policy on `tripId`. In-app alerts are the primary channel and email is a bonus. | Show the in-app alert and SNS delivery log |
| B12 | SMS to Indian numbers | DLT registration is required and impossible in 4 days | Do not build SMS. Use in-app plus email (optional Telegram bot stretch). | n/a |
| B13 | Secrets committed to git | `.env` in a diff | `.gitignore`, no secrets are needed (no live API). Run `git secrets`-style grep before pushing. | Rotate keys |
| B14 | Cost surprise | Credits dropping | Everything is on-demand and in free tier. Checker is 43k invocations per month. Budget alarm. | `sam delete` after judging, but only after the results |

---

## 5. Demo and video risks

| # | Failure | Prevention |
|---|---|---|
| V1 | Over 3 minutes | Script to 2:40. Practice with a timer. |
| V2 | Live demo fails while recording | Record against the deployed app after a warm-up. Keep a local-mode backup recording. |
| V3 | Judges don't see where AWS fits | One slide or overlay of the architecture and name the services aloud: Amplify, API Gateway, Lambda, DynamoDB, EventBridge, SNS |
| V4 | Judges don't understand the hard part | Show the **same trip, same delay, two data qualities**: fresh feed gives WATCH, stale feed gives AT_RISK with a wider fog band. This is the one money shot. |
| V5 | Video says "simulated" too quietly, or hides it | Say it once, plainly: "Train feed is simulated; the engine is real and swaps to a live source." Honesty beats a caught bluff. |

**Video script (2:40)**
- 0:00 Hook: foggy platform, two-train trip, first train is late. Who is this for.
- 0:20 Enter a trip (use the preset), see SAFE.
- 0:50 Fog scenario plays: delay grows, feed goes quiet. Status moves to WATCH, then AT_RISK. Show the fog band widening and "last heard 22 min ago".
- 1:30 Alert fires once, with reasons and the next services you could take.
- 1:55 Scenario Lab: drag the staleness slider, show P and status react.
- 2:15 Architecture and AWS services. One honest line on the simulator and limits.
- 2:35 Close.

---

## 6. Vibe-coding (Antigravity) risks

| # | Failure | Prevention |
|---|---|---|
| A1 | Agent "improves" the engine and breaks its guarantees | `packages/core/src/engine.ts` and its tests are **frozen**. The agent may only add new tests. Any change needs a human and a green test run. |
| A2 | Hallucinated AWS APIs or SAM properties | Run `sam validate --lint` after every template edit. Prefer SAM shorthand. Use AWS docs MCP if available. |
| A3 | Huge unreviewable diffs | One milestone at a time, commit after each green check, small PRs per teammate |
| A4 | Agent invents a different data model | `AGENTS.md` defines the single table design and API. Types live in `packages/core`. |
| A5 | Agent runs destructive commands (`sam delete`, `rm -rf`, force push) | Listed under "Ask first" in `AGENTS.md` |
| A6 | Two agents edit the same files | Directory ownership per teammate (see AGENTS.md §3) |
| A7 | UI looks generic | Fixed design tokens and component list in `AGENTS.md`, plus the shadcn MCP for real components |
| A8 | "It works on my machine" | `npm run verify` = test + typecheck + build + `sam validate`. Must be green before every push. |

---

## 7. Team and submission risks

| # | Failure | Prevention |
|---|---|---|
| T1 | Nobody owns the video/README/writeup | Name an owner today |
| T2 | Student verification not done, or fails | Everyone verifies **today**. SheerID support and contact@wemakedevs.org are the fallbacks. |
| T3 | Repo private or missing README at submission | Make the repo public Saturday. README has what/why/architecture/run/demo link/limitations. |
| T4 | Form closes at midnight IST and the site is slow | Submit by **Sunday 6 PM**. Edit afterwards if allowed. |
| T5 | Scope creep (Telegram, maps, auth, live API) | Stretch list is frozen until M5 is done and recorded |

---

## 8. Cut line (what we drop first when time runs short)

Drop in this order: Telegram, live provider, Scenario Lab polish, email alerts, animations.
**Never drop:** engine, trip creation, live status page with fog band and staleness, simulator scenarios, alert event, alternatives, deployed link, video.
