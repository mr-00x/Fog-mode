# Risk engine v2: technical reference

Detailed companion to [MODEL_V2_BRIEF.md](MODEL_V2_BRIEF.md) (short version) and [MODEL_PLAN.md](MODEL_PLAN.md) (full research plan).
Code: [`packages/core/src/engineV2.ts`](packages/core/src/engineV2.ts). Parameters: [`packages/core/src/paramsV2.json`](packages/core/src/paramsV2.json). Fit and backtest: [`research/`](research/README.md).

---

## 1. Summary

**What it is.** v2 is a second risk engine with the same inputs and output shape as v1 (`assess()` in `engine.ts`), but with **parameters fitted on real data** instead of hand-picked ones. Per train it predicts the delay at the transfer station as `Normal(μ, σ)`, with a global fitted model plus per-route ("chain") corrections, then computes `P(connection holds)` exactly as v1 does (plus an optional correlation `ρ`).

**Status (19 Dec 2026).** Core module only.

- Lives in `packages/core/src/engineV2.ts`, exported from `@fog/core` through `packages/core/src/index.ts`.
- **Not used by the checker, the API or the UI.** The live system still runs v1. This was an explicit choice ("core module only"): the hackathon deadline is 20 Dec 2026 and the demo depends on v1's behaviour.
- `engine.ts` is untouched (frozen, AGENTS.md golden rule 1).

**Headline backtest** (fit on winters 2021-22 to 2024-25, scored on the unseen winter 2025-26; v1 = model A, shipped v2 = model C2; full table in section 8):

| Metric | v1 (A, fog = 1) | v2 (C2) | Better |
|---|---|---|---|
| 80% range contains the actual delay | 0.272 | 0.778 | closer to 0.80 |
| CRPS (min) | 32.248 | 24.838 | lower |
| Brier, "connection made?" | 0.1522 | 0.1149 | lower |
| Missed despite SAFE (P ≥ 0.85) | 0.122 | 0.040 | lower |

---

## 2. Why v2 exists

Every value in v1's `DEFAULT_PARAMS` (`sigma0 = 3`, `stalenessCoef = 1.2`, `horizonCoef = 0.5`, `driftPerMin = 0.02`, thresholds) is hand-picked. Nothing fitted them to data (MODEL_PLAN.md section 1).

The backtest (MODEL_PLAN.md section 3.2) scored v1 on 37,523 real cases from an unseen winter:

- **v1 is badly overconfident.** Its 80% ranges contained the real delay **27%** of the time (cov80 = 0.272). Its average 80% range is ±12 min (width80 = 23.862 min), against ±49 min for C2 (width80 = 97.871 min).
- Its typical error is not the main problem: MAE 36.484 min (v1) vs 35.258 min (C2).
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

403 of the 416 training chains have at least 2 pairs and get a local entry in `paramsV2.json`.

### 3.3 How the fit works

1. **Mean:** ordinary least squares, `y ~ a + b·x + c·Δ`.
2. **σ (model B+):** Gaussian maximum likelihood on the OLS residuals, `log σ = ℓ + p·log Δ + q·log(1 + x)` (Nelder–Mead).
3. **Local chain corrections (partial pooling, method of moments)** on standardised residuals `r = (y − μ)/σ`:
   - `τ²` = between-chain variance of the chain means of `r`, minus the expected sampling noise.
   - `λ = n / (n + k)` with `k = s²_within / τ²`, where `s²_within` is the pooled within-chain variance of `r`. `k` is one constant for all chains, so `λ` depends only on `n`.
   - `offset = λ · mean(r on this chain)`.
   - `scale` = chain RMS of `(r − offset)`, shrunk toward 1 on the log scale with its own pooling weight (not stored).
4. **No-data prior:** mean and standard deviation of `y` over all training runs (one CNB arrival per train-run).
5. **Export (model C2):** the third CLI argument writes the JSON (section 3.4).

### 3.4 Regenerating `paramsV2.json`

Needs Python 3.10+ with `pandas`, `numpy`, `scipy`, `pyarrow`, plus `curl` and `bash` (Git Bash on Windows). From the repo root:

```bash
# 1. Download the data (~540 MB into research/data/, git-ignored)
bash research/fetch_data.sh

# 2. Fit, backtest, and write the parameter file (third argument = params JSON out)
python -I research/backtest.py research/data/trains research/results research/results/params_v2.json \
  > research/results/backtest_2025-26_output.txt

# 3. Copy into the core package (the two files are currently byte-identical)
cp research/results/params_v2.json packages/core/src/paramsV2.json

# 4. Check
npx vitest run packages/core/src/engineV2.test.ts
npm run typecheck
```

Notes:

- The script writes `research/results/backtest_metrics.csv`; the saved copy in the repo is named `backtest_2025-26_metrics.csv`.
- `version` (`"v2-cnb-winter-2021-2025"`) is a hard-coded string in `backtest.py`. Change it when the data or the method changes.
- The parameter test asserts `delayCoef ≈ 1.06` (2 dp), `localMinDeltaMin = 120` and more than 400 chains. A refit that moves these fails the test on purpose; update the test deliberately.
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
μ_fit = a + b·x + c·Δ
μ     = max(μ_fit, min(0, x))          floor: never earlier than the data can show
μ     = floorDep(μ)                    Train 2 never departs early (as in v1)
```

- **Why the floor:** the training data records early arrivals as 0, so the fit has never seen `y < 0`. For `x = 0` and Δ = 10 the fitted mean is −20.2 min (backtest output, "Fitted mean at short horizons"); the floor turns that into 0. If the report itself is negative (early), the floor is `x`.
- **The intercept −21.4 is real, not an artefact.** On the unseen winter, B+ (no floor) has bias −0.00 min at Δ 5–30 and −0.99 at 30–60, while v1 has −14.56 and −12.61 (bias = actual − predicted, so v1 over-predicts the delay by about 15 min close to the event). Delays reported shortly before CNB tend to shrink on arrival (MODEL_PLAN.md section 3.2, finding 4).

### 4.4 Spread σ

```
σ_base = e^ℓ · Δ^p · (1 + max(0, x))^q            e^ℓ = e^−0.225 ≈ 0.7985
```

### 4.5 Local vs global (model C2)

```
chain known AND Δ ≥ 120 (localMinDeltaMin):        "local"
  μ = floorDep( max( μ + o·σ_base , min(0, x) ) )
  σ = σ_base · √( s² + (1 − λ)·τ² )

otherwise:                                          "global"
  σ = σ_base · √( 1 + (1 − λ)·τ² )                  λ = chain's λ if the chain is known, else 0
  μ unchanged
```

- Unknown chain: `σ = σ_base · √(1 + τ²) = σ_base · 1.1067`. The extra variance `(1 − λ)·τ²` is "we may not know this route"; it comes from the pooling model, so there is nothing to tune.
- Known chain under 120 min: global mean and σ, but the chain's λ still lowers the extra variance.
- Event time: `predicted = max(sched + μ·1 min, now)` (never in the past, as in v1).

### 4.6 No live report

```
μ = floorDep(noData.mean) = 97.3367 min
σ = noData.sd             = 165.1521 min
quality = 'none',  staleMin = noObsStaleMin (120),  source = "history (no live report)"
```

The same prior is used for Train 1 and Train 2, at any station.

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

Computed by hand from the `paramsV2.json` values with the formulas above (2 dp). Train 1: scheduled 10:00 at CNB, reported 30 min late at 08:00, evaluated at 08:00, so Δ = 150.

| | μ (min late) | σ (min) |
|---|---|---|
| v1 (fog = 1) | 33.00 | 6.82 |
| v2, no chain | 28.19 | 32.27 (σ_base 29.16 × 1.1067) |
| v2, chain `PRYJ>CNB` (λ 0.999, offset 0.4489, scale 0.8783) | 41.28 | 25.61 |

---

## 5. Parameters file reference

`paramsV2.json` is loaded at build time (`resolveJsonModule`) into `DEFAULT_PARAMS_V2`.

| Field | In JSON | In `ParamsV2` | Value | Meaning |
|---|---|---|---|---|
| `version` | yes | yes | `"v2-cnb-winter-2021-2025"` | Shown in `reasons[]` and `paramsVersion` |
| `fittedOn` | yes | **no** (dropped) | winters `2021-22..2024-25 (Dec-Feb)`, validatedOn `2025-26`, source yadavsaurabh, trains 134, runs 12045, pairs 70382, transferStation `CNB` | Provenance only |
| `mean.intercept` | yes | yes | −21.3884 | `a` |
| `mean.delayCoef` | yes | yes | 1.0597 | `b`, weight on the live report |
| `mean.deltaCoef` | yes | yes | 0.1186 | `c`, drift in min per min of Δ |
| `sigma.logScale` | yes | yes | −0.225 | `ℓ` |
| `sigma.deltaExp` | yes | yes | 0.6089 | `p` |
| `sigma.delayExp` | yes | yes | 0.1592 | `q` |
| `deltaRangeMin` | yes | yes | [5, 720] | Δ range of the fit; Δ is clamped to it |
| `tau` | yes | yes | 0.4742 | `τ` |
| `localMinDeltaMin` | yes | yes | 120 | Local corrections only at Δ ≥ this |
| `noData.mean`, `noData.sd` | yes | yes | 97.3367, 165.1521 | No-report prior (min) |
| `chains` | yes (403 entries) | yes | see below | Local corrections |
| `rho` | **no** | yes | 0 (set in code) | `ρ` |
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
| `chainKey` | `(reportStation: string, transferStation: string) => string` | `chainKey(' aljn', 'CNB ') === 'ALJN>CNB'` |
| `DEFAULT_PARAMS_V2` | `ParamsV2` | Fitted set from `paramsV2.json`, `rho = 0`, v1 state thresholds |
| `LegV2` | `Leg & { chain?: string }` | v1 leg plus the chain key of the station the last report came from |
| `ParamsV2` | interface | Section 5 |
| `ChainParamsV2` | `{ n, lambda, offset, scale }` | Section 5 |
| `AssessmentV2` | `Assessment & { model: 'v2'; paramsVersion: string; paramSourceA: string; paramSourceB: string }` | v1-compatible |

### Usage

```ts
import { advance, assessV2, chainKey, DEFAULT_PARAMS_V2, istToEpoch, type LegV2, type ParamsV2 } from '@fog/core';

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
r.paramSourceA;  // "local ALJN>CNB (λ=1.00)"  (Δ = 150 ≥ 120)

const t = advance(undefined, r); // v1 hysteresis works unchanged

const correlated: ParamsV2 = { ...DEFAULT_PARAMS_V2, rho: 0.3 }; // what-if only: ρ is not fitted
assessV2(a, b, 10, now, correlated);
```

### `paramSourceA` / `paramSourceB` values

| Value | When |
|---|---|
| `local <chain> (λ=0.99)` | Chain known and Δ ≥ 120; λ printed with 2 decimals |
| `global` | No `chain` on the leg |
| `global (<chain> has no history)` | `chain` given but not in `chains` |
| `global (<chain>: under 120 min, local not used)` | Chain known, Δ < 120 |
| `…, beyond fitted range (720 min)` | Suffix on any of the above when Δ_raw > 720 |
| `history (no live report)` | No `delayMin`/`observedAt` |
| `actual time` | Leg has `actual` |

`reasons[]` gets one extra line: `Fitted model v2-cnb-winter-2021-2025: Train 1 <sourceA>; Train 2 <sourceB>` (not on BROKEN, DONE or MISSED).

### v1 compatibility

`AssessmentV2` extends v1's `Assessment`, so `advance()` and the UI types accept it. `advance()` takes v1 `Params` for `upgradeMargin` (0.05) and `upgradeStreak` (2); its defaults use the same state thresholds as v2.

---

## 7. v1 vs v2 differences

| Aspect | v1 (`engine.ts`) | v2 (`engineV2.ts`) |
|---|---|---|
| Parameters | Hand-picked | Fitted (CNB, winters 2021-22..2024-25) |
| Mean | `x + 0.02·fog·minsLeft`, minsLeft = now → expected event | `−21.3884 + 1.0597·x + 0.1186·Δ`, Δ = report → expected event; floored at `min(0, x)` |
| Early arrival (Train 1) | Allowed if `x` is negative | Only down to `x` when `x < 0`; never below 0 when `x ≥ 0` |
| σ shape | `fog·√(9 + 1.44·staleMin + 0.25·minsLeft)` | `0.7985·Δ^0.6089·(1 + max(0, x))^0.1592` × pooling factor |
| σ scale | ±6.82 min at 150 min out (fresh) | ±32.27 min at Δ = 150, x = 30, no chain |
| σ vs current delay | Independent | Grows with `x` |
| Staleness | Separate `stalenessCoef² · staleMin` term | Folded into Δ (Δ ≥ time since the report) |
| No data | Delay 0, treated as 120 min stale | History prior: 97.3367 ± 165.1521 min |
| Route-specific behaviour | None | Partial pooling per chain, Δ ≥ 120 only |
| `fog` multiplier | Scales drift and σ | **Ignored** (no `fog` in `ParamsV2`) |
| Correlation | Independent legs | `ρ` parameter, 0 by default |
| Provenance | None | `model`, `paramsVersion`, `paramSourceA/B`, extra `reasons[]` line |
| States, blind guard, final states, hysteresis | As listed in section 4.9 | Identical |
| Alternatives | `rankAlternatives()` | None yet (see section 12) |

---

## 8. Backtest results

Source: [`research/results/backtest_2025-26_output.txt`](research/results/backtest_2025-26_output.txt). Test = winter 2025-26, 37,523 cases.

| Set | Description |
|---|---|
| A | v1, fog = 1, scored at staleness 0 (its best case) |
| A' | v1, fog = 1.5 |
| B | Global fitted mean; σ = `e^0.555 · Δ^0.574` |
| B+ | Global fitted mean; σ also grows with current delay (v2's global model) |
| C | B+ with local chain corrections at every Δ |
| **C2** | C, local only when Δ ≥ 120 min (**shipped**) |

Bias = mean(actual − predicted); negative means the model predicts too much delay. Connection metrics use a hypothetical punctual onward train leaving 30, 60, 90, 120 or 180 min after the feeder's scheduled arrival, 10-min transfer (base rate 0.64).

| Set | Bias (min) | MAE (min) | CRPS (min) | 80% coverage | Brier | Missed despite SAFE |
|---|---|---|---|---|---|---|
| A | 7.787 | 36.484 | 32.248 | 0.272 | 0.1522 | 0.122 |
| A' | 4.384 | 36.631 | 30.805 | 0.370 | 0.1446 | 0.104 |
| B | −8.849 | 39.333 | 28.123 | 0.804 | 0.1289 | 0.035 |
| B+ | −8.849 | 39.333 | 27.692 | 0.831 | 0.1280 | 0.041 |
| C | −5.490 | 35.345 | 24.900 | 0.771 | 0.1154 | 0.038 |
| **C2** | **−4.291** | **35.258** | **24.838** | **0.778** | **0.1149** | **0.040** |

Other C2 figures: Brier skill vs base rate 0.5197 (A 0.3637); made despite LIKELY_MISSED 0.126 (A 0.191); misses warned at P < 0.6: 0.889 (A 0.780).

**Calibration of C2** (predicted → observed share made): 0.018 → 0.045, 0.249 → 0.407, 0.550 → 0.679, 0.853 → 0.858, 0.983 → 0.970. Mid-range probabilities are too low (too pessimistic). For A: 0.006 → 0.164, 0.853 → 0.655, 0.996 → 0.882.

### By horizon (bias / 80% coverage / CRPS)

| Δ (min) | n | A | B+ | C | C2 |
|---|---|---|---|---|---|
| 5–30 | 1,001 | −14.56 / 0.09 / 13.19 | −0.00 / 0.70 / 6.65 | −8.91 / 0.73 / 8.36 | −0.00 / 0.70 / 6.65 |
| 30–60 | 1,424 | −12.61 / 0.27 / 13.82 | −0.99 / 0.76 / 9.93 | −9.90 / 0.69 / 10.71 | −0.99 / 0.77 / 9.91 |
| 60–120 | 3,866 | −12.38 / 0.23 / 18.45 | −5.51 / 0.79 / 13.87 | −11.56 / 0.74 / 13.71 | −5.51 / 0.80 / 13.84 |
| 120–240 | 7,365 | −1.96 / 0.26 / 22.40 | −3.16 / 0.83 / 18.91 | −7.79 / 0.80 / 17.26 | −7.79 / 0.80 / 17.26 |
| 240–360 | 6,949 | 0.92 / 0.28 / 27.75 | −11.90 / 0.87 / 24.71 | −11.04 / 0.82 / 23.16 | −11.04 / 0.82 / 23.16 |
| 360–720 | 16,918 | 22.50 / 0.29 / 44.21 | −12.02 / 0.84 / 38.64 | −0.25 / 0.75 / 33.67 | −0.25 / 0.75 / 33.67 |

Findings:

1. **v1 is overconfident at every horizon** (coverage 0.09 to 0.29) and over-predicts the delay by 12 to 15 min under 2 h.
2. **Local corrections hurt close to the event.** At 5–30 min C has bias −8.91 and CRPS 8.36 vs B+ 0.00 and 6.65. This is why C2 uses global below 120 min.
3. **Local corrections help far out.** At 360–720 min C/C2 cut the bias from −12.02 to −0.25 and CRPS from 38.64 to 33.67.
4. **C2 vs C is a small gain overall** (CRPS 24.900 → 24.838, Brier 0.1154 → 0.1149), with slightly more SAFE calls missed (0.038 → 0.040). At 60–120 min C2 has a better bias and coverage than C but a slightly worse CRPS (13.84 vs 13.71).
5. **Test-set leakage:** the 120-min threshold was chosen *after* looking at these per-horizon test results. C2's small gain over C is therefore slightly optimistic. A clean check needs another held-out winter.
6. Remaining bias (−4.291 overall, about −11 at 240–360) points to a season shift: the test winter was less delayed than the training winters.

Backtest limits (MODEL_PLAN.md section 3.2): punctual hypothetical onward train, v1 scored at staleness 0, several correlated cases per run, no confidence intervals, no fog labels, Normal distribution on data floored at 0.

---

## 9. Tests

`packages/core/src/engineV2.test.ts`, 17 tests. They check formulas and behaviour, not accuracy (accuracy comes from the Python backtest).

| Group | Tests | What they check |
|---|---|---|
| `engineV2 parameters` | 2 | The JSON loads (`version` starts `v2-`, > 400 chains, `localMinDeltaMin` 120, `delayCoef` ≈ 1.06, `rho` 0); `chainKey` trims and upper-cases |
| `projectV2 formulas` | 8 | Global mean and σ match the formula with `√(1 + τ²)`; local mean and σ used for a known chain at Δ ≥ 120; local not used at Δ = 60 (σ uses the chain's λ); an older report gives a wider σ and `blind`; no report uses the prior and `none`; floor at `min(0, x)` for arrivals and at 0 for departures; never predicts in the past; Δ > 720 flagged |
| `assessV2` | 7 | `P = Φ(slack / √(σA² + σB² − 2ρσAσB))`, `model = 'v2'`, provenance reason present; ρ > 0 narrows `sigmaMin`; more slack raises P; v2 σ > 3× v1 σ at long horizons; never SAFE on missing data unless P ≥ 0.98; BROKEN / DONE / MISSED as v1; output works with v1 `advance()` |

### Verification on 19 Dec 2026

| Check | Result |
|---|---|
| `vitest` (all workspaces) | 55/55 passed, 17 of them in `engineV2.test.ts` |
| `tsc` typecheck | Passed in all workspaces |
| Core and backend builds | Passed |
| Web build | Passed with a placeholder `VITE_API_URL` (the build requires one on purpose) |
| `sam validate --lint` | **Not run**: SAM CLI is not installed on this machine |

---

## 10. Design decisions

| Decision | Why | What it fixes | What it doesn't fix |
|---|---|---|---|
| **Fit parameters on data** | Hand-picked σ was about 4× too small | Overconfidence: 80% coverage 0.272 → 0.778; false SAFE 0.122 → 0.040 | Season shift (C2 bias −4.291); fitted for CNB winters only |
| **Live report at full weight** (`b` = 1.0597, no pull toward history) | Late trains stay late (MODEL_PLAN.md 3.1 and 3.2) | Avoids under-predicting delays (the rejected mean-reverting model) | Very long horizons, no-fog conditions: not tested |
| **Keep the −21.4 intercept** | It is real: B+ bias ≈ 0 at 5–30 min | v1's ~15-min over-prediction close to the event | Fit cannot see early arrivals (hence the floor) |
| **Floor the mean at `min(0, x)`; departures at 0** | Training data records early arrivals as 0 | Impossible predictions such as "20 min early" for an on-time train near CNB | Real early arrivals; the floor was not part of the backtest scoring |
| **σ grows with Δ^0.6089 and (1 + x)^0.1592** (B+) | Maximum likelihood; late trains are less predictable | Too-narrow ranges far out or for very late trains | Skewed delays (Normal is an approximation). B vs B+ difference is small and not shown to be significant |
| **Staleness folded into Δ** (Δ ≥ time since report) | The fit measures uncertainty from report time to event; a separate staleness term would double-count | Old reports get wide σ without a hand-picked staleness coefficient | The rule itself was not backtested; the fit's Δ used the *actual* arrival time, the engine uses `sched + x` |
| **Partial pooling (λ) instead of hard gates** | Hard switches cause probability jumps; small chains are noisy | Route quirks; small chains shrink smoothly toward global | Chains are pooled across trains; no per-train level |
| **Extra variance `(1 − λ)·τ²`** instead of a tuned penalty κ | Derived from the pooling model | Unknown or new routes are less certain, without double-counting | Assumes chains differ by a common τ |
| **Local only at Δ ≥ 120 min** (C2) | Local corrections added about −9 min bias under 2 h | Short-horizon accuracy (5–30 min CRPS 8.36 → 6.65) | Creates a hard step at 120 min (P can jump when Δ crosses it); threshold chosen on the test winter (leakage); small overall gain |
| **History prior when there is no report** | A real prior beats "on time, 120 min stale" | Replaces v1's workaround with measured mean and spread | One pooled value for all trains and stations; not per train |
| **ρ as a parameter, default 0** | Fog delays both trains; independence over-states uncertainty | Makes correlation possible to switch on later | Not fitted: needs real two-train pairs from pjay-in |
| **Reuse v1 thresholds, blind guard, `advance()`** | Thresholds were not re-derived; keeps behaviour comparable | Same state semantics and no flapping | Thresholds are still hand-picked (MODEL_PLAN.md section 6, step 7) |
| **Separate module, same output shape, not wired in** | `engine.ts` is frozen; demo depends on v1; deadline 20 Dec 2026 | Safe side-by-side comparison, easy rollback | Nothing in production benefits yet |

---

## 11. Limitations and known gaps

- **Corridor and season.** Fitted on trains through CNB, Dec–Feb only. At any other transfer station, or outside winter, the values are an extrapolation. `paramSource` only says `global` (or `global (<chain> has no history)`) there; it does not explicitly say "outside the fitted corridor". Only Δ > 720 is flagged as `beyond fitted range`.
- **Departure leg.** Train 2 uses the model fitted on *arrivals* at CNB. This is an assumption, not a fit.
- **No-data prior on Train 2.** A silent Train 2 is predicted to leave 97.3 min late (± 165.2), which adds slack. The blind guard still blocks SAFE below P = 0.98.
- **ρ = 0.** Not fitted.
- **`fog` is ignored.** The trip's fog setting and the Scenario Lab slider would have no effect on v2.
- **Normal on skewed, zero-floored data.** No log-scale or quantile version yet.
- **Season shift.** Test winter less delayed than training; C2's probabilities in the 0.15 to 0.55 bins are 12 to 17 points too low (calibration table in the output file).
- **No fog labels** per case.
- **Test-set leakage** in the 120-min threshold; hard step at 120 min.
- **No parity test** between `engineV2.ts` and `backtest.py`. The backtest scored the Python C2 model; the TS engine adds rules that were not scored (mean floor, Δ ≥ time since report, Δ clamp, departure floor, no-data prior). The TS engine has not been run over the test winter.
- **No v2 `rankAlternatives`.** Passing a v2 assessment to v1's `rankAlternatives()` mixes a v2 `sigmaA` with v1 σ for candidates.
- **No `chain` from the provider.** The simulator's observations have no report station, so every leg would run on global parameters today.
- **Effect on the demo scenarios is not measured.** v2 is expected to be much more cautious on `dense-fog`; no scenario replay has been run with v2.
- **Data rights.** The fit uses `yadavsaurabh/indian-railways-runs`, whose upstream reuse rights are unclear (MODEL_PLAN.md section 2).

---

## 12. How to wire it in later (proposal only)

**Not implemented. Needs human approval** (AGENTS.md: engine changes, API contract changes). Suggested order:

1. **Flag.** An env variable in the checker and API, e.g. `RISK_ENGINE=v1 | shadow | v2` (default `v1`). In `shadow`, run both engines, keep v1 for state and alerts, and log v2's `prob`, `raw` and `paramSourceA/B` in the per-trip JSON line.
2. **Pass `chain` on legs.** The provider's `Observation` needs the station the last report came from; `toLeg()` then sets `chain = chainKey(reportStation, transferStation)`. Without it v2 runs global only.
3. **Decide on `fog`.** Either drop the fog input under v2 or define how it maps to v2 parameters.
4. **Alternatives.** Add a v2 version of `rankAlternatives()` that projects candidates with `projectV2`, or keep v1 for alternatives and say so.
5. **Frontend.** `apps/web/src/lib/api.ts` and `apps/web/src/pages/LabPage.tsx` call v1 `assess()` directly; they need the same switch, or the UI and backend will disagree.
6. **API contract.** `lastAssessment` and `GET /trips/{id}` would carry the extra fields (`model`, `paramsVersion`, `paramSourceA/B`). Additive, but section 6 of AGENTS.md requires approval.
7. **Backtest gate before switching.** v2 must beat v1 on Brier, CRPS and coverage on held-out data, ideally another winter (to remove the 120-min leakage), and a parity check should confirm the TS engine reproduces the Python C2 numbers.
8. **Re-record demo expectations.** Re-run the scenario replays (`dense-fog` must still show a sensible sequence and one alert per worsening), update the backend scenario tests, `HowToRunTheDemo.md` and the video script.

---

## 13. Changelog

| Date | Change |
|---|---|
| 19 Dec 2026 | **v2 added, core only.** `engineV2.ts`, `engineV2.test.ts` (17 tests), `paramsV2.json` (model C2: global B+, 403 chains, local at Δ ≥ 120 min), export from `@fog/core`. `backtest.py` includes model C2 and the params-export argument. Not wired into the checker, API or UI; v1 remains live. |
