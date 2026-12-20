# Fog Mode: today (Sun 20 Dec), re-planned from where the project actually is

Replaces the timeline and the engine-selection prompt in SUNDAY_PLAN.md. Its audit prompt, README/writeup prompt and submission checklist still apply. `LIVE_RAILCORE.md` is still the field-mapping reference.

## 1. Where things stand (from what you told me; I cannot see your repo)

| Item | State |
|---|---|
| Local demo (branch `local-aws-mode`) | Built; part 1 + part 2 of the video recorded with it. Simulator + v1 engine + SAM CLI + LocalStack |
| `main` (cloud code) | **Never deployed.** The SAM template has never run against real AWS, so its health is unknown |
| Engine v2 | Added to `packages/core` on 19 Dec by your friend (core module only, tests pass on their machine, not wired anywhere). **I don't know which branch it is on** |
| Live feed | **Not integrated.** What exists: a working RailCore key, 3 real samples, the field mapping, a prompt |
| README, writeup, student verification, repo visibility | Unknown to me: check |

Decision: **cloud deploy becomes optional.** Judges score local and deployed the same, the video already shows AWS tools, and deployment is the riskiest unknown. Only do it with a second person, with a hard stop at 13:00.

## 2. Can we fetch less from RailCore? (checked in their OpenAPI spec)

- **Per-train `/live`:** no field filter. Its only parameters are `date`, `from`, `to`, `max_age` (0 to 10 s). It always returns all stations (about 130 KB). **One call = one request of your quota whatever its size**, so size does not cost quota. Slim it **on our side**: keep a record of about 1 KB (the transfer-station entry, the last `reported` station, a few top-level fields) and throw the rest away immediately. Never cache, store, log or send the raw body.
- **Live station board** `GET /v1/stations/{code}/live?window_hours=4|8`: a compact list of the trains at one station, from 2 h back to 4 or 8 h ahead. Per train: scheduled and estimated arrival and departure, delay minutes, `timing_basis` (`live` or `scheduled`), `last_reported_at`, platform, `cancellation`, `status`. **One request covers every train at Kanpur**, so it is the right source for "next trains you could take". Limits: only 8 h ahead, and its delays are RailCore's projection at that station, not a reported delay at an upstream station, so the v2 engine should **not** use it as input. We use it for the alternatives list only.
- **Quota maths:** 100 requests a day. Two legs per refresh. Use an adaptive refresh (60 min when the event is more than 6 h away, 15 min within 6 h, 5 min within 1 h), a shared cache per (train, run date), and a daily cap of 80.

## 3. The new mode

Same app, same deployment, a per-trip choice on the create screen:

| | Simulated demo (default) | Live trains (beta) |
|---|---|---|
| Data | scenarios | RailCore, unofficial |
| Engine | v1 (unchanged) | v2 (fitted on real winters) |
| Fog slider | works | disabled (v2 ignores fog) |

The default stays Simulated, so your video and demo are unaffected. Work happens on a new branch `live-mode` created from the branch that has your local demo.

## 4. Step 0 (15 minutes): get the facts

In Command Prompt, in the repo:
```
git branch -a
git status
git log --oneline -12
dir packages\core\src
npm run verify
```
- `engineV2.ts` and `paramsV2.json` must be in `packages\core\src`. If not, get them from your friend's branch (`git checkout <their-branch> -- packages/core/src/engineV2.ts packages/core/src/paramsV2.json packages/core/src/engineV2.test.ts`) or from the files they sent.
- If `npm run verify` is not green, fix that first.
- Then: `git checkout local-aws-mode`, `git checkout -b live-mode`.
- Copy `LIVE_RAILCORE.md`, `ENGINE_V2.pdf` and `TODAY.md` into a `docs\` folder in the repo and commit them, so the agent can read them.
- Get the Kanpur board sample and pick your real demo trains from it:
  ```
  set "KEY=your_key"
  curl.exe -H "X-RailCore-Key: %KEY%" "https://ir.railcore.tech/v1/stations/CNB/live?window_hours=8" -o fixtures\raw\sample_board_cnb.json
  ```
  Attach it here if you want me to pick a good Train 1 and Train 2 pair with you.
- Paste the output of `git branch -a`, `git log --oneline -12` and whether `verify` passed, and I will adjust the plan.

## 5. Timeline (IST)

| Time | Task |
|---|---|
| 10:05 to 10:30 | Step 0 |
| 10:30 to 12:30 | **Prompt L1**: live provider |
| 12:30 to 14:00 | **Prompt L2**: live mode (engine v2 + UI). Your friend settles the departure-drift question by 12:00 |
| 14:00 | **Go or no-go**: a real live trip works end to end and `verify` is green. If not, leave it off and ship the simulator version |
| 14:00 to 15:00 | **Prompt L3**: alternatives from the station board (only if L2 was done by 13:30; otherwise skip) |
| 15:00 to 16:30 | Re-record the changed video parts, redo the voiceover (`make_voice.py`), upload, test in an incognito window. README and writeup (prompt in SUNDAY_PLAN.md) in parallel |
| 16:30 to 17:15 | Audit prompt (SUNDAY_PLAN.md) on a fresh clone |
| 17:30 | Submit |

If L1 is not working by 12:30, drop live mode and spend the time on docs and a clean video.

## Prompt L1: live provider

```text
Read AGENTS.md, PREMORTEM.md, LOCAL_MODE.md, docs/LIVE_RAILCORE.md and docs/ENGINE_V2.pdf sections 11 and 12. engine.ts, engineV2.ts and their tests are FROZEN. Work on branch live-mode.

Implement the prompt in docs/LIVE_RAILCORE.md (section "Prompt for Antigravity") with these changes and additions:

1. SLIM RECORD. Define type LiveLegRecord (about 1 KB when serialised) holding ONLY: train, runStartDate, fetchedAt, status, cancellation { status, fully_cancelled }, transfer { station_code, sequence, day, scheduled_arrival, scheduled_departure, actual_arrival, actual_departure, has_arrived, has_departed, is_stopping, is_diverted, platform_number }, reported { station_code, sequence, delayMin, observedAt } or none, top { delay_minutes, last_reported_at, freshness_state, confidence, status_text, current_station_code }. Parse the raw response into this record IMMEDIATELY. Only the record is cached, stored in DynamoDB, passed around, returned by the API or logged. Never keep, store, return or log the raw body. Add a test that the 247-station sample fixture produces a record under 2 KB.
2. Call GET /v1/trains/{train}/live?date={runStartDate} (do not use max_age). One request per train per refresh.
3. Adaptive refresh: the cache lifetime per (train, runStartDate) depends on time to the transfer-station event: more than 6 h: 60 min; 1 to 6 h: 15 min; under 1 h: 5 min. A "Refresh now" button may bypass the cache at most once per 2 minutes per trip. Shared cache across trips. Daily cap 80 calls then no live calls (show "live quota reached today").
4. Mode name in the code and UI: "Live trains (beta)". The default mode stays the simulator.
5. Everything else from LIVE_RAILCORE.md stays: the observation comes only from the last timing_basis === 'reported' station upstream of the transfer station, never from top-level values or estimated stations, the run-date correction using transfer.day, the NOT_ON_ROUTE validation at trip creation, the assumed on-time observation for the onward train when it has no report, and no silent fallback to simulated data.
6. Tests with SYNTHETIC trimmed fixtures as listed there. Run npm run verify and paste the output. If you cannot call the real API from your environment, say so; I will test on my laptop with fixtures/raw/ samples.
```

## Prompt L2: live mode (engine v2 + UI)

```text
Read AGENTS.md, docs/LIVE_RAILCORE.md and docs/ENGINE_V2.pdf. engine.ts, engineV2.ts and their tests are FROZEN. I approve the additive API fields below. Do this on branch live-mode after L1 passes verify.

GOAL: a per-trip mode. Simulated demo trips use v1 exactly as today (the dense-fog replay test must pass UNCHANGED). Live trips use v2.

1. Trip field dataSource 'sim' | 'live' and engine 'v1' | 'v2' (sim -> v1, live -> v2). Env FOG_PROVIDER=sim|live (default sim) controls whether Live is offered; RISK_ENGINE_LIVE=v2|v1 is a kill switch.
2. Checker and POST /evaluate choose assess or assessV2 by trip.engine. advance() unchanged. The leg's chain comes from the live provider.
3. Create screen: a mode switch "Simulated demo | Live trains (beta)". Live is shown only if /meta reports it enabled. Live asks for: both train numbers, the transfer station (default Kanpur Central CNB), the date each train leaves its ORIGIN, transfer minutes. Validate with the provider (NOT_ON_ROUTE, run date) and show friendly errors.
4. Trip screen for live trips: per-train badge "Live · last report 14 min ago at Bina" (from the record), "No live report yet" when none, "Assumed on time (no live report)" for the onward train; fog slider disabled with the note "Fog density is not used by the fitted model"; a badge "Outside the fitted corridor: less reliable" when the transfer station is not CNB; an expandable "How we estimated this" panel (model, paramsVersion, paramSourceA/B, reasons); every probability labelled "estimate"; footer "Train data from RailCore (unofficial). May be delayed or wrong. Not for safety-critical decisions."
5. API: additive fields only (dataSource, engine, model, paramsVersion, paramSourceA, paramSourceB, per-leg source summary). Alternatives for live trips: hide the panel with "Alternatives for live trips are coming" until L3 exists.
6. Scenario Lab unchanged (v1).
7. Tests: sim replay unchanged; a live-trip replay from synthetic fixtures; a live trip with no data is never SAFE; mode switch hidden when live is disabled.
8. npm run verify, paste output, list what you could not test.
```

## Prompt L3: alternatives from the station board (stretch)

```text
Read docs/LIVE_RAILCORE.md and fixtures/raw/sample_board_cnb.json (real response) and the RailCore spec fixtures/raw/railcore.yaml, section GET /stations/{station_code}/live. Engine files are FROZEN. Work on live-mode after L2 passes verify.

1. Provider railcoreBoard.ts: GET /v1/stations/{code}/live?window_hours=8. Parse immediately into a slim list of { train_number, train_name, scheduled_departure, estimated_departure, departure_delay_minutes, timing_basis, last_reported_at, platform_number, status, cancelled, destination_station_name }. Never keep or log the raw body. Cache 10 minutes, shared across all trips at that station. Counts toward the daily cap.
2. For live trips with an arrival within 8 h: list the next 3 trains (excluding cancelled and the user's own Train 2) whose estimated_departure is at least the predicted arrival plus transfer time. Show RailCore's estimated departure, delay, platform and "last update N min ago". Label them "RailCore estimate". Do NOT show a catch probability (the board's delay is a projection, not a report). If the arrival is more than 8 h away: "Alternatives appear within 8 hours of arrival".
3. Tests with synthetic fixtures (cancelled, missing fields, none catchable). npm run verify. Report what you could not test.
```

## After the prompts
- Test live mode **on your laptop** with two real trains from the board (arrival and onward at Kanpur). The agent cannot reach RailCore from its environment.
- Do not commit `.env`, `fixtures/raw/` or any raw RailCore response. Only synthetic fixtures go in git.
- Use the audit and README/writeup prompts from `SUNDAY_PLAN.md`.
