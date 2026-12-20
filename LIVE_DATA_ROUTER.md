# Live data router: how to use it

One question, several data sources, one answer format.

You ask where train X is, relative to station S. The router asks its sources in order: RailRadar, then RailCore, then an old timetable. The first source that answers wins. If a source fails, the next one is tried, and the shape of the response never changes.

> **Status (20 Dec 2026):**
>
> - Locally: `GET /dev/live/<train>` through `npm run dev:api`.
> - In AWS (branch `v2`): `GET /live/<train>` on the deployed API, same parameters except `sources`, same envelope. See "Running in AWS" below and `DEPLOY_AWS_PROMPT.md`.
> - The checker still uses the simulator for trips.

## 1. Setup (once)

1. **Keys.** Put them in `.env` at the repo root. The file is git-ignored; never commit keys or send them to the browser.

   ```
   RAILRADAR_API_KEY=...
   RAILCORE_API_KEY=...
   ```

   A missing key is not an error: that source is skipped.

2. **Timetable fallback.** Optional, but recommended.

   ```bash
   npm run timetable:index
   ```

   - It downloads datameet/railways (CC0, ~82 MB) into `research/data/datameet/` and builds `timetable_index.json` (18.5 MB). Both are git-ignored.
   - To use the index from another location, set `TIMETABLE_INDEX=<path>`.

3. **Start the local API.**

   ```bash
   npm run dev:api
   ```

   It listens on `http://127.0.0.1:8787`.

## 2. Call it

```
GET /dev/live/<train>?station=<CODE>&side=arrival|departure[&date=YYYY-MM-DD][&sources=a,b,c]
GET /dev/live-health
```

| Parameter | Required | Meaning |
|---|---|---|
| `train` | yes | Train number, e.g. `12004` |
| `station` | yes | Station code of the transfer station, e.g. `CNB` |
| `side` | yes | `arrival` for the feeder train (Train 1), `departure` for the onward train (Train 2). Default `arrival`. |
| `date` | no | The run's start date (IST). Used by RailCore and the timetable. RailRadar always returns the current run. |
| `sources` | no | Order to try, e.g. `railcore,railradar` or `datameet`. Default `railradar,railcore,datameet`. |

```bash
curl "http://127.0.0.1:8787/dev/live/12004?station=CNB&side=arrival"
curl "http://127.0.0.1:8787/dev/live/12003?station=CNB&side=departure"
curl "http://127.0.0.1:8787/dev/live/12004?station=CNB&side=arrival&sources=datameet"   # timetable only
curl "http://127.0.0.1:8787/dev/live-health"
```

`/dev/live-health` says which sources are usable right now (key present, not cooling down). It does not call them.

## 3. The response, always this shape

```jsonc
{
  "ok": true,                      // false only if no source could answer
  "query": { "train": "12004", "station": "CNB", "side": "arrival" },
  "source": "railradar",           // which source answered: railradar | railcore | datameet | null
  "live": true,                    // false = timetable only (no delays)
  "data": { ... },                 // see below; null when ok is false
  "quota": { "monthRemaining": 496, "minuteRemaining": 29 },  // from the source that answered
  "attempts": [                    // what each source did, in order
    { "source": "railradar", "outcome": "ok", "ms": 777 }
  ],
  "error": { "code": "...", "message": "..." }   // only when ok is false
}
```

`attempts[].outcome` is one of:

| Outcome | Meaning |
|---|---|
| `ok` | Answered |
| `cached` | Answered from the last 60 s |
| `failed` | Tried and failed. `error` (and `status` when there was one) says why. |
| `skipped` | Not configured, e.g. no key |
| `cooling-down` | Recently failed and is resting |

`data` has the same fields whichever source answered:

| Field | What it is |
|---|---|
| **`observation`** | **What the engine uses**, in exactly the simulator's shape: `{ delayMin?, observedAt?, actual?, disruption? }`, times in epoch ms UTC. `{}` means "no live report yet". |
| `scheduledAt` | Scheduled time at the station (arrival or departure, per `side`), epoch ms UTC. This is the engine's `scheduled`. |
| `readable` | The same times as IST text, for people. |
| `reportKind` | `gps` (RailRadar real-time fix), `feed` (RailCore live feed), `station` (last station with a real report), `none` |
| `reportStation` | Where the last report came from. Engine v2 uses it as the chain key `<reportStation>><station>`. |
| `providerForecast` | The source's own forecast for the station. **For display only.** The engine never uses it: forecasting is our job, and the two providers disagreed by 10 min on 20 Dec. |
| `stations` | Halts up to the station: `{ station, name, scheduled, actual, delayMin, kind: observed\|predicted\|none }` |
| `exceptions` / `warnings` | Cancellation or diversion notes from the source. Caveats such as "timetable only". |
| `trainStatus`, `trackingMode`, `runDate`, `trainName`, `provider` | As named |

Errors (`ok: false`):

| `error.code` | HTTP | When |
|---|---|---|
| `BAD_REQUEST` | 400 | Bad train, station, side, date or source name. No source is called. |
| `NOT_FOUND` | 404 | No source knows that train calling at that station. |
| `ALL_SOURCES_FAILED` | 502 | Every source was skipped, cooling down or failed. Read `attempts`. |

### What the three kinds of answer look like (real responses, 20 Dec 2026, trimmed)

**Normal:**

```json
{ "ok": true, "source": "railradar", "live": true,
  "data": { "observation": { "delayMin": 0, "observedAt": 1797739851000 }, "reportStation": "ETW",
            "readable": { "observedAt": "20 Dec, 09:40 IST", "scheduledAtTransfer": "20 Dec, 11:23 IST" } },
  "attempts": [ { "source": "railradar", "outcome": "ok", "ms": 777 } ] }
```

**Failover.** RailRadar refused the key, RailCore answered, and the shape is unchanged:

```json
{ "ok": true, "source": "railcore", "live": true,
  "data": { "observation": { "delayMin": 0, "observedAt": 1797739889000 } },
  "attempts": [ { "source": "railradar", "outcome": "failed", "status": 401, "error": "RailRadar 401: ... Invalid API Key" },
                { "source": "railcore", "outcome": "ok", "ms": 388 } ] }
```

**Timetable only.** Both live sources were down; the answer is the 2016 timetable:

```json
{ "ok": true, "source": "datameet", "live": false,
  "data": { "observation": {}, "readable": { "scheduledAtTransfer": "20 Dec, 11:20 IST" },
            "warnings": [ "Timetable only: no live report, so the engine treats this leg as \"no data\".",
                          "Times are from datameet/railways (CC0), 2016 snapshot and may be out of date." ] } }
```

Note the 11:20 in the timetable answer. The real timetable today says 11:23: that is how old the snapshot is.

## 4. How failover works

- **Order:** `railradar` → `railcore` → `datameet`, unless `sources=` says otherwise.
- **A source counts as failed when:**
  - it has no key (`skipped`);
  - it returns HTTP 4xx or 5xx;
  - it doesn't answer within 8 s;
  - the network fails;
  - or its data doesn't have that station on the train's route.
- **A train that hasn't started is a valid answer, not a failure.** The source answers with `observation: {}`. The router does not keep looking, because the other live source reads the same feed and would say the same.
- **Cooldowns** keep us from hammering a broken source and burning quota:
  - after a 401, 403 or 429 (bad key, plan or quota), the source is skipped for **10 minutes**;
  - after a timeout, network error or 5xx, it is skipped for **1 minute**.
- **Cache:** one upstream answer is reused for **60 s** per source and train (and date). Arrival and departure lookups for the same train share it, and `outcome` says `cached`.
- **Restarting the server** clears the cache and the cooldowns.

## 5. Use it from code

```ts
import { createLiveRouter } from '../services/backend/src/provider/liveRouter';
import { toLeg } from '../services/backend/src/provider/types';
import { assess, DEFAULT_PARAMS } from '@fog/core';

const router = createLiveRouter(); // reads keys from process.env; optional: { order, timeoutMs, cacheMs, ... }

const a = await router.lookup({ train: '12004', station: 'CNB', side: 'arrival' });
const b = await router.lookup({ train: '12003', station: 'CNB', side: 'departure' });

if (a.ok && b.ok && a.data?.scheduledAt && b.data?.scheduledAt) {
  const legA = toLeg(a.data.scheduledAt, a.data.observation);
  const legB = toLeg(b.data.scheduledAt, b.data.observation);
  const result = assess(legA, legB, 10, Date.now(), DEFAULT_PARAMS);
}
```

`router.health()` returns the same list as `/dev/live-health`.

To add a source, implement `LiveSource` in `liveRouter.ts`:

1. Give it a `name`, a `live` flag, `unavailable()`, `fetch()`, `map()` (returning the `LiveObservation` shape) and `cacheKey()`.
2. Add it to `defaultSources()` and `DEFAULT_ORDER`.
3. Add a mapping test with a synthetic fixture, as in `railradar.test.ts` and `railcoreLive.test.ts`.

## 6. Sources: what works (checked 20 Dec 2026)

| Source | In router | Status | Limits and rules |
|---|---|---|---|
| **RailRadar** API | 1st | ✅ Working | Free: 500 calls/month, 30/min, non-commercial. No bulk redistribution. Written permission needed before storing data for training. |
| **RailCore** API | 2nd | ✅ Working | Free: 500/month, 100/day, 60/min, "evaluation and personal projects only"; paid from ₹699/month. Read their Developer API Terms before storing data. |
| **datameet/railways** | 3rd | ✅ Working (timetable only) | CC0. 2016 snapshot: scheduled times only, no delays, may be out of date. |
| RailKit API | – | ❌ 403 | The free key only works through their signed SDK; plain REST needs a paid plan. Terms forbid historical datasets. |
| RapidAPI | – | ❌ Not subscribed | The key is valid, but the two railway APIs we tried say "You are not subscribed to this API". Subscribe to one on rapidapi.com and tell us which, then it can be added. |
| Loko API | – | ⏸ Not tried | Their docs forbid server-side automation without approval; a partnership is needed. |
| trainspnrstatus.com | – | ❌ Not allowed | Terms: "any automated scraping, data extraction … without written consent is strictly prohibited". No scraper built. |
| runningstatus.in | – | ❌ Blocked | A Cloudflare bot check on every request. Getting past it would mean circumventing their access control. |
| etrain.info | – | ⏸ On hold | A scraper exists (`research/scrape_etrain.py`), but Tripozo's terms limit use to viewing the site. Needs their written permission. 10 trains of test data are kept, git-ignored and unused. |

RailRadar and RailCore returned the same report for 12004 at the same second, so they likely share an upstream feed. Having both gives us a backup, not an independent second opinion.

## 7. Troubleshooting

| You see | Do this |
|---|---|
| `skipped: RAILRADAR_API_KEY not set` | Add the key to `.env` and restart `npm run dev:api`. |
| `failed, status 401` | The key is wrong or was regenerated. Fix `.env`, then restart, which also clears the 10-minute cooldown. |
| `failed, status 429` | Quota used up. Check `quota` in earlier answers. The source rests for 10 min; the others keep answering. |
| `skipped: timetable index missing` | `npm run timetable:index` |
| `NOT_FOUND` | Check the station code and that this train really calls there. Try `sources=datameet` to see the timetable route. |
| Live source answers `observation: {}` | The train hasn't started or hasn't been reported yet. Correct behaviour: the engine treats the leg as "no data". |

## Running in AWS

`GET /live/{train}?station=&side=&date=` on the API Lambda (`provider/awsLive.ts`). Differences from local:

| Piece | Local | AWS |
|---|---|---|
| Keys | `.env` | Secrets Manager `fog-mode/live-api-keys` (`npm run live:secret`) |
| Timetable | `research/data/datameet/timetable_index.json` | S3 bucket `TimetableBucketName`, gzipped (`npm run timetable:upload`) |
| Cache, cooldowns | memory | memory + DynamoDB (`LIVE#…`, `LIVECOOL#…` items, shared by all Lambda containers) |
| Cache time | 60 s | 10 min (`LIVE_CACHE_MS`) |
| Daily caps | none | RailRadar 15, RailCore 60 calls a day (`LIVE_CAP_*`, DynamoDB `LIVECAP#…` counters); a capped source shows `skipped: daily call cap reached` |
| Metrics | none | CloudWatch `FogMode/Live` (Answers, CacheHits, Failures, LatencyMs, quota left), dashboard `fog-mode-live`, 3 alarms to the Ops SNS topic |
| Tracing | none | X-Ray active tracing on both functions |

Check it with `npm run smoke:live -- <ApiUrl>`.

## Files

| File | What |
|---|---|
| `services/backend/src/provider/liveRouter.ts` | The router: order, failover, timeouts, cache, cooldowns, envelope |
| `services/backend/src/provider/railradar.ts` | RailRadar call and mapping, plus the shared `LiveObservation` type |
| `services/backend/src/provider/railcoreLive.ts` | RailCore call and mapping for the router (live-mode trips use `railcore.ts`'s `RailCoreClient`) |
| `services/backend/src/provider/datameet.ts` | Timetable fallback |
| `scripts/build-timetable-index.ts` | `npm run timetable:index` |
| `scripts/dev-api.ts` | The `/dev/live` and `/dev/live-health` routes |
| `services/backend/src/provider/awsLive.ts` | The router in Lambda: Secrets Manager, S3 timetable, DynamoDB shared store, CloudWatch metrics |
| `scripts/{put-live-secret,deploy-api-live,upload-timetable,smoke-live,amplify-setup,create-budget}.ts` | AWS deploy steps (`DEPLOY_AWS_PROMPT.md`) |
| `services/backend/src/{liveRouter,railradar,railcoreLive,awsLive}.test.ts` | Tests (synthetic data only) |
