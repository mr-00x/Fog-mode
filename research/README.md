# research/

Offline analysis that backs [MODEL_PLAN.md](../MODEL_PLAN.md). The scripts don't run in the app. Their one product, the fitted parameters, is copied into `packages/core/src/paramsV2.json` for the v2 engine ([ENGINE_V2.md](../ENGINE_V2.md)). Nothing here changes the frozen v1 engine.

| File | What it does |
|---|---|
| `fetch_data.sh` | Downloads the public data into `research/data/` (git-ignored, ~540 MB). |
| `cnb_trains.txt` | The 190 trains that passed Kanpur Central (CNB) on 18 Dec 2026 and touch the NDLS–CNB–LKO/LJN corridor. 183 of them are in the archive. |
| `theta_probe.py` | First check on one train (12004): how well an upstream delay report predicts the CNB delay, by time gap. MODEL_PLAN.md section 3.1. |
| `backtest.py` | Out-of-sample backtest of parameter sets: fit on winters 2021-22 to 2024-25, score on winter 2025-26. The local-correction threshold is chosen on the 2024-25 validation winter, without the test winter. MODEL_PLAN.md sections 3.2–3.3. Optional 3rd argument: export the shipped parameters as JSON. Optional 4th argument: export the test cases for `parity.ts`. |
| `parity.ts` | Runs the TypeScript `engineV2` over every test-winter case and compares it with the Python predictions and metrics. |
| `scrape_etrain.py` | **On hold: needs Tripozo's permission (see Data rights).** Collects about 30 days of daily per-station delays per train from etrain.info's public running-history pages into `research/data/etrain/history.csv`. Re-run every 1–2 weeks to build a longer history (e.g. a 2026-27 winter holdout). |
| `results/` | Saved outputs of the runs reported in MODEL_PLAN.md. |

## Reproduce

Needs Python 3.10+ with `pandas`, `numpy`, `scipy` and `pyarrow`, plus `curl` and `bash` (Git Bash on Windows).

```bash
bash research/fetch_data.sh
python -I research/theta_probe.py research/data/trains/12004.csv
python -I research/backtest.py research/data/trains research/results research/results/params_v2.json research/data/test_pairs_c2.csv
cp research/results/params_v2.json packages/core/src/paramsV2.json   # only to ship new parameters
npx tsx research/parity.ts research/data/test_pairs_c2.csv           # TS engine vs Python, on the test winter
# scrape_etrain.py: only with written permission from Tripozo (see Data rights)
```

`backtest.py` prints every metric table and writes `results/backtest_metrics.csv`. The saved copies in `results/` were renamed to `backtest_2025-26_*`. A run takes a few minutes. The test-case CSV is derived from third-party data, so it goes under the git-ignored `research/data/`. After copying new parameters, run `npm run verify` and the parity check.

## Data rights

Only free, public downloads are used. Before using any of this commercially, read the data-rights notes in MODEL_PLAN.md section 2. In particular, the upstream reuse rights of `yadavsaurabh/indian-railways-runs` are unclear.

**Scraping.** Checked on 20 Dec 2026:

| Site | Allowed? | What we do |
|---|---|---|
| etrain.info (Tripozo) | robots.txt allows `/` except `/pnr-status/`, but the terms do not allow the use. The disclaimer says the content is for "Personal Non-Commercial Use". Tripozo's Terms and Conditions (Content section) say: "User shall not distribute, exchange, modify, sell or transmit any content or material you copy from this Site. User cannot use this Content for any other purpose, except as specified herein." The only right granted is to "enter, view and use and transact on this Site". | **On hold.** `scrape_etrain.py` exists (public 30-day page only, ≥ 5 s per request, stops on 403/429), but a dataset for model fitting is "another purpose". Do not run it again without written permission from Tripozo. A test run on 20 Dec saved 10 trains to `research/data/etrain/` before it was stopped; that data is not used anywhere. |
| runningstatus.in | No. Every request, even robots.txt, gets a Cloudflare bot challenge (HTTP 403). | Not scraped. Getting past the challenge would mean circumventing the site's access control. Ask the owner for access instead. |

`delay_min` from etrain.info is the delay the site shows per station per day; the page does not say whether it is arrival or departure delay, and it includes negative (early) values, while the training archive records early arrivals as 0. Clip at 0 before comparing. The page has no report times, so Δ must come from the schedule (scheduled time at CNB minus scheduled time at the upstream station).
