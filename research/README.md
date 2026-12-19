# research/

Offline analysis that backs [MODEL_PLAN.md](../MODEL_PLAN.md). The scripts don't run in the app. Their one product, the fitted parameters, is copied into `packages/core/src/paramsV2.json` for the v2 engine ([ENGINE_V2.md](../ENGINE_V2.md)). Nothing here changes the frozen v1 engine.

| File | What it does |
|---|---|
| `fetch_data.sh` | Downloads the public data into `research/data/` (git-ignored, ~540 MB). |
| `cnb_trains.txt` | The 190 trains that passed Kanpur Central (CNB) on 18 Dec 2026 and touch the NDLS–CNB–LKO/LJN corridor. 183 of them are in the archive. |
| `theta_probe.py` | First check on one train (12004): how well an upstream delay report predicts the CNB delay, by time gap. MODEL_PLAN.md section 3.1. |
| `backtest.py` | Out-of-sample backtest of parameter sets: fit on winters 2021-22 to 2024-25, score on winter 2025-26. MODEL_PLAN.md sections 3.2–3.3. An optional third argument exports the shipped set C2 as JSON. |
| `results/` | Saved outputs of the runs reported in MODEL_PLAN.md. |

## Reproduce

Needs Python 3.10+ with `pandas`, `numpy`, `scipy` and `pyarrow`, plus `curl` and `bash` (Git Bash on Windows).

```bash
bash research/fetch_data.sh
python -I research/theta_probe.py research/data/trains/12004.csv
python -I research/backtest.py research/data/trains research/results research/results/params_v2.json
cp research/results/params_v2.json packages/core/src/paramsV2.json   # only to ship new parameters
```

`backtest.py` prints every metric table and writes `results/backtest_metrics.csv`. The saved copies in `results/` were renamed to `backtest_2025-26_*`. A run takes a few minutes. After copying new parameters, run `npm run verify`: some engineV2 tests check the shipped values (e.g. `localMinDeltaMin = 120`).

## Data rights

Only free, public downloads are used. Before using any of this commercially, read the data-rights notes in MODEL_PLAN.md section 2. In particular, the upstream reuse rights of `yadavsaurabh/indian-railways-runs` are unclear.
