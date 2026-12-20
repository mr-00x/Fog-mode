# Fog Mode: RailCore live provider (built from two real responses)

Replaces the generic prompt in LIVE_PROVIDER.md. Field names below come from two real samples of train 12723 (one not started, one running). Nothing here is guessed, except where marked UNVERIFIED.

## What the real responses show

| Fact | Where | Consequence |
|---|---|---|
| Envelope `{ success, data, meta }`; `data.status` was `NOT_STARTED` and `RUNNING` | top level | Other status values exist but are unseen: handle unknown values safely |
| `data.stations[]`: 247 entries for one train, about 130 KB per response | list | Parse on the server, keep only what we need, never send or log the raw body |
| Per station: `station_code`, `sequence`, `day`, `scheduled_arrival`, `scheduled_departure`, `eta`, `etd`, `delay_arrival_minutes`, `delay_departure_minutes`, `has_arrived`, `has_departed`, `actual_arrival`, `actual_departure`, `last_reported_at`, `is_stopping`, `is_diverted`, `platform_number`, `timing_basis` | station | Everything we need is on the transfer station entry |
| `timing_basis` is `reported`, `predicted` or `estimated`. In the running sample only **8 of 168 passed stations were `reported`**; the other 157 are back-filled estimates with no actual times | station | **Only `reported` stations are real observations** |
| Back-filled data can be wrong: the origin showed a delay of -15 min, but the train actually started 44 min late (`started_at`) | station vs `started_at` | Never use `estimated` stations as an observation |
| Reports are sparse: the last `reported` station before the latest was Nagpur at 16:08, a 7.5 h gap, then Bina at 23:36 (delay went 43 -> 6 min) | station list | Real staleness is large: this is exactly the "patchy updates" problem |
| Top level has `delay_minutes`, `last_reported_at` and `freshness { state, age_seconds }`. The top-level time was 3 s old while the last station report was 23:36:01 | top level | UNVERIFIED whether top-level values come from GPS pings. Don't use them as the observation. Show them in the UI only |
| `cancellation { status, fully_cancelled }`, per station `is_stopping`, `is_diverted` | top / station | Map to the engine's disruptions only when explicit |
| Passing station Bina: arrival 23:21, departure 23:36 on a non-stopping station | station | Data can be inconsistent: parse defensively |

v2 alignment: the v2 model was fitted on rows where a station report existed (`reported == 1`) and measured time from that report to Kanpur. The last `reported` station is therefore the right input for v2.

## Kanpur sample (train 12301, checked)
- CNB is in `stations`: `scheduled_arrival` 04:45 on 20 Dec, `day: 2`, `is_stopping: true`, platform 1, RailCore's own estimate +13 min. The run date is 19 Dec, so the "run start date = transfer date - (day - 1)" rule is confirmed.
- Only 5 of 127 passed stations were `reported` (last one Sasaram, 23:35, +11 min).
- Run through our engines with that real observation: v2 had no fitted history for the route (`SEB>CNB`), so it used global parameters. It predicted +28 min at Kanpur with a spread of about ±45 min; v1's spread was about ±19.
- **Problem found:** v2's "no live report" prior (97 min late, ±165 min) was designed for the arriving train. If the **onward train has no report** (typical: it has not started or originates at Kanpur), the combined uncertainty becomes about ±171 min and every connection scores about 0.7 to 0.9 whatever the slack (05:10 departure with 10 min transfer: 0.69; 07:30 departure: 0.90). With an on-time report for the onward train, v2 gave a sensible 0.87 SAFE for a 06:00 departure. So the onward train needs an assumed observation (rule added to the prompt below). Ask your friend to confirm this choice, since it is their model.
- Tested the assumed observation (onward train on time, 31 min old) against that real Train 1: 05:10 departure -> AT_RISK 0.56; 05:30 -> WATCH 0.71; 06:00 -> WATCH 0.87; 06:30 -> WATCH 0.96; 07:30 -> SAFE 1.00. It now discriminates, and the blind-data rule keeps it from saying SAFE unless P >= 0.98.
- **Open question for your friend (model owner):** v2 applies the arrival drift to departures too, so an on-time onward train is predicted to leave 22 to 38 min late. That makes tight connections look better than they are (optimistic is the dangerous direction for this product). The PDF lists "departure leg uses the arrival fit" as an assumption. A departure-specific rule (for example no drift for Train 2) would be safer. Until that is settled, show Train 2 probabilities as an estimate, and keep v1 or the simulator as the fallback at the 2 PM go or no-go.

## Still to check (2 minutes)
1. The same running train again **between two reported stations** (for example around 00:30, between Bina and Jhansi). Compare top-level `delay_minutes` with the last reported station's delay. If it changes, the top level is interpolated; if not, it comes from the last station.

## Prompt for Antigravity

```text
Read AGENTS.md, PREMORTEM.md, LOCAL_MODE.md and LIVE_RAILCORE.md. engine.ts, engineV2.ts and their tests are FROZEN. Use fixtures/raw/sample.json (not started), fixtures/raw/sample_running.json (running) and fixtures/raw/railcore.yaml as the ONLY sources for field names. Do not invent fields. If something is unclear, stop and ask.

GOAL: an optional LIVE provider for RailCore behind the existing provider interface. The simulator stays the default.

1. services/backend/src/provider/railcore.ts
   - GET https://ir.railcore.tech/v1/trains/{train}/live?date={runStartDate}, header X-RailCore-Key from env RAILCORE_API_KEY (never log it). Response is { success, data, meta }.
   - Pure parser parseRailcoreLive(raw, { transferStation, role: 'arrival' | 'departure', fetchedAt }) returning { leg, debug } or undefined:
     * success !== true or no data: undefined. Never throw on missing or null fields.
     * transfer = data.stations.find(s => s.station_code === transferStation). If missing: return a typed error NOT_ON_ROUTE (the API layer rejects the trip at creation with a clear message).
     * leg.scheduled = Date.parse(role === 'arrival' ? transfer.scheduled_arrival : transfer.scheduled_departure). Strings carry +05:30, so Date.parse is correct.
     * leg.actual: role arrival and transfer.has_arrived and transfer.actual_arrival: Date.parse(actual_arrival). Role departure and has_departed and actual_departure: Date.parse(actual_departure). Otherwise unset.
     * leg.disruption: data.cancellation.fully_cancelled === true: CANCELLED. transfer.is_stopping === false: SKIPS_STATION. Any other non-NOT_CANCELLED cancellation.status: do NOT guess; put it in debug and a reason.
     * OBSERVATION: choose the station with the highest sequence below transfer.sequence whose timing_basis === 'reported'. leg.delayMin = that station's has_departed ? delay_departure_minutes : delay_arrival_minutes (use the other if null). leg.observedAt = Date.parse(last_reported_at ?? actual_departure ?? actual_arrival). leg.chain = chainKey(thatStationCode, transferStation) from @fog/core. If there is no such station (not started, or no reports), leave delayMin and observedAt unset so the engine treats the leg as no data. EXCEPTION for role 'departure' (the onward train) only: when there is no reported station, return an ASSUMED observation instead: delayMin 0 and observedAt = fetchedAt minus 31 minutes (constant ASSUMED_AGE_MIN = 31, so the engine classes it 'blind' and can only call SAFE at P >= 0.98), with debug.assumed = true and the reason "No live report for Train 2: assuming it runs on time (low confidence)". Do not do this for role 'arrival': the arriving train keeps the engine's no-data behaviour.
     * NEVER use as the observation: top-level delay_minutes or last_reported_at, or any station whose timing_basis is 'estimated' or 'predicted'. Put them in debug for display only ({ topDelayMin, topLastReportedAt, freshnessState, confidence, status, statusText }).
   - Parse on the server only. Store/cache only the small result (under 2 KB per leg). Never return or log the raw body.
2. Run date: the trip stores the date the train leaves its ORIGIN. If transfer.day > 1 and the scheduled date of the transfer entry does not match the trip date, refetch ONCE with date = tripDate - (transfer.day - 1) and validate. Surface a clear error if the date does not match any run.
3. Limits: cache per (train, runStartDate) for 10 minutes; one request at a time; 4 s timeout; at most 1 retry; breaker after 3 failures for 5 minutes; daily counter that stops live calls at 80 and returns undefined; env FOG_PROVIDER = sim | live (default sim).
4. A trip has dataSource 'sim' | 'live'. A live trip NEVER falls back to simulated data: if the provider returns undefined, the leg has no observation, the UI says "Live feed unavailable for Train N" with Retry and "Switch to simulator demo".
5. API: additive fields only: dataSource, per-leg source { observedAt, ageMin, station (the reported station), estimated: false }, debug summary. UI badge per train: "Live · last report 14 min ago at Bina" or "Simulated". If no reported station: "No live report yet (train not started / no reports)". Footer: "Train data from RailCore (unofficial). May be delayed or wrong. Not for safety-critical decisions."
6. Tests with SYNTHETIC fixtures (trimmed, invented values) shaped like the real samples: running with reported stations; not started; no reported stations; back-filled estimated station with a misleading delay is ignored; cancelled; is_stopping false at transfer; transfer not on route; overnight run date correction; null fields; malformed body; cache hit; breaker; daily cap; a live trip never falls back to simulator.
7. README section "Live data (optional)". No raw responses or keys in git. Run npm run verify and paste the output. If you cannot call the real API from your environment, say so; I will test on my laptop.
```

After this works, use the "per-trip engine selection" prompt (live trips use v2 and the `chain` set above).
