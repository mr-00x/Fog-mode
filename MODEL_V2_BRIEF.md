# Risk model v2: what we found, what we'll build

Short brief. Engine details: [ENGINE_V2.md](ENGINE_V2.md). Research: [MODEL_PLAN.md](MODEL_PLAN.md). Scripts: [research/](research/README.md).
**Status (19 Dec 2026):** v2 is built as a core module (`packages/core/src/engineV2.ts`, exported from `@fog/core`, 17 tests). It is **not used by the live system yet**: the checker, API and UI still run v1, and the frozen `engine.ts` is untouched.

## TL;DR

- Today's engine parameters are hand-picked. We tested them on real data: they are **far too confident**.
- Parameters fitted on 4 past winters, tested on an unseen winter, cut connection-prediction error by **24%** and wrong "SAFE" calls from **12% to 4%**.
- `engineV2` uses fitted parameters: one **global** set, plus **local** per-route corrections blended in by how much data each route has (only 2 h or more ahead).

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
| `yadavsaurabh/indian-railways-runs` (Hugging Face) | Per-stop delays **with the time each report was made**, 2020–Sep 2026 | Fitting how delay and uncertainty change between a report and the event |
| `pjay-in/indian-railways-delays` (Hugging Face) | Daily national runs, actual vs scheduled, reported/estimated flags, cancellations | History for trains with no live data; real two-train connections (next step) |
| IEM METAR (Delhi VIDP, Lucknow VILK) | Half-hourly visibility | Fog labels (next step) |

Test set-up: 183 trains through Kanpur Central (CNB). **Fit** on winters 2021-22 to 2024-25 (70k cases), **test** on winter 2025-26 (37.5k cases, never seen during fitting).

## Results on the unseen winter

| | Current engine (v1) | Fitted global | **Fitted global + local (v2)** |
|---|---|---|---|
| 80% range contains the actual delay | **27%** | 83% | 78% |
| CRPS (min) | 32.2 | 27.7 | **24.8** |
| Brier (connection made?) | 0.152 | 0.128 | **0.115** |
| Missed even though shown SAFE | **12.2%** | 4.1% | 4.0% |
| When it says ~99%, it actually happens | 88% | not measured | 97% |

v2 is backtest model "C2": local corrections are used only when Δ ≥ 120 min, because in the last 2 h they added about −9 min of bias. That 120-min cutoff was chosen after seeing the test winter's results, so its small gain over always using local (Brier 0.1149 vs 0.1154) is slightly optimistic.

The engine's typical error is fine. Its uncertainty is ~4× too small, so its probabilities are too extreme.

## What we'll build

**1. Delay prediction per train (global fitted values):**

```
μ = −21.4 + 1.06·x + 0.119·Δ        floored at min(0, x); departures floored at 0
σ = 0.80 · Δ^0.61 · (1 + x)^0.16
```

The −21.4 is real: on the unseen winter this mean has ≈0 bias 5–30 min out, while v1 over-predicts by ~15 min there. The floor exists because the training data records early arrivals as 0.

**2. Local correction per chain (partial pooling), only when Δ ≥ 120 min:**

```
λ = n / (n + k),   k = (within-chain variance) / τ²
μ_local = μ + λ · (chain's average residual) · σ
σ_local = σ · √(chain scale² + (1 − λ)·τ²)
```

Under 120 min, or for an unknown chain: global values with `σ · √(1 + (1 − λ)·τ²)` (λ = 0 if the chain is unknown).

**3. No live report:** one pooled historical value for now, `μ = 97.3`, `σ = 165.2` min (CNB arrival delay over all training runs). Per-train, per-station history is a next step.

**4. Connection probability** (same as today, plus correlation `ρ`):

```
slack = (sched_B + μ_B) − (sched_A + μ_A) − transferMin
P(made) = Φ( slack / √(σ_A² + σ_B² − 2ρ·σ_A·σ_B) )
```

## Decisions

| Decision | Why | What it fixes | What it doesn't fix |
|---|---|---|---|
| **Fit parameters on data** instead of hand-picking | Hand-picked σ was ~4× too small | Overconfident probabilities (coverage 27% → ~80%) | Season-to-season change: the test winter was ~5 min less late than training |
| **Keep the live report at full weight** (slope 1.06, no pull toward history) | Data showed late trains stay late (all trains: slope 1.06; train 12004: ≈1 at every gap up to 7 h) | Our first idea (decay toward history) would have under-predicted delays | — |
| **σ grows with Δ^0.61 and with current delay** | Fitted by maximum likelihood; bigger delays are less predictable | Ranges that are too narrow far ahead or for very late trains | Skewed delays: the Normal shape is an approximation |
| **History only when there's no live report** | Live report beats history whenever we have one | Replaces today's "pretend it's 120 min stale" workaround | It's one pooled value for all trains and stations for now; a train with no data is assumed ~97 min late |
| **Global + local blend (`λ`)** instead of picking one | Hard switching causes jumps; small routes are noisy | Route quirks (slow sections), and graceful handling of routes with little data | Needs the reporting station on each leg; the simulator doesn't provide it yet, so every leg would use global |
| **Local only when Δ ≥ 120 min** | In the last 2 h local corrections added ~−9 min bias | Short-horizon accuracy (5–30 min CRPS 8.4 → 6.7) | The cutoff was tuned after seeing the test winter (slight leakage) |
| **Floor the mean at min(0, x)** | The training data can't see early arrivals | Stops predicting a 20-min early arrival for an on-time train | Real early arrivals are under-predicted |
| **Extra variance `(1−λ)·τ²`** instead of a hand-tuned penalty | It comes from the model, so there's nothing to tune | Unknown or new routes are shown as less certain, without double-counting | — |
| **No hard "n ≥ 30" gate** | `λ` already shrinks small chains smoothly | Avoids probability jumps when a chain crosses the threshold | We still need gates for going beyond the data's range and for old fits |
| **Correlation `ρ` between the two trains** | Fog delays both trains together | Over-stated uncertainty from assuming independence | Not fitted yet: needs real two-train pairs |
| **Build `engineV2` separately**, behind a flag | `engine.ts` is frozen; v1 is the baseline to beat | Safe comparison and easy rollback | — |

## How (steps)

1. ✅ **Fit script:** `python -I research/backtest.py <trains dir> <out dir> research/results/params_v2.json` writes the global set and one entry per chain (`n`, `λ`, `offset`, `scale`). That file is copied to `packages/core/src/paramsV2.json`. The version string is set in `backtest.py`; there is no fit-date field yet.
2. ✅ **`packages/core/src/engineV2.ts`:** `assessV2()` takes the same inputs and returns the same output shape as v1's `assess()`, and adds `paramSourceA/B` to the output and `reasons[]`, e.g. `local ALJN>CNB (λ=0.99)`, `global`, `history (no live report)`.
3. **Backtest gate:** v2 must beat v1 on Brier, CRPS and coverage on held-out winters before we switch. Still to do: a test that the TS engine reproduces the Python C2 numbers.
4. **Flag** (needs approval, per AGENTS.md): run v2 next to v1 in the checker, compare live, then switch. This also needs the reporting station passed on each leg, the web app's direct `assess()` calls switched, and the demo scenarios replayed with v2.

## Not done yet

- **Fog labels:** split the results by visibility. v2 ignores the trip's `fog` setting for now.
- **Season shift:** weight recent winters more.
- **Real two-train connections:** this test assumed the onward train is punctual; ρ is 0 until fitted from real pairs.
- **No-data prior per train and station**, instead of one pooled value.
- **A v2 version of `rankAlternatives`.**
- **Confidence intervals** on the metrics.
