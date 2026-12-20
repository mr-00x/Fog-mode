# Risk engine v2: technical reference

Detailed companion to [MODEL_V2_BRIEF.md](MODEL_V2_BRIEF.md) (short version) and [MODEL_PLAN.md](MODEL_PLAN.md) (full research plan).
Code: [`packages/core/src/engineV2.ts`](packages/core/src/engineV2.ts). Parameters: [`packages/core/src/paramsV2.json`](packages/core/src/paramsV2.json). Fit and backtest: [`research/`](research/README.md).

---

## 1. Summary

**What it is.** v2 is a second risk engine with the same inputs and output shape as v1 (`assess()` in `engine.ts`), but with **parameters fitted on real data** instead of hand-picked ones. Per train it predicts the delay at the transfer station as `Normal(μ, σ)`, with a global fitted model plus per-route ("chain") corrections, then computes `P(connection holds)` exactly as v1 does (plus an optional correlation `ρ`). It also has a v2 version of "next services you could take" (`rankAlternativesV2`).

**Status (20 Dec 2026).** Core module only.

- Lives in `packages/core/src/engineV2.ts`, exported from `@fog/core` through `packages/core/src/index.ts`.
- **Not used by the checker, the API or the UI.** The live system still runs v1. This was an explicit choice ("core module only"): the hackathon deadline is 20 Dec 2026 and the demo depends on v1's behaviour. v2's wider σ makes SAFE rarer, so the demo's SAFE → WATCH → AT_RISK story would differ under v2.
- `engine.ts` is untouched (frozen, AGENTS.md golden rule 1).

**Headline backtest** (shipped parameters fitted on winters 2021-22 to 2024-25; local-correction threshold chosen on the 2024-25 validation winter; scored on the unseen winter 2025-26; v1 = model A, shipped v2 = model C; full table in section 8):

| Metric | v1 (A, fog = 1) | v2 (C) | Better |
|---|---|---|---|
| 80% range contains the actual delay | 0.272 | 0.771 | closer to 0.80 |
| CRPS (min) | 32.248 | 24.900 | lower |
| Brier, "connection made?" | 0.1522 | 0.1154 | lower |
| Missed despite SAFE (P ≥ 0.85) | 0.122 | 0.038 | lower |

---

## 2. Why v2 exists

Every value in v1's `DEFAULT_PARAMS` (`sigma0 = 3`, `stalenessCoef = 1.2`, `horizonCoef = 0.5`, `driftPerMin = 0.02`, thresholds) is hand-picked. Nothing fitted them to data (MODEL_PLAN.md section 1).

The backtest (MODEL_PLAN.md section 3.2) scored v1 on 37,523 real cases from an unseen winter:

- **v1 is badly overconfident.** Its 80% ranges contained the real delay **27%** of the time (cov80 = 0.272). Its average 80% range is ±12 min (width80 = 23.862 min), against about ±48 min for C (width80 = 96.894 min).
- Its typical error is not the main problem: MAE 36.484 min (v1) vs 35.345 min (C).
- When v1 says ~99.6%, the connection is made 88.2% of the time; when it says ~0.6%, 16.4% still make it (reliability table in the output file).
- The σ **shape** (√Δ) is roughly right; the **scale** is about 4× too small. `fog = 1.5` (model A') widens σ by 1.5×, which is not enough (cov80 = 0.370).
- The drift is about 6× v1's guess: fitted 0.1186 min per min vs `driftPerMin = 0.02`.

---

## 3. Data and fitting

### 3.1 Sources

| Source | Used for | Notes |
|---|---|---|
| `yadavsaurabh/indian-railways-runs` (Hugging Face, GPL-3.0) | **The fit.** One CSV per train; every stop has `reported_at`, so we know *when* each delay was known. | Upstream reuse rights unclear (MODEL_PLAN.md section 2). Delays are never negative (early = 0). Ends 1 Sep 2026. |
| `pjay-in/indian-railways-delays` (Hugging Face, CC BY 4.0) | Only the 18 Dec 2026 daily file, to list the trains through Kanpur Central (`research/cnb_trains.txt`, 190 trains, 183 found in the archive). | Not used in the fit. Planned for real two-train pairs (ρ) and per-train history. |
| IEM METAR (VIDP, VILK) | Not used yet. | Planned for fog labels. |

### 3.2 Task, filters and split

- **Task:** a train reports delay `x` at an upstream station; `Δ` minutes later it arrives at CNB with delay `y`. Predict `y ~ Normal(μ, σ)`.
- **Filters** (`research/backtest.py`): Dec–Feb runs only, `reported == 1`, upstream station before CNB in the run, `5 ≤ Δ ≤ 720` min. `Δ` here = actual CNB arrival time − report time. `x` = departure delay at the report station, else arrival delay.
- **Season:** December belongs to its own year's winter; Jan–Feb to the previous year's.

| Split | Winters | Pairs | Runs | Trains | Chains |
|---|---|---|---|---|---|
| Train (fit) | 2021-22 .. 2024-25 | 70,382 | 12,045 | 134 | 416 |
| Test (unseen) | 2025-26 | 37,523 | 4,814 | 137 | 459 |

For the threshold selection only (section 3.3, step 5), the training winters are split again: fit on 2021-22 .. 2023-24 (39,476 pairs), validate on 2024-25 (30,906 pairs). The output file does not print runs, trains or chains for these two parts. The test winter is not used in that step.

403 of the 416 training chains have at least 2 pairs and get a local entry in `paramsV2.json`.

### 3.3 How the fit works

1. **Mean:** ordinary least squares, `y ~ a + b·x + c·Δ`.
2. **σ (model B+):** Gaussian maximum likelihood on the OLS residuals, `log σ = ℓ + p·log Δ + q·log(1 + x)` (Nelder–Mead).
3. **Local chain corrections (partial pooling, method of moments)** on standardised residuals `r = (y − μ)/σ`:
   - `τ²` = between-chain variance of the chain means of `r`, minus the expected sampling noise.
   - `λ = n / (n + k)` with `k = s²_within / τ²`, where `s²_within` is the pooled within-chain variance of `r`. `k` is one constant for all chains, so `λ` depends only on `n`.
   - `offset = λ · mean(r on this chain)`.
   - `scale` = chain RMS of `(r − offset)`, shrunk toward 1 on the log scale with its own pooling weight (not stored).
4. **No-data prior, quantile-matched** (delays are right-skewed): over the CNB arrival delay `y` of all training runs (one per train-run), centre = median, sd = (p84 − p16) / 2. The plain mean and sd are also stored for reference (`rawMean`, `rawSd`).
5. **Threshold selection, without the test winter.** Steps 1–3 are re-fitted on 2021-22 .. 2023-24. Each candidate threshold (0, 30, 60, 90, 120, 180, 240 min, and 10000 = never use local) is scored on the 2024-25 validation winter, with the same connection Brier as in section 8. The lowest validation Brier wins and becomes `localMinDeltaMin`. Result: **0 min** (section 8).
6. **Export:** the third CLI argument writes the JSON (section 3.4) with steps 1–4 fitted on all four training winters and the threshold from step 5. `backtest.py` still calls this set "C2"; with the threshold at 0 it is identical to C.
7. **Parity rows:** the optional fourth CLI argument writes the test-winter cases with the Python C2 predictions, for `research/parity.ts` (section 9).

### 3.4 Regenerating `paramsV2.json`

Needs Python 3.10+ with `pandas`, `numpy`, `scipy`, `pyarrow`, plus `curl` and `bash` (Git Bash on Windows). From the repo root:

```bash
# 1. Download the data (~540 MB into research/data/, git-ignored)
bash research/fetch_data.sh

# 2. Fit, select the threshold, backtest, write the parameter file (3rd argument)
#    and the parity rows (4th argument, optional)
python -I research/backtest.py research/data/trains research/results research/results/params_v2.json \
  research/data/test_pairs_c2.csv > research/results/backtest_2025-26_output.txt

# 3. Copy into the core package (the two files are currently byte-identical)
cp research/results/params_v2.json packages/core/src/paramsV2.json

# 4. Check
npx vitest run packages/core/src/engineV2.test.ts
npm run typecheck
npx tsx research/parity.ts research/data/test_pairs_c2.csv
```

Notes:

- The script writes `research/results/backtest_metrics.csv`; the saved copy in the repo is named `backtest_2025-26_metrics.csv`.
- `test_pairs_c2.csv` is derived from third-party data. Keep it under the git-ignored `research/data/`; do not commit it.
- `version` (`"v2-cnb-winter-2021-2025"`) is a hard-coded string in `backtest.py`. Change it when the data or the method changes.
- The parameter tests assert `delayCoef ≈ 1.06` (2 dp), more than 400 chains, `localMinDeltaMin` equal to the JSON value, `fog = 1`, `rho = 0`, and `noData.mean < noData.rawMean`. A refit that moves `delayCoef` or the chain count fails the test on purpose; update the test deliberately.
- A run takes a few minutes (research/README.md).

---

## 4. The model

### 4.1 Symbols

| Symbol | Meaning | Unit / value |
|---|---|---|
| `x` | Last reported delay of the train (`leg.delayMin`) | min |
| `t_obs` | When the source made that report (`leg.observedAt`) | epoch ms |
| `sched` | Scheduled arrival (Train 1) or departure (Train 2) at the transfer station | epoch ms |
| `now` | Evaluation time (argument) | epoch ms |
| `Δ` | Minutes from the report to the expected event | min, clamped to [5, 720] |
| `a, b, c` | Mean coefficients `intercept`, `delayCoef`, `deltaCoef` | −21.3884, 1.0597, 0.1186 |
| `ℓ, p, q` | σ coefficients `logScale`, `deltaExp`, `delayExp` | −0.225, 0.6089, 0.1592 |
| `λ` | Chain's pooling weight (0 = global only, 1 = trust local) | 0.3732 .. 0.999 in the file |
| `o` | Chain offset, already × λ, in units of σ | per chain |
| `s` | Chain σ multiplier, already shrunk toward 1 | per chain |
| `τ` | How much chains differ from global, in σ units | 0.4742 |
| `ρ` | Correlation between the two trains' errors | 0 (not fitted) |
| `fog` | Trip fog multiplier, as in v1 | 1 by default (**not fitted**) |
| `T` | `transferMin`, minimum change time | min |
| `Φ` | Standard normal CDF (`phi` from `engine.ts`) | |

### 4.2 Horizon Δ

```
Δ_raw = max( (sched + floorDep(x)·1 min − t_obs) / 1 min ,   (now − t_obs) / 1 min )
Δ     = clamp(Δ_raw, 5, 720)
floorDep(d) = max(0, d) for Train 2 (departure), d for Train 1
```

- The first term is the time from the report to the event as the report implies it (scheduled + reported delay).
- **Never less than the time already elapsed since the report.** This is how staleness enters v2: an old report has a large Δ and so a wide σ. There is no separate staleness term.
- Δ above 720 is clamped and flagged (`beyond fitted range (720 min)` in the source text). Δ below 5 is clamped silently.

### 4.3 Mean (predicted delay)

```
μ_fit = a + b·x + c·fog·Δ
μ     = μ_fit + o·σ_base               only when the local correction applies (4.5)
μ     = max(μ, min(0, x))              floor: never earlier than the data can show
μ     = floorDep(μ)                    Train 2 never departs early (as in v1)
```

- **The floor is applied once, after the local offset.** Until 20 Dec the code floored the global mean *before* adding the offset (and then floored again). That differed from the backtest by up to 12.6 min on some rows; the parity check found it (section 9). A regression test now covers it.
- **Why the floor:** the training data records early arrivals as 0, so the fit has never seen `y < 0`. For `x = 0` and Δ = 10 the fitted mean is −20.2 min (backtest output, "Fitted mean at short horizons"); the floor turns that into 0. If the report itself is negative (early), the floor is `x`.
- The Python backtest has no floor. The parity check scored the TS engine with it: the floor is active on 333 of 37,523 test rows and CRPS goes from 24.900 (Python) to 24.886 (TS), so it is slightly beneficial.
- **The intercept −21.4 is real, not an artefact.** On the unseen winter, B+ (no floor) has bias −0.00 min at Δ 5–30 and −0.99 at 30–60, while v1 has −14.56 and −12.61 (bias = actual − predicted, so v1 over-predicts the delay by about 15 min close to the event). Delays reported shortly before CNB tend to shrink on arrival (MODEL_PLAN.md section 3.2, finding 4).

### 4.4 Spread σ and fog

```
σ_base = fog · e^ℓ · Δ^p · (1 + max(0, x))^q       e^ℓ = e^−0.225 ≈ 0.7985
```

`fog` multiplies the drift term (`c·fog·Δ`, section 4.3) and σ, the same way v1 uses it. It is **not fitted**: the data has no fog labels. `fog = 1` means "as fitted on winter data". When `fog ≠ 1`, each source text gets the suffix `, fog ×<value> (not fitted)`. `fog` also multiplies the σ of a leg with no report (section 4.6).

### 4.5 Local vs global

```
chain known AND Δ ≥ localMinDeltaMin (0 in the shipped params):   "local"
  μ = μ_fit + o·σ_base                     then floored as in 4.3
  σ = σ_base · √( s² + (1 − λ)·τ² )

otherwise:                                                         "global"
  μ = μ_fit                                then floored as in 4.3
  σ = σ_base · √( 1 + (1 − λ)·τ² )         λ = chain's λ if the chain is known, else 0
```

- **With the shipped parameters, local corrections always apply when the chain is known.** `localMinDeltaMin = 0` and Δ is never below 5. The threshold was chosen on the 2024-25 validation winter (section 8).
- The threshold is still a parameter, and the code path for it still exists. With a custom value (one test uses 120), a known chain below the threshold gets the global mean and σ, but the chain's λ still lowers the extra variance; that creates a hard step at the threshold.
- Unknown chain: `σ = σ_base · √(1 + τ²) = σ_base · 1.1067`. The extra variance `(1 − λ)·τ²` is "we may not know this route"; it comes from the pooling model, so there is nothing to tune.
- Event time: `predicted = max(sched + μ·1 min, now)` (never in the past, as in v1).

### 4.6 No live report

```
Train 1 (feeder, arrival):
  μ = noData.mean = 38.0 min        σ = noData.sd · fog = 79.0 min (fog = 1)
  source = "history (no live report)"

Train 2 (onward, departure), and alternative candidates:
  μ = 0 (assumed on time)           σ = noData.sd · fog = 79.0 min (fog = 1)
  source = "no live report (assumed on time)"

both: quality = 'none',  staleMin = noObsStaleMin (120),  time = max(sched + μ·1 min, now)
```

- **Feeder prior is quantile-matched** (section 3.3, step 4): median 38.0 min, sd = (p84 − p16) / 2 = 79.0 min. The plain mean and sd (97.3367, 165.1521) are kept in the JSON as `rawMean` and `rawSd` but are not used. It is one pooled value for all trains, fitted on CNB arrivals, and used at any station.
- **A silent onward train is assumed on time.** A late onward train would add slack the traveller cannot count on. Until 20 Dec, v2 used the arrival prior for Train 2 too and predicted it 97 min late, which made connections look safer. The σ for this case still comes from the arrival prior; it is not fitted on departures.

### 4.7 A leg with an actual time

`leg.actual` set: time = actual, σ = 0, quality `fresh`, source `actual time`. Same as v1.

### 4.8 Connection probability

```
slack = (T_B − T_A) / 1 min − T                       T_A, T_B: predicted event times
σ_slack² = σ_A² + σ_B² − 2ρ·σ_A·σ_B                   (floored at 0)
P(holds) = Φ(slack / σ_slack)                         if σ_slack ≥ 1e-9, else 1 if slack ≥ 0, else 0
```

With `ρ = 0` this is exactly v1's formula. `ρ > 0` (fog delays both trains) narrows `σ_slack`.

### 4.9 States (unchanged from v1)

| Rule | Value |
|---|---|
| Quality: `fresh` / `stale` / `blind` | report age ≤ 10 min / ≤ 30 min / > 30 min (age capped at 240) |
| SAFE | P ≥ 0.85 |
| WATCH | P ≥ 0.6 |
| AT_RISK | P ≥ 0.25, else LIKELY_MISSED |
| Blind-data guard | SAFE becomes WATCH if either leg is `blind` or `none` and P < 0.98 (`blindSafeMin`); reason "Live data is too old to call this safe" |
| Final states | BROKEN (any disruption), DONE / MISSED (Train 2 has an actual time): same logic and texts as v1 |

Hysteresis is not part of `assessV2`: use v1's `advance()` (section 6).

### 4.10 Worked example

Recomputed on 20 Dec 2026 by running `projectV2` (current `engineV2.ts`, current `paramsV2.json`) and v1 `assess()`, 2 dp; the values match the formulas above. Train 1: scheduled 10:00 at CNB, reported 30 min late at 08:00, evaluated at 08:00, so Δ = 150.

| | μ (min late) | σ (min) |
|---|---|---|
| v1 (fog = 1) | 33.00 | 6.82 |
| v2, no chain | 28.19 | 32.27 (σ_base 29.16 × 1.1067) |
| v2, chain `PRYJ>CNB` (λ 0.999, offset 0.4489, scale 0.8783) | 41.28 | 25.61 |
| v2, no chain, fog = 1.5 (not fitted) | 37.09 | 48.40 |
| v2, no report (feeder) | 38.00 | 79.00 |

The first three rows are unchanged from 19 Dec: Δ = 150 was already in the local regime, and no coefficient changed.

---

## 5. Parameters file reference

`paramsV2.json` is loaded at build time (`resolveJsonModule`) into `DEFAULT_PARAMS_V2`.

| Field | In JSON | In `ParamsV2` | Value | Meaning |
|---|---|---|---|---|
| `version` | yes | yes | `"v2-cnb-winter-2021-2025"` | Shown in `reasons[]` and `paramsVersion` |
| `fittedOn` | yes | **no** (dropped) | winters `2021-22..2024-25 (Dec-Feb)`, testedOn `2025-26`, thresholdChosenOn `2024-25 (fit on 2021-22..2023-24)`, source yadavsaurabh, trains 134, runs 12045, pairs 70382, transferStation `CNB` | Provenance only |
| `mean.intercept` | yes | yes | −21.3884 | `a` |
| `mean.delayCoef` | yes | yes | 1.0597 | `b`, weight on the live report |
| `mean.deltaCoef` | yes | yes | 0.1186 | `c`, drift in min per min of Δ (× `fog`) |
| `sigma.logScale` | yes | yes | −0.225 | `ℓ` |
| `sigma.deltaExp` | yes | yes | 0.6089 | `p` |
| `sigma.delayExp` | yes | yes | 0.1592 | `q` |
| `deltaRangeMin` | yes | yes | [5, 720] | Δ range of the fit; Δ is clamped to it |
| `tau` | yes | yes | 0.4742 | `τ` |
| `localMinDeltaMin` | yes | yes | 0 | Local corrections only at Δ ≥ this. Chosen on the 2024-25 validation winter; 0 = always local when the chain is known |
| `noData.mean`, `noData.sd` | yes | yes | 38.0, 79.0 | Feeder no-report prior (min), quantile-matched: median and (p84 − p16) / 2. `sd` (× `fog`) is also used for a silent onward train |
| `noData.method` | yes | **no** | `"quantile-matched (median, (p84 - p16) / 2) over CNB arrival delays of all training runs"` | Provenance only |
| `noData.rawMean`, `noData.rawSd` | yes | **no** | 97.3367, 165.1521 | Plain mean and sd of the same delays (the old prior); not used by the engine |
| `chains` | yes (403 entries) | yes | see below | Local corrections |
| `fog` | **no** | yes | 1 (set in code) | Multiplies drift and σ like v1. **Not fitted** |
| `rho` | **no** | yes | 0 (set in code) | `ρ`. Not fitted |
| `states` | **no** | yes | from v1 `DEFAULT_PARAMS`: `freshMaxMin` 10, `blindAfterMin` 30, `staleCapMin` 240, `noObsStaleMin` 120, `safeMin` 0.85, `watchMin` 0.6, `riskMin` 0.25, `blindSafeMin` 0.98 | Quality and state thresholds |

### Chain entries (`ChainParamsV2`)

Key format `REPORT>TRANSFER`, built by `chainKey(reportStation, transferStation)` (trims and upper-cases both). All 403 current keys end in `>CNB`.

```json
"PRYJ>CNB": { "n": 3203, "lambda": 0.999, "offset": 0.4489, "scale": 0.8783 }
```

| Field | Meaning |
|---|---|
| `n` | Training pairs on this chain (one per train-run that reported there). Largest 3203 (`PRYJ>CNB`), smallest 2 |
| `lambda` | Pooling weight `n / (n + k)` |
| `offset` | Chain mean residual × λ, in σ units (positive = later than global predicts) |
| `scale` | Chain σ multiplier, already shrunk toward 1 |

---

## 6. API reference

All exported from `@fog/core`. Everything is pure: no I/O, `now` is always an argument.

| Export | Signature | Notes |
|---|---|---|
| `assessV2` | `(a: LegV2, b: LegV2, transferMin: number, now: number, p: ParamsV2 = DEFAULT_PARAMS_V2) => AssessmentV2` | Same inputs as v1 `assess()`, but `p` is a `ParamsV2` |
| `projectV2` | `(leg: LegV2, now: number, isDeparture: boolean, p?: ParamsV2) => { time, sigma, staleMin, quality, source }` | One leg. The return interface (`ProjV2`) is not exported |
| `rankAlternativesV2` | `(cands: Candidate[], a: Assessment, transferMin: number, now: number, p: ParamsV2 = DEFAULT_PARAMS_V2, opts: { minProb?: number; limit?: number } = {}) => Alternative[]` | Same inputs and output as v1 `rankAlternatives()`. See below |
| `chainKey` | `(reportStation: string, transferStation: string) => string` | `chainKey(' aljn', 'CNB ') === 'ALJN>CNB'` |
| `DEFAULT_PARAMS_V2` | `ParamsV2` | Fitted set from `paramsV2.json`, `fog = 1`, `rho = 0`, v1 state thresholds |
| `LegV2` | `Leg & { chain?: string }` | v1 leg plus the chain key of the station the last report came from |
| `ParamsV2` | interface | Section 5 |
| `ChainParamsV2` | `{ n, lambda, offset, scale }` | Section 5 |
| `AssessmentV2` | `Assessment & { model: 'v2'; paramsVersion: string; paramSourceA: string; paramSourceB: string }` | v1-compatible |

**`rankAlternativesV2`.** Each candidate is projected with `projectV2` as a departure (no live report → assumed on time, section 4.6). Its σ is combined with the feeder's `sigmaA` from the assessment using ρ: `σ = √(σ_A² + σ_cand² − 2ρ·σ_A·σ_cand)`, `P = Φ(slack / σ)`. Disrupted candidates are skipped. Candidates with `P < minProb` (default 0.6) are dropped; the rest are returned earliest first, at most `limit` (default 3). Pass a v2 assessment: a v1 one would mix v1's `sigmaA` with v2 σ for the candidates. Candidates carry no `chain`, so they always use the global model.

### Usage

```ts
import { advance, assessV2, chainKey, DEFAULT_PARAMS_V2, istToEpoch, rankAlternativesV2, type LegV2, type ParamsV2 } from '@fog/core';

const now = istToEpoch('2026-12-18', '08:00');
const a: LegV2 = {
  scheduled: istToEpoch('2026-12-18', '10:00'), // Train 1 arrival at CNB
  delayMin: 30,
  observedAt: now,
  chain: chainKey('ALJN', 'CNB'), // report came from Aligarh
};
const b: LegV2 = { scheduled: istToEpoch('2026-12-18', '11:30'), delayMin: 0, observedAt: now };

const r = assessV2(a, b, 10, now);
r.prob;          // P(connection holds)
r.raw;           // 'SAFE' | 'WATCH' | ...
r.paramSourceA;  // "local ALJN>CNB (λ=1.00)"  (local at any Δ with the shipped params)

const t = advance(undefined, r); // v1 hysteresis works unchanged
const alts = rankAlternativesV2(candidates, r, 10, now); // candidates: Candidate[], as for v1

const foggy: ParamsV2 = { ...DEFAULT_PARAMS_V2, fog: 1.5 }; // not fitted; source gets ", fog ×1.5 (not fitted)"
const correlated: ParamsV2 = { ...DEFAULT_PARAMS_V2, rho: 0.3 }; // what-if only: ρ is not fitted
assessV2(a, b, 10, now, correlated);
```

### `paramSourceA` / `paramSourceB` values

| Value | When |
|---|---|
| `local <chain> (λ=0.99)` | Chain known and Δ ≥ `localMinDeltaMin` (always, with the shipped 0); λ printed with 2 decimals |
| `global` | No `chain` on the leg |
| `global (<chain> has no history)` | `chain` given but not in `chains` |
| `global (<chain>: under <localMinDeltaMin> min, local not used)` | Chain known, Δ below the threshold. Only possible with a custom `localMinDeltaMin > 0` |
| `…, beyond fitted range (720 min)` | Suffix on any of the above when Δ_raw > 720 |
| `…, fog ×<value> (not fitted)` | Suffix on any of the above when `fog ≠ 1` (after the range suffix) |
| `history (no live report)` | Train 1 has no `delayMin`/`observedAt` |
| `no live report (assumed on time)` | Train 2 has no `delayMin`/`observedAt` |
| `actual time` | Leg has `actual` |

`reasons[]` gets one extra line: `Fitted model v2-cnb-winter-2021-2025: Train 1 <sourceA>; Train 2 <sourceB>` (not on BROKEN, DONE or MISSED).

### v1 compatibility

`AssessmentV2` extends v1's `Assessment`, so `advance()` and the UI types accept it. `advance()` takes v1 `Params` for `upgradeMargin` (0.05) and `upgradeStreak` (2); its defaults use the same state thresholds as v2.

---

## 7. v1 vs v2 differences

| Aspect | v1 (`engine.ts`) | v2 (`engineV2.ts`) |
|---|---|---|
| Parameters | Hand-picked | Fitted (CNB, winters 2021-22..2024-25) |
| Mean | `x + 0.02·fog·minsLeft`, minsLeft = now → expected event | `−21.3884 + 1.0597·x + 0.1186·fog·Δ` + chain offset, Δ = report → expected event; floored once at `min(0, x)` |
| Early arrival (Train 1) | Allowed if `x` is negative | Only down to `x` when `x < 0`; never below 0 when `x ≥ 0` |
| σ shape | `fog·√(9 + 1.44·staleMin + 0.25·minsLeft)` | `fog·0.7985·Δ^0.6089·(1 + max(0, x))^0.1592` × pooling factor |
| σ scale | ±6.82 min at 150 min out (fresh) | ±32.27 min at Δ = 150, x = 30, no chain |
| σ vs current delay | Independent | Grows with `x` |
| Staleness | Separate `stalenessCoef² · staleMin` term | Folded into Δ (Δ ≥ time since the report) |
| No data | Delay 0, treated as 120 min stale | Feeder: history prior 38.0 ± 79.0 min (quantile-matched). Onward train: on time ± 79.0 min |
| Route-specific behaviour | None | Partial pooling per chain, at every Δ (threshold 0) |
| `fog` multiplier | Scales drift and σ | Scales drift and σ the same way; **not fitted**, flagged in `paramSource` when ≠ 1 |
| Correlation | Independent legs | `ρ` parameter, 0 by default |
| Provenance | None | `model`, `paramsVersion`, `paramSourceA/B`, extra `reasons[]` line |
| States, blind guard, final states, hysteresis | As listed in section 4.9 | Identical |
| Alternatives | `rankAlternatives()` | `rankAlternativesV2()`: same inputs and output, candidates projected with `projectV2` |

---

## 8. Backtest results

Source: [`research/results/backtest_2025-26_output.txt`](research/results/backtest_2025-26_output.txt). Test = winter 2025-26, 37,523 cases. These numbers score the **Python** implementation; the TS engine's own numbers are in section 9 (parity).

| Set | Description |
|---|---|
| A | v1, fog = 1, scored at staleness 0 (its best case) |
| A' | v1, fog = 1.5 |
| B | Global fitted mean; σ = `e^0.555 · Δ^0.574` |
| B+ | Global fitted mean; σ also grows with current delay (v2's global model) |
| **C** | B+ with local chain corrections at every Δ (**shipped**) |
| C2 | C, local only when Δ ≥ the threshold chosen on the validation winter. The threshold came out at 0, so the row labelled "C2 C, but local only when delta >= 0 min" is identical to C |

Bias = mean(actual − predicted); negative means the model predicts too much delay. Connection metrics use a hypothetical punctual onward train leaving 30, 60, 90, 120 or 180 min after the feeder's scheduled arrival, 10-min transfer (base rate 0.64).

| Set | Bias (min) | MAE (min) | RMSE (min) | CRPS (min) | NLL | 80% coverage | width80 (min) | Brier | Missed despite SAFE |
|---|---|---|---|---|---|---|---|---|---|
| A | 7.787 | 36.484 | 57.106 | 32.248 | 18.041 | 0.272 | 23.862 | 0.1522 | 0.122 |
| A' | 4.384 | 36.631 | 56.254 | 30.805 | 10.030 | 0.370 | 35.792 | 0.1446 | 0.104 |
| B | −8.849 | 39.333 | 55.529 | 28.123 | 5.262 | 0.804 | 120.244 | 0.1289 | 0.035 |
| B+ | −8.849 | 39.333 | 55.529 | 27.692 | 5.223 | 0.831 | 122.491 | 0.1280 | 0.041 |
| **C** | **−5.490** | **35.345** | **50.637** | **24.900** | **5.127** | **0.771** | **96.894** | **0.1154** | **0.038** |

Other C figures: Brier skill vs base rate 0.5176 (A 0.3637); made despite LIKELY_MISSED 0.129 (A 0.191); misses warned at P < 0.6: 0.894 (A 0.780).

**Calibration of C** (predicted → observed share made; printed under the C2 label): 0.018 → 0.049, 0.249 → 0.419, 0.550 → 0.687, 0.853 → 0.865, 0.983 → 0.971. Mid-range probabilities are too low (too pessimistic). For A: 0.006 → 0.164, 0.853 → 0.655, 0.996 → 0.882.

### Threshold selection (validation winter, test winter not used)

Fit on 2021-22..2023-24 (39,476 pairs), score on 2024-25 (30,906 pairs). Lowest Brier wins.

| Threshold (min) | Validation Brier | Validation CRPS (min) |
|---|---|---|
| **0** (selected) | **0.1088** | **22.4849** |
| 30 | 0.1089 | 22.5078 |
| 60 | 0.1093 | 22.6346 |
| 90 | 0.1098 | 22.7238 |
| 120 | 0.1102 | 22.8305 |
| 180 | 0.1104 | 22.9026 |
| 240 | 0.1098 | 22.8445 |
| 10000 (never local) | 0.1219 | 25.3270 |

The differences between 0 and 120 min are small (Brier 0.1088 vs 0.1102); using local corrections at all matters much more (never-local 0.1219).

**History.** The 19 Dec version shipped "C2" with local corrections only at Δ ≥ 120 min (test CRPS 24.838, Brier 0.1149, 80% coverage 0.778, missed despite SAFE 0.040). The 120-min threshold was chosen *after* looking at the per-horizon test results below, so its small gain over C was overfitted to the test winter. On 20 Dec the threshold was re-chosen on the validation winter without touching the test winter; 120 min did not win there, so it was replaced by 0 (model C). The threshold remains a parameter (section 4.5).

### By horizon (bias / 80% coverage / CRPS)

| Δ (min) | n | A | B+ | C (shipped) |
|---|---|---|---|---|
| 5–30 | 1,001 | −14.56 / 0.09 / 13.19 | −0.00 / 0.70 / 6.65 | −8.91 / 0.73 / 8.36 |
| 30–60 | 1,424 | −12.61 / 0.27 / 13.82 | −0.99 / 0.76 / 9.93 | −9.90 / 0.69 / 10.71 |
| 60–120 | 3,866 | −12.38 / 0.23 / 18.45 | −5.51 / 0.79 / 13.87 | −11.56 / 0.74 / 13.71 |
| 120–240 | 7,365 | −1.96 / 0.26 / 22.40 | −3.16 / 0.83 / 18.91 | −7.79 / 0.80 / 17.26 |
| 240–360 | 6,949 | 0.92 / 0.28 / 27.75 | −11.90 / 0.87 / 24.71 | −11.04 / 0.82 / 23.16 |
| 360–720 | 16,918 | 22.50 / 0.29 / 44.21 | −12.02 / 0.84 / 38.64 | −0.25 / 0.75 / 33.67 |

Findings:

1. **v1 is overconfident at every horizon** (coverage 0.09 to 0.29) and over-predicts the delay by 12 to 15 min under 2 h.
2. **On the test winter, local corrections hurt close to the event.** At 5–30 min C has bias −8.91 and CRPS 8.36 vs B+ −0.00 and 6.65; at 30–60 min CRPS 10.71 vs 9.93. The shipped model keeps them there anyway, because the threshold is chosen on the validation winter, not the test winter. This is a known cost of the shipped model at short horizons.
3. **Local corrections help far out.** At 360–720 min C cuts the bias from −12.02 to −0.25 and CRPS from 38.64 to 33.67.
4. Remaining bias (−5.490 overall, about −11 at 240–360) points to a season shift: the test winter was less delayed than the training winters.

Backtest limits (MODEL_PLAN.md section 3.2): punctual hypothetical onward train, v1 scored at staleness 0, several correlated cases per run, no confidence intervals, no fog labels, Normal distribution on data floored at 0. The Python backtest has no mean floor; the parity check (section 9) scores the TS engine with it.

---

## 9. Tests and parity

### Unit tests

`packages/core/src/engineV2.test.ts`, 24 tests. They check formulas and behaviour, not accuracy (accuracy comes from the Python backtest and the parity check).

| Group | Tests | What they check |
|---|---|---|
| `engineV2 parameters` | 3 | The JSON loads (`version` starts `v2-`, > 400 chains, `localMinDeltaMin` equals the JSON value, `delayCoef` ≈ 1.06, `rho` 0, `fog` 1); the no-data prior is quantile-matched (`noData.mean` equals the JSON value and is below `rawMean`); `chainKey` trims and upper-cases |
| `projectV2 formulas` | 11 | Global mean and σ match the formula with `√(1 + τ²)`; local mean and σ used for a known chain; local not used at Δ = 60 with custom params `localMinDeltaMin` 120 (σ uses the chain's λ); floor applied once, after the local offset (regression); `fog` 1.5 scales σ by 1.5, moves the mean later and is labelled "not fitted"; an older report gives a wider σ and `blind`; no report on the feeder uses the prior and `none`; no report on the onward train is assumed on time; floor at `min(0, x)` for arrivals and at 0 for departures; never predicts in the past; Δ > 720 flagged |
| `assessV2` | 7 | `P = Φ(slack / √(σA² + σB² − 2ρσAσB))`, `model = 'v2'`, provenance reason present; ρ > 0 narrows `sigmaMin`; more slack raises P; v2 σ > 3× v1 σ at long horizons; never SAFE on missing data unless P ≥ 0.98; BROKEN / DONE / MISSED as v1; output works with v1 `advance()` |
| `rankAlternativesV2` | 3 | Keeps catchable candidates (P ≥ 0.6), earliest first, skips disrupted ones; drops a candidate that leaves before the feeder can plausibly arrive; a candidate with no live report is assumed to leave on time (quality `none`) |

### Parity check (TS engine vs Python backtest)

[`research/parity.ts`](research/parity.ts) runs `projectV2` over every test-winter case written by `backtest.py`'s fourth argument (`npx tsx research/parity.ts research/data/test_pairs_c2.csv`). The CSV is written under the git-ignored `research/data/` and is derived from third-party data. Output: [`research/results/parity_2025-26_output.txt`](research/results/parity_2025-26_output.txt).

| Check | Result |
|---|---|
| Rows | 37,523 (all test-winter cases) |
| Rows where the TS floor is active / clamped to now | 333 / 113 |
| Agreement where floor and clamp don't apply | mean within 0.0505 min, σ within 0.035% |
| CRPS (min), TS vs Python | 24.886 vs 24.900 |
| 80% coverage, TS vs Python | 0.7707 vs 0.7706 |
| Brier (connection), TS vs Python | 0.1154 vs 0.1154 |

So the TS engine reproduces the backtest, and its floor is slightly beneficial. The check found the floor-placement bug fixed on 20 Dec (section 4.3).

### Verification on 20 Dec 2026

| Check | Result |
|---|---|
| `vitest` (all workspaces) | 62/62 passed across 5 files: engine 22, engineV2 24, core 5, backend 10, scripts 1 |
| `tsc` typecheck | Passed in all workspaces |
| Core and backend builds | Passed. The backend esbuild bundles (`api.js` 107.7 kB, `checker.js` 44.5 kB) contain the v2 params as unused code (esbuild does not tree-shake them). Harmless; no behaviour change |
| Web build | Passed with a placeholder `VITE_API_URL` (the build requires one on purpose). Web bundle unchanged: same index chunk hash, 81.55 kB gzip, v2 params not in it |
| `sam validate --lint` | **Not run**: SAM CLI is not installed on this machine |

---

## 10. Design decisions

| Decision | Why | What it fixes | What it doesn't fix |
|---|---|---|---|
| **Fit parameters on data** | Hand-picked σ was about 4× too small | Overconfidence: 80% coverage 0.272 → 0.771; false SAFE 0.122 → 0.038 | Season shift (C bias −5.490); fitted for CNB winters only |
| **Live report at full weight** (`b` = 1.0597, no pull toward history) | Late trains stay late (MODEL_PLAN.md 3.1 and 3.2) | Avoids under-predicting delays (the rejected mean-reverting model) | Very long horizons, no-fog conditions: not tested |
| **Keep the −21.4 intercept** | It is real: B+ bias ≈ 0 at 5–30 min | v1's ~15-min over-prediction close to the event | Fit cannot see early arrivals (hence the floor) |
| **Floor the mean at `min(0, x)` once, after the local offset; departures at 0** | Training data records early arrivals as 0 | Impossible predictions such as "20 min early" for an on-time train near CNB. Parity: active on 333 test rows, CRPS 24.900 → 24.886 | Real early arrivals |
| **σ grows with Δ^0.6089 and (1 + x)^0.1592** (B+) | Maximum likelihood; late trains are less predictable | Too-narrow ranges far out or for very late trains | Skewed delays (Normal is an approximation). B vs B+ difference is small and not shown to be significant |
| **Staleness folded into Δ** (Δ ≥ time since report) | The fit measures uncertainty from report time to event; a separate staleness term would double-count | Old reports get wide σ without a hand-picked staleness coefficient | The rule itself was not backtested; the fit's Δ used the *actual* arrival time, the engine uses `sched + x` |
| **Partial pooling (λ) instead of hard gates** | Hard switches cause probability jumps; small chains are noisy | Route quirks; small chains shrink smoothly toward global | Chains are pooled across trains; no per-train level |
| **Extra variance `(1 − λ)·τ²`** instead of a tuned penalty κ | Derived from the pooling model | Unknown or new routes are less certain, without double-counting | Assumes chains differ by a common τ |
| **Local-correction threshold chosen on a validation winter → 0** (replaces "local only at Δ ≥ 120") | The 120-min rule was picked after seeing test results; choosing on 2024-25 removes that leakage | No test-set leakage; no hard step at 120 min; validation Brier 0.1088 (120 min: 0.1102; never local: 0.1219) | On the test winter, local corrections still hurt under 60 min (5–30 min CRPS 8.36 vs B+ 6.65) |
| **Quantile-matched no-data prior** (median 38.0, sd 79.0) | Delays are right-skewed; the plain mean/sd (97.3367 / 165.1521) put the centre far too late | A silent feeder is no longer predicted ~97 min late | One pooled value for all trains and stations; not per train; Normal shape still symmetric |
| **Silent onward train assumed on time** | A late onward train adds slack the traveller cannot count on | v2 no longer predicts a silent Train 2 97 min late, which made connections look safer | σ (79.0 min) still comes from the arrival prior; not fitted on departures |
| **`fog` supported but not fitted** (default 1) | Keeps the trip's fog setting and the Lab slider meaningful, as in v1 | v2 now reacts to fog; `paramSource` says "not fitted" when ≠ 1 | No fog labels in the data; the 1.5× etc. effect is v1's assumption, not measured |
| **ρ as a parameter, default 0** | Fog delays both trains; independence over-states uncertainty | Makes correlation possible to switch on later | Not fitted: needs real two-train pairs from pjay-in |
| **Reuse v1 thresholds, blind guard, `advance()`** | Thresholds were not re-derived; keeps behaviour comparable | Same state semantics and no flapping | Thresholds are still hand-picked (MODEL_PLAN.md section 6, step 7) |
| **Separate module, same output shape, not wired in** | `engine.ts` is frozen; demo depends on v1; deadline 20 Dec 2026; wider σ would change the demo's state sequence | Safe side-by-side comparison, easy rollback | Nothing in production benefits yet |

---

## 11. Limitations and known gaps

- **Corridor and season.** Fitted on trains through CNB, Dec–Feb only. At any other transfer station, or outside winter, the values are an extrapolation. `paramSource` only says `global` (or `global (<chain> has no history)`) there; it does not explicitly say "outside the fitted corridor". Only Δ > 720 is flagged as `beyond fitted range`.
- **Departure leg.** Train 2 and alternative candidates use the model fitted on *arrivals* at CNB, including the no-report σ. This is an assumption, not a fit.
- **No-data prior is pooled.** One quantile-matched value for all trains and stations; no per-train prior yet.
- **ρ = 0.** Not fitted from real two-train pairs.
- **`fog` is not fitted.** It is supported (section 4.4), but no visibility labels were used.
- **Normal on skewed, zero-floored data.** No log-scale or quantile version yet.
- **Season shift.** Test winter less delayed than training; C's probabilities in the 0.15 to 0.55 bins are too low by 0.127 to 0.183 (calibration table in the output file).
- **Short horizons.** On the test winter, local corrections are worse than global below 60 min (section 8, finding 2); the validation winter chose to use them anyway.
- **No fog labels** per case.
- **No confidence intervals** on any backtest metric.
- **No `chain` from the provider.** The simulator's observations have no report station, so `chain` cannot be set in the live system and every leg would run on global parameters today.
- **The web app calls v1 directly.** `apps/web/src/lib/api.ts` and `apps/web/src/pages/LabPage.tsx` import v1 `assess()`.
- **Effect on the demo scenarios is not measured.** No scenario replay has been run with v2. v2's wider σ makes SAFE rarer, so `dense-fog`'s SAFE → WATCH → AT_RISK sequence would differ. This is why v2 is not live.
- **Unused code in backend bundles.** The v2 params are bundled into `api.js` and `checker.js` without being used (section 9). No behaviour change.
- **Data rights.** The fit uses `yadavsaurabh/indian-railways-runs` (GPL-3.0), whose upstream reuse rights are unclear (MODEL_PLAN.md section 2). The parity CSV is derived from it and stays out of git.

---

## 12. How to wire it in later (proposal only)

**Not implemented. Needs human approval** (AGENTS.md: engine changes, API contract changes). Suggested order:

1. **Flag.** An env variable in the checker and API, e.g. `RISK_ENGINE=v1 | shadow | v2` (default `v1`). In `shadow`, run both engines, keep v1 for state and alerts, and log v2's `prob`, `raw` and `paramSourceA/B` in the per-trip JSON line. Under v2, use `p = { ...DEFAULT_PARAMS_V2, fog: trip.fog }` and `rankAlternativesV2(candidates, asmtV2, transferMin, now, p)`.
2. **Pass `chain` on legs.** The provider's `Observation` needs the station the last report came from; `toLeg()` then sets `chain = chainKey(reportStation, transferStation)`. Without it v2 runs global only.
3. **Frontend.** `apps/web/src/lib/api.ts` and `apps/web/src/pages/LabPage.tsx` call v1 `assess()` directly; they need the same switch, or the UI and backend will disagree.
4. **API contract.** `lastAssessment` and `GET /trips/{id}` would carry the extra fields (`model`, `paramsVersion`, `paramSourceA/B`). Additive, but section 6 of AGENTS.md requires approval.
5. **Backtest gate before switching.** Re-run the backtest and the parity check after any refit; v2 must keep beating v1 on Brier, CRPS and coverage on held-out data, with the threshold chosen without the test winter.
6. **Re-record demo expectations.** Re-run the scenario replays (`dense-fog` must still show a sensible sequence and one alert per worsening; expect SAFE to be rarer), update the backend scenario tests, `HowToRunTheDemo.md` and the video script.

---

## 13. Changelog

| Date | Change |
|---|---|
| 19 Dec 2026 | **v2 added, core only.** `engineV2.ts`, `engineV2.test.ts` (17 tests), `paramsV2.json` (model C2: global B+, 403 chains, local at Δ ≥ 120 min), export from `@fog/core`. `backtest.py` includes model C2 and the params-export argument. Not wired into the checker, API or UI; v1 remains live. |
| 20 Dec 2026 | **Leakage removed and gaps closed, still core only.** Local-correction threshold chosen on the 2024-25 validation winter → `localMinDeltaMin = 0` (model C; the 120-min C2 was chosen on the test winter and is superseded). Quantile-matched no-data prior (38.0 ± 79.0; raw 97.3367 / 165.1521 kept in the JSON) for the feeder; a silent onward train is assumed on time. `fog` added to `ParamsV2` (default 1, not fitted, flagged in `paramSource`). Mean floor moved to once, after the local offset (bug found by the parity check). `rankAlternativesV2` added. `backtest.py` 4th argument and `research/parity.ts` added (TS CRPS 24.886 vs Python 24.900). `engineV2.test.ts` now 24 tests; vitest 62/62. Not wired into the checker, API or UI; v1 remains live. |
