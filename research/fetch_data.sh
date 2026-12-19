#!/usr/bin/env bash
# Download the public data used by backtest.py into research/data/ (git-ignored, ~540 MB).
# Sources: Hugging Face datasets yadavsaurabh/indian-railways-runs (GPL-3.0; upstream reuse rights unclear,
# see MODEL_PLAN.md section 2) and pjay-in/indian-railways-delays (CC BY 4.0).
# Usage (from the repo root): bash research/fetch_data.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="$HERE/data"
mkdir -p "$DATA/trains"
HF=https://huggingface.co/datasets

# One national daily file, used only to list the trains that pass Kanpur Central (already saved in cnb_trains.txt).
curl -sfL --max-time 120 -o "$DATA/pj_2026-12-18.parquet" \
  "$HF/pjay-in/indian-railways-delays/resolve/main/data/2026/12/2026-12-18.parquet"

# One CSV per train. Train numbers 0xxxx-4xxxx live in trains/, 5xxxx-9xxxx in trains_1/.
fetch() {
  n="$1"; out="$2"
  case "$n" in [0-4]*) folder=trains ;; *) folder=trains_1 ;; esac
  [ -s "$out/$n.csv" ] && return 0
  curl -sfL --max-time 300 -o "$out/$n.csv" \
    "https://huggingface.co/datasets/yadavsaurabh/indian-railways-runs/resolve/main/$folder/$n.csv" \
    || echo "not in archive: $n"
}
export -f fetch
tr -d '\r' < "$HERE/cnb_trains.txt" | xargs -P 8 -I{} bash -c 'fetch "$@"' _ {} "$DATA/trains"

echo "done: $(ls "$DATA/trains" | wc -l) train files in $DATA/trains"
