# Risk model v2: what we found, what we'll build

Short brief. Engine details: [ENGINE_V2.md](ENGINE_V2.md). Research: [MODEL_PLAN.md](MODEL_PLAN.md). Scripts: [research/](research/README.md).
**Status (20 Dec 2026):** v2 is built as a core module (`packages/core/src/engineV2.ts`, exported from `@fog/core`, 24 tests). It is **not used by the live system**: the checker, API and UI still run v1, and the frozen `engine.ts` is untouched. A review's shortcomings were fixed on 20 Dec (see "Fixed after review").

## TL;DR

- Today's engine parameters are hand-picked. We tested them on real data: they are **far too confident**.
- Parameters fitted on 4 past winters, tested on an unseen winter, cut connection-prediction error by **24%** and wrong "SAFE" calls from **12% to 4%**.
- `engineV2` uses fitted parameters: one **global** set, plus **local** per-route corrections blended in by how much data each route has.
- **Not live before the deadline**: v2's wider uncertainty makes SAFE rarer, so the recorded demo story (SAFE → WATCH → AT_RISK) would change.

## Terms

| Term | Meaning |
|---|---|
| `x` | Last reported delay of a train (min) |
| `Δ` | Minutes from that report to the event (arrival at the transfer station) |
| `y` | Actual delay at the event (min) |
| `μ`, `σ` | Predicted mean delay and its standard deviation; we model `y ~ Normal(μ, σ)` |
| chain | Route stretch from the reporting station to the transfer station, e.g. `ALJN>CNB` |
| `λ` | Weight on a chain's own (local) correction, from 0 (use global) to 1 (trust local) |
| `τ` | How much chains really differ from the global average |
| Coverage | % of actual delays inside the predicted 80% range (should be 80%) |
| Brier | Mean of (predicted P − outcome)² for "connection made"; lower is better |
| CRPS | Error of the whole predicted distribution, in minutes; lower is better |

## Data

| Source | What it has | We use it for |
|---|---|---|
| `yadavsaurabh/indian-railways-runs` (Hugging Face, GPL-3.0; upstream reuse rights unclear) | Per-stop delays **with the time each report was made**, 2020–Sep 2026 | Fitting how delay and uncertainty change between a report and the event |
| `pjay-in/indian-railways-delays` (Hugging Face, CC BY 4.0) | Daily national runs, actual vs scheduled, reported/estimated flags, cancellations | Real two-train connections (next step) |
| IEM METAR (Delhi VIDP, Lucknow VILK) | Half-hourly visibility | Fog labels (next step) |

Set-up: 183 trains through Kanpur Central (CNB). **Fit** on winters 2021-22 to 2024-25 (70k cases), **test** on winter 2025-26 (37.5k cases, never seen during fitting or tuning). The downloaded data is not committed (`research/data/` is git-ignored).

## Results on the unseen winter

| | Current engine (v1) | Fitted global | **Fitted global + local (v2)** |
|---|---|---|---|
| 80% range contains the actual delay | **27%** | 83% | 77% |
| CRPS (min) | 32.2 | 27.7 | **24.9** |
| Brier (connection made?) | 0.152 | 0.128 | **0.115** |
| Missed even though shown SAFE | **12.2%** | 4.1% | 3.8% |
| When it says ~99%, it actually happens | 88% | not measured | 97% |

The engine's typical error is fine. Its uncertainty is ~4× too small, so its probabilities are too extreme.

**The TypeScript engine reproduces these numbers.** Run over all 37,523 test cases, `engineV2.ts` agrees with the Python backtest to within 0.05 min (mean) and 0.035% (σ). Brier is 0.1154 in both and CRPS is 24.886 vs 24.900 ([research/parity.ts](research/parity.ts)).

## What we'll build

**1. Delay prediction per train (global fitted values):**

```
μ = −21.4 + 1.06·x + 0.119·fog·Δ    floored at min(0, x) after step 2; departures floored at 0
σ = fog · 0.80 · Δ^0.61 · (1 + x)^0.16
```

The −21.4 is real: on the unseen winter this mean has ≈0 bias 5–30 min out, while v1 over-predicts by ~15 min there. The floor exists because the training data records early arrivals as 0. `fog` = 1 means "as fitted on winter data"; other values scale it like v1 and are **not fitted**.

**2. Local correction per chain (partial pooling):**

```
λ = n / (n + k),   k = (within-chain variance) / τ²
μ_local = μ + λ · (chain's average residual) · σ
σ_local = σ · √(chain scale² + (1 − λ)·τ²)
```

For an unknown chain: global values with `σ · √(1 + τ²)`.

**3. No live report:**
- **Feeder:** historical prior centred at **38 min, σ 79 min**: the median and half the 16th–84th percentile range of CNB arrival delays, because delays are skewed. The mean and sd, 97 ± 165, would put the centre about twice too late.
- **Onward train:** assumed **on time**, with the same σ.

**4. Connection probability** (same as today, plus correlation `ρ`, which is 0 until fitted):

```
slack = (sched_B + μ_B) − (sched_A + μ_A) − transferMin
P(made) = Φ( slack / √(σ_A² + σ_B² − 2ρ·σ_A·σ_B) )
```

**5. Next trains:** `rankAlternativesV2` scores each candidate with the same model. A candidate with no report is assumed on time.

## Decisions

| Decision | Why | What it fixes | What it doesn't fix |
|---|---|---|---|
| **Fit parameters on data** instead of hand-picking | Hand-picked σ was ~4× too small | Overconfident probabilities (coverage 27% → ~80%) | Season-to-season change: the test winter was ~5 min less late than training |
| **Keep the live report at full weight** (slope 1.06, no pull toward history) | Late trains stay late (all trains: slope 1.06; train 12004: ≈1 at every gap up to 7 h) | Our first idea (decay toward history) would have under-predicted delays | — |
| **σ grows with Δ^0.61 and with current delay** | Fitted by maximum likelihood; bigger delays are less predictable | Ranges that are too narrow far ahead or for very late trains | Skewed delays: the Normal shape is an approximation |
| **Global + local blend (`λ`), local always on** | Choosing the threshold on a separate validation winter (2024-25) picked 0 min. The earlier "only from 2 h" rule was fitted to the test winter. | Route quirks; no test-set leakage in the shipped choice | Needs the reporting station on each leg; the simulator doesn't provide it, so live legs would use global |
| **Feeder prior = median ± robust spread** | Delays are right-skewed; mean ± sd centres it at 97 min | A train with no data no longer looks ~97 min late | Still one pooled value for all trains and stations |
| **Onward train with no data = on time** | A late onward train adds slack the traveller can't count on | v2 no longer makes connections look safer when Train 2 is silent | Pessimistic if the onward train really is late |
| **Floor once, after the local correction** | The parity check found the old order differed from the backtest by up to 12.6 min | TS engine now matches the backtest | Real early arrivals are under-predicted |
| **`fog` supported, labelled "not fitted"** | The trip's fog setting and the Lab slider should still do something | Fog input is no longer silently ignored | Not calibrated: no fog labels in the fit yet |
| **Extra variance `(1−λ)·τ²`** instead of a hand-tuned penalty | It comes from the model, so there's nothing to tune | Unknown or new routes are shown as less certain, without double-counting | — |
| **Correlation `ρ` between the two trains** | Fog delays both trains together | Over-stated uncertainty from assuming independence | Not fitted yet (ρ = 0): needs real two-train pairs |
| **Build `engineV2` separately**, behind a flag | `engine.ts` is frozen; v1 is the baseline to beat | Safe comparison and easy rollback | — |

## Fixed after review (20 Dec 2026)

| Review point | Fix |
|---|---|
| A train with no data looked 97 min late; a silent onward train added slack | Quantile prior for the feeder; onward train assumed on time |
| Fog slider did nothing in v2 | `fog` supported and labelled "not fitted" |
| No v2 "next trains" ranking | `rankAlternativesV2` |
| TS engine never run over the test winter | `research/parity.ts`: matches Python. It also found and fixed the floor-order bug. |
| 120-min threshold chosen after seeing test results | Chosen on the 2024-25 validation winter → 0 min (always local) |

## How (steps)

1. ✅ **Fit script:** `python -I research/backtest.py <trains dir> <out dir> research/results/params_v2.json research/data/test_pairs_c2.csv` picks the threshold on the validation winter, writes the parameters and exports the test cases for the parity check. The parameters are copied to `packages/core/src/paramsV2.json`.
2. ✅ **`packages/core/src/engineV2.ts`:** `assessV2()` and `rankAlternativesV2()` take the same inputs and return the same output shapes as v1, plus `paramSourceA/B`, e.g. `local ALJN>CNB (λ=0.99)`, `global`, `history (no live report)`, `no live report (assumed on time)`.
3. ✅ **Parity:** `npx tsx research/parity.ts research/data/test_pairs_c2.csv`.
4. **Flag** (needs approval, per AGENTS.md): run v2 next to v1 in the checker, compare live, then switch. This also needs the reporting station passed on each leg, the web app's direct `assess()` calls switched, and the demo scenarios replayed with v2.

## Not done yet

- **Fog labels:** fit fog from visibility instead of the unfitted multiplier.
- **Season shift:** weight recent winters more; mid-range probabilities are too pessimistic.
- **Real two-train connections:** this test assumed the onward train is punctual; ρ is 0 until fitted from real pairs.
- **No-data prior per train and station**, instead of one pooled value.
- **Demo scenarios replayed with v2**, and **confidence intervals** on the metrics.
