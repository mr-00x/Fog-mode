# Model Plan: calibrated, history-weighted risk estimate

> **Status (20 Dec 2026):** the core module is built. `packages/core/src/engineV2.ts` ships backtest set **C**, with the local threshold chosen on a validation winter (section 3.3). It reproduces the Python backtest (parity check) and is documented in [ENGINE_V2.md](ENGINE_V2.md). It is **not wired into the live system**: the checker, API and UI still use v1. The rest of this plan is still a proposal for after the hackathon.
> `packages/core/src/engine.ts` is frozen (AGENTS.md golden rule 1), so implementing this needs explicit human approval.
> The plan is to build it as a separate `engineV2.ts` and compare it with the current engine on the same historical data.
>
> **Revised 19 Dec 2026** after testing the data sources in `Fog_Mode_Railway_Data_Guide.pdf` and running a first check on real winter data (section 3.1). That check **rejected the first version of the weighting idea**. Section 4 is the updated model.
>
> **Backtest added 19 Dec 2026** (section 3.2). Parameters fitted on 4 past winters were scored on the unseen 2025-26 winter (183 trains through CNB, 37,523 cases). Global + local fitted parameters cut the connection Brier score from **0.152 to 0.115** and false SAFE calls from **12.2% to 3.8%**. The current engine's 80% ranges contained the real delay only **27%** of the time. Scripts and outputs are in [`research/`](research/README.md).

---

## 1. Why

Every value in `DEFAULT_PARAMS` (`sigma0`, `stalenessCoef`, `horizonCoef`, `driftPerMin`, the state thresholds and so on) is a hand-picked heuristic. Nothing in the repo trains or fits them against real data, as `README.md`, `PROJECT_EXPLAINED.md` and `PREMORTEM.md` L8 already say.

The current engine also:

- uses **only the latest report** for each train; the history of reports is discarded;
- assumes uncertainty grows with the **square root** of time (variance grows linearly);
- adds a guessed "fog drift" (`driftPerMin`) instead of a measured trend;
- treats a train with no data as "on time, 120 min stale";
- assumes the two trains' delays are **independent**, although fog delays both.

The engine's tests check *behaviour* (no flapping, stale data never reads as SAFE). They do not check *accuracy*, meaning whether 85% really means 85 out of 100 connections are made.

---

## 2. Data sources (tested 19 Dec 2026)

Every source in the guide was checked: link reachability, licence and terms, and a sample download where scripted access is allowed. 52 of the 53 links work.

### 2.1 Use now (free, no key)

| Source | What we confirmed | Use it for | Caveats |
|---|---|---|---|
| **pjay-in/indian-railways-delays** (Hugging Face, CC BY 4.0) | Public, not gated, updated daily (last file 18 Dec 2026). Daily Parquet for 10 Oct 2026 onward, plus a cleaned copy of the Kaggle data for 8 Feb 2025 – 7 Feb 2026. 18 Dec: 8,312 runs, **204 trains through CNB**. Has negative delays (early arrivals), cancellations/diversions, and `arrival_reported` / `run_quality` flags. | Real "was the connection made?" outcomes at CNB; the historical prior (`μ`, `s`) for trains with no live data. | Median run has only **68% of times actually reported**; the rest are NTES estimates, so filter on the flags. The 2025-26 part drops runs with delays over 12 h. No `reported_at` timestamps. |
| **yadavsaurabh/indian-railways-runs** (Hugging Face, GPL-3.0) | Public. One CSV per train. Train 12004 (NDLS → LJN): **549 winter runs over 6 winters**, and every stop has a `reported_at` timestamp. | **The only source that shows when each delay was known.** Use it to fit how delays and uncertainty change between a report and the event (section 3). | Harvested from whereismytrain's cache, so reuse rights are unclear. Delays are never negative (early = 0). Unreported stops have `act = sch` and must be filtered with `reported == 1`. Some runs list a station twice. Ends 1 Sep 2026, so no current-season data. `jananisrik/indian-railways-runs` appears to be a duplicate. |
| **Iowa Environmental Mesonet METAR** (VIDP Delhi, VILK Lucknow) | Free scripted API. Winter 2025-26: about 2,900 half-hourly readings per airport, no missing visibility. Lucknow had 221 readings under 200 m. | Fog labels (IMD bands: <50 m very dense, <200 m dense, <500 m moderate, <1,000 m shallow). | Visibility is in miles (× 1,609.344 for metres). Airport fog ≠ track fog. Respect the 1-second throttle. |

### 2.2 Not usable as is

| Source | Finding | Action |
|---|---|---|
| NOAA GHCNh, Kanpur Chakeri (`INI0000VICX`) | Downloads work, but only ~50 visibility readings a month (11 so far in Dec 2026). | Too sparse for labels. Estimate Kanpur from Delhi + Lucknow. |
| RailRadar API | Up; returns `401 API Key is required` without a key. Free tier is 500 calls/month and 30/min, non-commercial. **History only 30 days back** (`403 HISTORICAL_NOT_INCLUDED`). Terms forbid bulk redistribution or a competing data service. **Connected 20 Dec:** key in git-ignored `.env`; `services/backend/src/provider/railradar.ts` maps `/v1/trains/{no}/live` to our `Observation` shape (observed/GPS reports only, never RailRadar's predictions); local dev route `GET /dev/live/:train?station=CNB&side=arrival\|departure`. | Best option for **logging live data going forward**. Get written permission to store and train on it first. Not wired into the deployed checker yet (needs an async provider interface: approval). |
| RailCore API (`ir.railcore.tech/v1`) | Added 20 Dec. Free plan 500 requests/month, 100/day, 60/min, "evaluation and personal projects only"; paid from ₹699/month for commercial use. Live endpoint takes `?date=` (the run's start date). Each stop has `timing_basis` (`reported` / `predicted` / `estimated` / `scheduled` / `cancelled`). `services/backend/src/provider/railcoreLive.ts` maps it to our `Observation` shape (reported times only). On 12004 on 20 Dec it gave the same report as RailRadar (3 min late at 09:25 IST, same timestamp), so both likely read the same upstream feed. | Second live source and cross-check for RailRadar. Check its Developer API Terms before storing anything. |
| Loko API (`lokox.devh.in`) | Health check OK, no auth. Docs forbid server-side automation without approval, but offer free partnerships. | Ask them for a partnership; it's a free alternative to RailRadar. |
| RailKit | Terms: may not "create historical datasets … analytics warehouses"; long-term retention prohibited. Tested 20 Dec with our key: REST returns `403 Missing SDK signature headers. To use the API, please upgrade your plan.` The free key only works through their signed Node SDK; plain REST needs a paid plan. | ❌ Do not use for calibration. Not connected (paid). |
| eTrain, RailYatri, RunningStatus | RunningStatus returns 403 to scripts; all three forbid or don't permit automated collection. Re-checked 20 Dec: RunningStatus puts a Cloudflare bot challenge on every page. eTrain's robots.txt allows crawling, and its public history page has ~30 days of daily per-station delays, but Tripozo's terms say copied content may not be used "for any other purpose". | ❌ Manual spot-checks only. A scraper for eTrain exists (`research/scrape_etrain.py`) but is on hold until Tripozo gives written permission. |
| trainspnrstatus.com | Checked 20 Dec. robots.txt allows pages, but the Terms of Service say "any automated scraping, data extraction, or commercial reselling of the information provided on our pages without written consent is strictly prohibited". | ❌ Not scraped. Manual look-ups only. |
| datameet/railways (GitHub) | Checked 20 Dec. CC0. 2016 snapshot: 8,990 stations with coordinates, 5,208 trains, 417k schedule rows. No delays; times may be out of date (12004 leaves NDLS at 06:15 there vs 06:10 now). | ✅ Timetable fallback in the live-data router (`LIVE_DATA_ROUTER.md`); also useful for user-added routes. Not for calibration. |
| Kaggle rxydenxd | Needs a Kaggle login; pjay-in already includes a cleaned copy. | Only needed for runs with delays over 12 h. |
| RTI request (guide p.3) | Not tested; it takes weeks. | File the Kanpur pilot request (Dec 2025 – Jan 2026). |

---

## 3. Evidence from real winter data

### 3.1 First check: one train (12004)

Script: [`research/theta_probe.py`](research/theta_probe.py).

**Question:** if a train reported delay `d` some time `Δ` before reaching CNB, how well does `d` predict its actual delay at CNB?

**Data:** train 12004, Dec–Feb runs, `reported == 1` only; 218 winter runs and **1,105 pairs** of (upstream report, CNB arrival). For each Δ bucket, regress `(CNB delay − μ)` on `(reported delay − μ)`, where `μ = 83` min (winter CNB mean) and `s = 112` min. The slope is the measured weight on the live report.

| Report → CNB | Pairs | Measured weight W | Error spread (sd) |
|---|---|---|---|
| ~1 h (56 min) | 28 | 1.00 | ±2.8 min |
| ~1.5 h (92 min) | 304 | 1.04 | ±9.4 min |
| ~2.5 h (159 min) | 179 | 1.09 | ±18.5 min |
| ~3.5 h (211 min) | 199 | 1.18 | ±26.3 min |
| ~5 h (295 min) | 282 | 1.14 | ±37.4 min |
| ~7 h (426 min) | 113 | 1.03 | ±81.6 min |

#### What it shows

1. **No decay toward history.** The weight on the live report stays at about 1 (and above) even 7 hours out. A late train in fog stays late and often gets later; it does not drift back to its usual delay. The original idea of shrinking the predicted delay toward `μ` (Ornstein–Uhlenbeck) is **not supported** within a 7-hour horizon.
2. **Uncertainty grows much faster than the engine assumes.** *(Correction from section 3.2: across 183 trains the growth **shape** is close to the engine's √Δ (σ ∝ Δ^0.6), but the **scale** is about 4× larger. The steeper shape below holds for 12004 only.)* A weighted fit to the table gives roughly `sd ≈ 0.146 · Δ` (straight line) or `sd ≈ 0.0197 · Δ^1.35` (power law). Variance grows with **Δ² or faster**, not with Δ as in the current engine.

   | Δ | Data (power-law fit) | Current engine (fresh report, fog = 1) |
   |---|---|---|
   | 1 h | ±4.9 min | ±4.9 min |
   | 2 h | ±12.4 min | ±6.2 min |
   | 3.5 h | ±26.4 min | ±7.8 min |
   | 5 h | ±42.7 min | ±9.2 min |
   | 7 h | ±67.3 min | ±10.7 min |

   **The current engine is too confident at long horizons in fog**, by a factor of 3–6 beyond 3 hours. It is accurate around 1 hour, where `sigma0 = 3` matches the data.
3. Delays are heavily right-skewed: the winter CNB delay for 12004 has mean 100 min and median 52 min (reported Dec–Jan stops). Fitting on a log scale or with quantiles is likely needed.

#### Limits of this check

One train, one direction, a few hundred pairs per bucket. Runs are not split by fog severity. Delays are floored at 0, and `Δ` is measured to the CNB report time. Treat this as **a first signal, not fitted parameters**. It shows the archives can answer the question, and it tells us which model shape to test next.

### 3.2 Backtest: fitted parameters vs the current engine on an unseen winter

Script: [`research/backtest.py`](research/backtest.py). Full output: [`research/results/backtest_2025-26_output.txt`](research/results/backtest_2025-26_output.txt).

**Setup**

- **Task:** a train reports delay `x` at an upstream station; predict its arrival delay `y` at CNB, `Δ` minutes later, as Normal(mean, σ).
- **Data:** yadavsaurabh per-train CSVs for the 183 trains through CNB on the corridor (list in [`research/cnb_trains.txt`](research/cnb_trains.txt)); Dec–Feb runs only, `reported == 1`, 5 ≤ Δ ≤ 720 min.
- **Fit:** winters 2021-22 to 2024-25: 70,382 cases, 12,045 runs, 134 trains, 416 chains.
- **Test:** winter 2025-26, never seen during fitting: 37,523 cases, 4,814 runs, 137 trains, 459 chains.
- **Chain** = upstream report station → CNB, pooled across trains.

**Parameter sets compared**

| Set | Mean | σ |
|---|---|---|
| **A** current engine, fog = 1 (and **A'** fog = 1.5) | `x + 0.02·fog·Δ` | `fog·√(9 + 0.25·Δ)`, fresh report (best case for the engine) |
| **B** global fitted | `−21.4 + 1.060·x + 0.1186·Δ` (least squares) | `e^0.555 · Δ^0.574` (maximum likelihood) |
| **B+** global fitted | same as B | `e^−0.225 · Δ^0.609 · (1+x)^0.159`: larger current delays are less predictable |
| **C** B+ with local chain corrections | B+ mean + shrunk chain offset | B+ σ × shrunk chain scale, plus extra variance `(1−λ)·τ²` |

C uses partial pooling with no hard gates: τ = 0.47 (in σ units), λ median 0.96 (range 0.37–1.00) over 403 chains. Chains that appear only in the test winter fall back to B+ with the full extra variance.

**Delay prediction (test winter)**

| Metric | A | A' | B | B+ | **C** | Ideal |
|---|---|---|---|---|---|---|
| Bias, actual − predicted (min) | +7.8 | +4.4 | −8.8 | −8.8 | −5.5 | 0 |
| MAE (min) | 36.5 | 36.6 | 39.3 | 39.3 | **35.3** | lower |
| RMSE (min) | 57.1 | 56.3 | 55.5 | 55.5 | **50.6** | lower |
| CRPS (min) | 32.2 | 30.8 | 28.1 | 27.7 | **24.9** | lower |
| Mean negative log-likelihood | 18.04 | 10.03 | 5.26 | 5.22 | **5.13** | lower |
| 50% range contains actual | 15% | 20% | 50% | 50% | 44% | 50% |
| **80% range contains actual** | **27%** | 37% | 80% | 83% | 77% | 80% |
| 90% range contains actual | 34% | 46% | 89% | 91% | 87% | 90% |
| Average 80% range | ±12 min | ±18 min | ±60 min | ±61 min | ±48 min | — |

**Connection probability.** Simplified connection: a hypothetical onward train leaves CNB on time 30, 60, 90, 120 or 180 min after the feeder's scheduled arrival, with a 10-min transfer. The base rate of making it is 0.64.

| Metric | A | A' | B | B+ | **C** |
|---|---|---|---|---|---|
| **Brier score** (lower is better) | 0.152 | 0.145 | 0.129 | 0.128 | **0.115** |
| Skill vs base rate (higher is better) | 0.36 | 0.40 | 0.46 | 0.46 | **0.52** |
| **Missed despite SAFE** (P ≥ 0.85) | **12.2%** | 10.4% | 3.5% | 4.1% | 3.8% |
| Made despite LIKELY_MISSED (P < 0.25) | 19.1% | 19.0% | 14.0% | 13.9% | **12.9%** |
| Misses warned in advance (P < 0.6) | 78% | 81% | **90%** | 90% | 89% |

**Calibration** (does a predicted X% connection succeed X% of the time?)

The C column comes from the first backtest run on 19 Dec. C is deterministic, so a re-run gives the same numbers. The saved output prints reliability under the label "C2", which is identical to C because the selected threshold is 0 (section 3.3).

| Predicted | A: actually made | C: actually made |
|---|---|---|
| ~1% | 16% | 5% |
| ~25% | 50% | 42% |
| ~55% | 52% | 69% |
| ~85% | 66% | 87% |
| ~99% | 88% | 97% |

**By horizon** (CRPS in minutes, lower is better; 80% coverage in brackets)

| Δ | A | B+ | C |
|---|---|---|---|
| 5–60 min | 13.6 (20%) | **8.6** (74%) | 9.7 (71%) |
| 1–2 h | 18.5 (23%) | 13.9 (79%) | **13.7** (74%) |
| 2–4 h | 22.4 (26%) | 18.9 (83%) | **17.3** (80%) |
| 4–6 h | 27.8 (28%) | 24.7 (87%) | **23.2** (82%) |
| 6–12 h | 44.2 (29%) | 38.6 (84%) | **33.7** (75%) |

### 3.3 Shipped set: C, with the local threshold chosen on a validation winter (20 Dec 2026)

**History.** On 19 Dec a variant "C2" used local corrections only when Δ ≥ 120 min, because the per-horizon table above showed local corrections adding about −9 min of bias in the last 2 h. It scored slightly better than C on the test winter (Brier 0.1149 vs 0.1154). But the 120-min cutoff was chosen *after* looking at those test results, so the gain was not trustworthy.

**Clean selection.** `backtest.py` now fits on winters 2021-22..2023-24 (39,476 pairs) and scores candidate thresholds on the **2024-25 validation winter** (30,906 pairs). The test winter is not used for this step.

| Threshold (min) | 0 | 30 | 60 | 90 | 120 | 180 | 240 | never local |
|---|---|---|---|---|---|---|---|---|
| Validation Brier | **0.1088** | 0.1089 | 0.1093 | 0.1098 | 0.1102 | 0.1104 | 0.1098 | 0.1219 |
| Validation CRPS (min) | **22.48** | 22.51 | 22.63 | 22.72 | 22.83 | 22.90 | 22.84 | 25.33 |

**0 min wins: local corrections always apply.** The 120-min rule did not hold up on a winter it wasn't tuned on. The shipped parameters (`localMinDeltaMin = 0`) are therefore model **C**, with the test-winter metrics in section 3.2: Brier **0.1154**, CRPS 24.90, 80% coverage 77.1%, missed despite SAFE 3.8%. Source: [`research/results/backtest_2025-26_output.txt`](research/results/backtest_2025-26_output.txt).

**TypeScript parity.** [`research/parity.ts`](research/parity.ts) runs `engineV2.ts` over all 37,523 test cases. Means agree within 0.05 min and σ within 0.035% wherever the TS floor and the clamp to "now" don't apply. Test metrics: Brier 0.1154 in both, CRPS 24.886 (TS) vs 24.900 (Python), 80% coverage 0.7707 vs 0.7706. The first run of this check found a real bug: the TS engine applied the mean floor before the local offset. That is now fixed and covered by a regression test. Output: [`research/results/parity_2025-26_output.txt`](research/results/parity_2025-26_output.txt).

**No-data prior.** This is now quantile-matched because delays are skewed: centre 38 min (median), σ 79 min ((p84 − p16)/2), instead of mean/sd 97 ± 165. It applies to the feeder only. An onward train with no report is assumed on time, so a silent Train 2 no longer adds slack.

#### What the backtest shows

1. **Fitted parameters beat the current engine on unseen data** on every probabilistic metric. The Brier score drops 24% (0.152 → 0.115), and false SAFE calls fall from about 1 in 8 to about 1 in 26.
2. **The current engine is badly overconfident**, not mainly wrong about the typical delay: its MAE is close to the fitted sets, but its 80% ranges hold the truth only 27% of the time. When it says 99% the connection holds 88% of the time, and when it says about 1%, 16% still make it.
3. **The σ shape is close to √Δ; the scale is the problem.** The fitted exponent is 0.57–0.61, close to the engine's square root, but the level is roughly 4× higher (e.g. Δ = 3.5 h: ±38 min fitted vs ±8 min engine). This corrects section 3.1 point 2. That's why `fog = 1.5` barely helps: it widens σ by 1.5×, and about 4× is needed.
4. **Drift is about 6× the engine's guess:** `0.119 min/min` vs `driftPerMin = 0.02`. There is also a −21 min intercept: delays reported shortly before CNB tend to shrink a little on arrival, probably recovery time in the timetable. The weight on the live report is **1.06**, which confirms no decay toward history across 134 trains.
5. **Local corrections help, except in the last hour.** C wins at 1–12 h, most at 6–12 h, but is worse than B+ at 5–60 min (CRPS 9.7 vs 8.6). The decision model should weight local corrections less at short horizons.
6. **C is slightly too narrow and too pessimistic in the middle.** Its 80% ranges hold 77%, and mid-range probabilities are 10–15 points too low. Both point to the season shift: the 2025-26 winter was less delayed than the training winters (bias −5.5 min). Weighting recent winters more, or adding a season term, is the next fix.

#### Limits of the backtest

- **The connection is simplified:** the onward train is assumed punctual, with no uncertainty. A real two-train pairing (pjay-in, section 6 step 5) is still needed.
- The engine is scored at **staleness 0**, its best case.
- **Several cases per run** are correlated, and no confidence intervals were computed. The large gaps (A vs B/C) are very likely real across 4,814 runs; the B vs B+ difference is not.
- Delays in this archive are **floored at 0** (early = 0), the model is Normal, there are **no fog labels per case**, and chains are pooled across trains.

---

## 4. Revised model

> **First fitted values (section 3.2, CNB corridor, winter):** `g(Δ) = −21.4 + 0.06·d + 0.1186·Δ` (i.e. mean = `−21.4 + 1.06·d + 0.1186·Δ`), `σ_live = e^−0.225 · Δ^0.609 · (1+d)^0.159`. These replace `driftPerMin`, `sigma0`, `stalenessCoef` and `horizonCoef` for that corridor once validated further.

The weighting idea still holds, but it applies to **how much to trust the live report**, not to pulling the predicted delay toward history. As a report ages, its uncertainty grows quickly. History takes over only when there is no live report, or when the horizon is beyond what the data supports.

### 4.1 Symbols

| Symbol | Meaning | Source |
|---|---|---|
| `d` | Last reported delay (min) | live feed |
| `Δ` | Minutes from that report to the event = staleness + time still to run | live feed + clock |
| `g(Δ)` | Expected change in delay over `Δ` (drift); replaces `driftPerMin` | **fitted** (intercept of the section 3 regression) |
| `σ_live(Δ)` | Error spread of a report made `Δ` before the event | **fitted**: e.g. `σ_live = σ0 + c·Δ^p` |
| `μ`, `s` | Historical mean and spread of this train's delay at this station (season/fog regime) | **fitted** from pjay-in |
| `ρ` | Correlation between the two trains' errors on the same day | **fitted** |

### 4.2 Formula, per train

```
With a live report:
  predicted delay = d + g(Δ)                    persistence plus measured drift
  σ               = σ_live(Δ)                   fitted growth curve, NOT √Δ

With no live report:
  predicted delay = μ
  σ               = s                           replaces the "120 min stale" workaround

Optional blend (test, don't assume):
  w      = (1/σ_live²) / (1/σ_live² + 1/s²)     precision weight on the live report
  delay  = w·(d + g(Δ)) + (1 − w)·μ
  σ²     = 1 / (1/σ_live² + 1/s²)
```

The precision blend is the "live data weighted down, history weighted up" idea in its standard form. The 12004 check suggests `w` should stay close to 1 for Δ ≤ 7 h, because the measured slope never fell below 1. Keep the blend only if validation on more trains shows it improves calibration. It may matter for long journeys, quiet stations, or trains with sparse reports.

Train 2 can never leave early, so its delay is floored at 0, as it is today. The fully correct version treats the departure delay as a truncated or censored distribution when computing the probability.

### 4.3 Connection probability

```
slack mean = (sched_B + delay_B) − (sched_A + delay_A) − transferMin
slack σ²   = σA² + σB² − 2ρ·σA·σB
P(holds)   = Φ(slack mean / slack σ)
```

`ρ` removes the independence assumption. Fog delays both trains, so `ρ > 0`, which *reduces* the uncertainty in slack. Because delays are skewed, a log-scale or quantile version of this may calibrate better; decide that during validation (section 6, step 6).

### 4.4 The rejected first version (for reference)

The first draft used a mean-reverting (Ornstein–Uhlenbeck / Kalman) model:

```
W = K · e^(−θΔ),   predicted delay = W·d + (1 − W)·μ,   σ² = s²(1 − K·e^(−2θΔ))
```

It predicted that the weight on the live report would decay toward 0 as Δ grows. The 12004 data showed a weight of about 1 at every horizon up to 7 h, so **θ ≈ 0** for this train. Keep the form in mind for very long horizons or for no-fog conditions, where reversion might appear, but do not build on it until the data shows decay.

---

## 5. Two parameter sets: local and global, and how to choose

> **Review and backtest notes (19 Dec 2026).** A review of this section found that the hard sample-size gate fights the smooth λ weight, and that the caution penalty κ double-counts uncertainty already in the global σ. The backtest (section 3.2, set C) therefore used the reviewed version: partial pooling with **no hard gates**, and the derived extra variance `(1−λ)·τ²` **instead of κ**. It was the best parameter set overall. Two findings to build in:
> 1. Local corrections **hurt in the last hour** (CRPS 9.7 vs 8.6 for global alone), so weight local less at short horizons.
> 2. Validate the **method** across all chains, not each chain separately.
>
> Sections 5.1–5.4 below still describe the original design and need rewriting along these lines (checklist).

Every parameter in section 4 (`g(Δ)`, `σ_live(Δ)`, `μ`, `s`, `ρ`) exists in **two versions**:

| | **Local parameters** | **Global parameters** |
|---|---|---|
| Fitted from | Only the history of **this station chain**: the stretch from where the train reported to the transfer station (e.g. ALJN → CNB), plus that transfer station's `μ`, `s` and `ρ` | **All** chains and stations pooled |
| Keyed by | `(chain, fog regime, Δ bucket)`, optionally the train number | `(fog regime, Δ bucket)` only |
| Strength | Captures what's specific to this chain: bottlenecks, single-line sections, a station that is always slow | Always available, very stable, many samples |
| Weakness | Few samples on quiet chains; missing for new or user-added routes; can go stale | Ignores local behaviour, so it is wrong in a consistent way on unusual chains |
| Units | Minutes | Minutes, plus a **per-km** version (`g` and `σ_live` per km still to run), so it transfers to chains of different length |

### 5.1 The decision model

Don't hard-switch between the two: blend them, with rules that decide when local can be trusted at all. The decision is made **per parameter**, not for the whole set at once. A chain can have enough data for `μ` and `s` (one value per run) but too little for the drift curve, which needs many report → event pairs in each Δ bucket.

**Step 1: eligibility gates (hard rules).** The local value is used only if **all** of these pass. Otherwise the weight on local is 0.

| Gate | Rule (starting values, to be tuned) | Why |
|---|---|---|
| Exists | A local fit exists for this chain + fog regime | New and user-added routes start with none |
| Enough data | `n ≥ 30` runs (μ, s) or `≥ 30` pairs in the Δ bucket (g, σ_live); same-day pairs for ρ | Small samples give noisy fits |
| No extrapolation | The current Δ is inside the range seen locally | A curve fitted on 1–3 h must not be used at 6 h |
| Data quality | Share of reported (not estimated) times ≥ 0.8 | pjay-in has many NTES estimates |
| Fresh enough | Fit covers this season or the last one | Timetables and infrastructure change |
| Passed validation | On held-out dates, local or blended calibration is no worse than global | If local loses, mark the chain `prefer_global` |

**Step 2: shrinkage weight (how much to trust local).** This is standard empirical-Bayes partial pooling:

```
λ = n / (n + k)                     weight on local, between 0 and 1
k = σ²_within / τ²                  σ²_within: run-to-run spread on this chain
                                    τ²: how much chains truly differ from the global value
param = λ · local + (1 − λ) · global
```

- **Many local runs** → λ → 1, so local dominates.
- **Few runs, or chains that barely differ from global** (small τ²) → λ → 0, so global dominates.
- `τ²` is estimated once from all chains during fitting. It answers "how different is a typical chain from the global average?"
- Blend `σ` and `s` on a **log scale** (blend `log σ`, then exponentiate), because spreads are positive and skewed.

Illustrative numbers (not fitted): with `σ_within = 120` min and `τ = 30` min, `k = 16`. A chain with 233 winter runs (like 12004 at CNB) gets `λ ≈ 0.94`. A chain with 10 runs gets `λ ≈ 0.38`.

**Step 3: caution penalty for unfamiliar chains.** When the estimate leans on global, add uncertainty for "we may not know this chain":

```
σ_final = σ_blended · (1 + κ · (1 − λ))        κ ≈ 0.2 to start; fit in validation
```

This follows the same principle as the current engine's rule that stale data never reads as SAFE: less local knowledge means more caution, never false confidence.

**Step 4: fallback ladder.** If a level is missing or fails its gates, step down one level:

```
train × chain  →  chain  →  corridor (e.g. NDLS–CNB–LJN)  →  global  →  DEFAULT_PARAMS (today's hand-picked values)
```

The corridor level is optional: a middle step for chains with little data whose neighbours have plenty.

### 5.2 Transparency

Every assessment records which source it used, for example `paramSource: "local"`, `"blend λ=0.62"` or `"global (route has little history)"`. The UI can show this in `reasons[]`. Being honest about where a number came from is already a project rule (AGENTS.md golden rule 6).

### 5.3 Why this fits user-added routes

A route a user adds (section 7 checklist) starts with **no local data**, so it runs entirely on global parameters plus the caution penalty. As history builds up for that chain, λ rises on its own and the route moves toward local parameters. No manual switch is needed.

### 5.4 Stored parameter format (draft)

```json
{
  "level": "local",
  "key": { "chain": "ALJN>CNB", "fog": "dense", "deltaBucket": "120-180" },
  "n": 179,
  "params": { "g": 6.1, "sigmaLive": 18.5, "mu": 83, "s": 112 },
  "lambda": 0.92,
  "fittedAt": "2027-01-15",
  "dataRange": ["2023-12-01", "2026-02-28"],
  "validation": { "brier": 0.11, "preferGlobal": false }
}
```

(Values are placeholders except `n` and `sigmaLive`, which come from the section 3 table, and `mu` and `s`, which are the 12004 CNB winter figures.)

### 5.5 Later: a learned decision model

Start with the rules above: they are explainable and easy to debug. Once enough validation data exists, the gates and λ can be replaced by a small **learned meta-model** (stacking). It takes `n`, data quality, Δ, fog regime and chain length as inputs and predicts the best blend weight. Adopt it only if it beats the rules on held-out dates.

---

## 6. Fitting plan

1. **Extend the section 3 check to 20–30 corridor trains** from yadavsaurabh (both directions through CNB, LKO/LJN, NDLS). *Done for 183 trains without fog labels (section 3.2); fog-band split still to do.*
   - Fit `g(Δ)` (the drift) and `σ_live(Δ)` (the spread curve) per fog regime.
   - Confirm or reject "weight ≈ 1" across trains.
   - Split runs by visibility from IEM (Delhi/Lucknow) at the report time.
2. **Fit `μ` and `s`** per train × station × season from pjay-in (`arrival_reported == True` only). Pool sparse trains toward the route average. Use a log scale or median/MAD because of skew.
3. **Fit `ρ`** from same-day pairs of feeder arrival and onward departure at CNB in pjay-in.
4. **Fit both parameter sets (section 5).** For every parameter, fit the **local** version per chain × fog regime × Δ bucket, and the **global** version pooled over all chains (in minutes and per km). Estimate `τ²` (how much chains differ from global) so that `λ` can be computed, and record `n`, data range and data quality for the eligibility gates.
5. **Build real connection outcomes:** pair feeder arrivals with onward departures at CNB in pjay-in: `margin = onward departure − feeder arrival − transferMin`. Track cancellations and missing events separately.
6. **Validate on later dates** (split by date, not at random). Score predictions made 90, 60 and 30 minutes before the transfer. Check:
   - a **reliability diagram** (of the connections given ~80%, were ~80% made?), grouped by feed age and visibility;
   - the **Brier score** / log loss, with the current engine as the baseline to beat;
   - **local vs global vs blend per chain**: this sets the `prefer_global` flag and tunes the gate thresholds and the caution penalty `κ`.
7. **Set thresholds** (SAFE ≥ x, …) from the cost of a missed warning versus a false alarm, using the validated probabilities.
8. **Measure stale feeds going forward.** No archive records what the passenger saw in the app an hour before, including feed silences. With written permission from RailRadar or Loko, log every check: train, origin date, observation time, provider update time, last/next station, delay, visibility, feed age, and failed or unchanged responses. A 20-train pilot at 5-minute intervals for 6 hours a day is about 43,200 calls a month (RailRadar ₹2,999 plan).

---

## 7. Checklist

- [x] **Find and test historical data sources** (section 2, 19 Dec 2026).
- [x] **First evidence check** on train 12004 (section 3.1): no decay toward history; uncertainty far larger than the engine assumes. The steeper-than-√Δ shape did not hold across 183 trains (section 3.2).
- [x] **Backtest on an unseen winter** (section 3.2): 183 trains through CNB, fitted vs current engine. Brier 0.152 → 0.115; global + local is best. Script in `research/backtest.py`.
- [ ] **Add fog labels per case** (IEM visibility at report time) and re-run the backtest split by fog band (section 6, step 1).
- [ ] **Fix the season shift:** weight recent winters more or add a season term; re-check C's mid-range calibration and its 77% coverage.
- [ ] **Real two-train connections:** pair feeder arrival with onward departure at CNB (pjay-in) instead of the punctual hypothetical onward train.
- [ ] **Rewrite section 5** to the reviewed design: one hierarchical model, Δ as a continuous input, `(1−λ)·τ²` instead of κ, gates only for going beyond the data and old fits, less local weight at short horizons.
- [ ] **Confidence intervals:** bootstrap the backtest metrics by run.
- [ ] **Calibrate the parameters** from historical data (section 6, steps 2–7).
- [x] **Local and global parameter sets, basic version** (backtest set C in `engineV2.ts`): shrinkage weight `λ`, extra variance `(1−λ)·τ²`, local threshold chosen on a validation winter (→ 0, always local), `paramSource` shown in `reasons[]`. Not yet: the corridor level of the fallback ladder, and a per-train/per-station no-data prior (currently one pooled, quantile-matched value: 38 ± 79 min).
- [x] **v2 core module** (19–20 Dec 2026): `packages/core/src/engineV2.ts` + `paramsV2.json` + 24 tests, exported from `@fog/core`. Includes `rankAlternativesV2`, an unfitted `fog` multiplier, and "onward train with no report = on time". See [ENGINE_V2.md](ENGINE_V2.md).
- [x] **TS ↔ Python parity check** (`research/parity.ts`): matches; found and fixed the floor-order bug.
- [x] **Threshold leakage removed:** the threshold is chosen on the 2024-25 validation winter (section 3.3).
- [ ] **Wire v2 in behind a flag** (needs approval): pass the reporting station on each leg (`chain`); switch the web app's direct `assess()` calls; replay the demo scenarios (v2's wider σ makes SAFE rarer, so the demo story changes).
- [ ] **Fit fog** from visibility labels, replacing the unfitted multiplier.
- [ ] **Live logging pilot:** request storage and training rights from RailRadar or a Loko partnership; file the RTI pilot request for Kanpur.
- [ ] **User-extendable stations and routes:** users can add stations, routes and train data by supplying a data file. This must be very easy, with a documented format and validation that gives clear error messages.
- [ ] **Format-fixing system prompt:** ship a system prompt (an LLM helper) that turns a user's data into the required format when it doesn't match, and runs it through the same validation before it is accepted.
- [ ] **Multi-train connections** (the priority scope expansion): chains of 3+ trains. Per-transfer probabilities **cannot be multiplied**, because a middle train is the arriving train for one transfer and the departing train for the next, so the transfers are correlated.
- [ ] *(Parked)* Train to bus, and train to airport/flight connections.
