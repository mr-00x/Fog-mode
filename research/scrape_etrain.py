"""ON HOLD: do not run without written permission from Tripozo (etrain.info's owner). Their terms allow
only viewing and using the site; content copied from it may not be used "for any other purpose".
See research/README.md, "Data rights".

Collect daily per-station delays from etrain.info's public running-history pages.

Each train page (https://etrain.info/train/<no>/history) shows about the last 30 days of delays at every
station on the route. This script reads that table for a list of trains and appends it to one CSV, so
re-running it every week or two builds a longer history (for example a fresh 2026-27 winter holdout).

Rules this script keeps (see research/README.md, "Data rights"):
  * It checks robots.txt before every run and stops if the history pages are disallowed.
  * It reads only the public HTML page. The 3/6/12-month views come from the site's internal API,
    which this script does not call.
  * One request every --delay seconds (default 5), one attempt per train, and a stop on HTTP 403 or 429.
  * etrain.info's disclaimer says its data is for "Personal Non-Commercial Use". Keep the output under
    research/data/ (git-ignored), use it for offline research only, and do not publish or redistribute it.

Usage:
  python -I research/scrape_etrain.py research/cnb_trains.txt research/data/etrain/history.csv [--delay 5] [--limit N]
  python -I research/scrape_etrain.py --parse <saved page.html>      # parse a saved page, print rows

Output columns: train_no, date (YYYY-MM-DD, IST), station, delay_min, fetched_at (UTC ISO).
delay_min is the value etrain.info shows for that station and day (negative = early; arrival vs departure
delay is not labelled by the site). Rows are de-duplicated on (train_no, date, station); a later fetch wins.
"""
import csv
import datetime as dt
import os
import re
import sys
import time
import urllib.error
import urllib.request
import urllib.robotparser

BASE = "https://etrain.info"
UA = "fog-mode-research/0.1 (offline delay study; low rate)"
FIELDS = ["train_no", "date", "station", "delay_min", "fetched_at"]

HEADER_RE = re.compile(r"tooltipData\s*=\s*\[\s*\['Date'(.*?)\]\s*\n?\s*,?\s*\[new Date", re.S)
LABEL_RE = re.compile(r"'label'\s*:\s*'([A-Z0-9]+)'")
ROW_RE = re.compile(r"\[new Date\((\d{4}),(\d{1,2}),(\d{1,2})\)((?:,[^,\]]*)*)\]")


def parse_history(html: str, train_no: str, fetched_at: str) -> list[dict]:
    """Rows from the page's per-date table. JS months are 0-based; empty or null cells are skipped."""
    head = HEADER_RE.search(html)
    if not head:
        return []
    stations = LABEL_RE.findall(head.group(1))
    rows = []
    for m in ROW_RE.finditer(html):
        y, mo, d = int(m.group(1)), int(m.group(2)) + 1, int(m.group(3))
        cells = m.group(4).split(",")[1:]
        if len(cells) != len(stations):
            continue  # not the delay table (another chart on the page) or a malformed row
        day = dt.date(y, mo, d).isoformat()
        for stn, raw in zip(stations, cells):
            raw = raw.strip()
            if raw in ("", "null", "undefined"):
                continue
            try:
                delay = float(raw)
            except ValueError:
                continue
            rows.append({"train_no": train_no, "date": day, "station": stn,
                         "delay_min": int(delay) if delay.is_integer() else delay, "fetched_at": fetched_at})
    return rows


def load(path: str) -> dict:
    if not os.path.exists(path):
        return {}
    with open(path, newline="", encoding="utf-8") as f:
        return {(r["train_no"], r["date"], r["station"]): r for r in csv.DictReader(f)}


def save(path: str, rows: dict) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        for k in sorted(rows):
            w.writerow(rows[k])
    os.replace(tmp, path)


def fetch(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", errors="replace")


def main(argv: list[str]) -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    if len(argv) >= 2 and argv[0] == "--parse":
        with open(argv[1], encoding="utf-8", errors="replace") as f:
            html = f.read()
        rows = parse_history(html, "?", "-")
        for r in rows[:20]:
            print(r)
        print(f"{len(rows)} rows, {len({r['date'] for r in rows})} days, {len({r['station'] for r in rows})} stations")
        return 0
    if len(argv) < 2:
        print(__doc__)
        return 2

    trains_file, out = argv[0], argv[1]
    delay = float(argv[argv.index("--delay") + 1]) if "--delay" in argv else 5.0
    limit = int(argv[argv.index("--limit") + 1]) if "--limit" in argv else None
    if delay < 2:
        print("--delay below 2 s is not allowed (keep the load on the site low)")
        return 2

    with open(trains_file, encoding="utf-8") as f:
        trains = [t.strip() for t in f if t.strip() and not t.startswith("#")]
    if limit:
        trains = trains[:limit]

    rp = urllib.robotparser.RobotFileParser()
    rp.set_url(BASE + "/robots.txt")
    rp.read()
    if not rp.can_fetch(UA, f"{BASE}/train/{trains[0]}/history"):
        print("robots.txt disallows the history pages: stopping")
        return 1

    rows = load(out)
    before = len(rows)
    ok = empty = failed = 0
    for i, no in enumerate(trains):
        if i:
            time.sleep(delay)
        now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
        try:
            html = fetch(f"{BASE}/train/{no}/history")
        except urllib.error.HTTPError as e:
            if e.code in (403, 429):
                print(f"{no}: HTTP {e.code}, the site is refusing requests: stopping (saved what we have)")
                break
            print(f"{no}: HTTP {e.code}")
            failed += 1
            continue
        except (urllib.error.URLError, TimeoutError) as e:
            print(f"{no}: {e}")
            failed += 1
            continue
        got = parse_history(html, no, now)
        if not got:
            empty += 1
            print(f"{no}: no history table")
            continue
        for r in got:
            rows[(r["train_no"], r["date"], r["station"])] = r
        ok += 1
        days = sorted({r["date"] for r in got})
        print(f"{no}: {len(got)} rows, {days[0]}..{days[-1]}")
        if ok % 10 == 0:
            save(out, rows)  # keep progress if the run is interrupted
    save(out, rows)
    print(f"done: {ok} trains with data, {empty} without, {failed} failed; {len(rows) - before} new rows, {len(rows)} total in {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
