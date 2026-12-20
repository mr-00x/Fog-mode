"""Out-of-sample backtest of delay-prediction parameter sets at Kanpur Central (CNB).

Task: a train reports delay x at an upstream station; Delta minutes later it arrives at CNB with delay y.
Predict y as Normal(mu, sigma). Fit on winters 2021-22..2024-25, score on winter 2025-26 (unseen).
Usage: python -I backtest.py <dir with train CSVs> <out dir> [params JSON out] [test rows CSV out]
The optional third argument writes the fitted set C2 (global B+, local chain corrections only beyond a
threshold chosen on the 2024-25 validation winter) as JSON for packages/core/src/paramsV2.json.
The optional fourth argument writes the test winter's cases with the Python C2 predictions, for research/parity.ts.
"""
import json
import glob
import os
import sys

import numpy as np
import pandas as pd
from scipy import optimize, stats

SRC, OUT = sys.argv[1], sys.argv[2]
COLS = ["date", "train_no", "station_code", "act_arrival", "act_arrival_date", "delay_arrival_min",
        "delay_departure_min", "reported", "reported_at"]

# ---------------------------------------------------------------- 1. build (report -> CNB) pairs
pairs = []
for f in sorted(glob.glob(os.path.join(SRC, "*.csv"))):
    if os.path.getsize(f) == 0:
        continue
    df = pd.read_csv(f, usecols=COLS, dtype={"train_no": str}, low_memory=False)
    d = pd.to_datetime(df["date"], errors="coerce")
    df = df[d.dt.month.isin([12, 1, 2])].copy()
    if df.empty or "CNB" not in set(df.station_code):
        continue
    df["pos"] = np.arange(len(df))
    df = df.drop_duplicates(["date", "station_code"], keep="first")
    df["t_rep"] = pd.to_datetime(df.reported_at, utc=True, errors="coerce", format="ISO8601").dt.tz_convert("Asia/Kolkata").dt.tz_localize(None)
    cnb = df[(df.station_code == "CNB") & (df.reported == 1) & df.delay_arrival_min.notna()].copy()
    cnb["t_evt"] = pd.to_datetime(cnb.act_arrival_date.astype(str) + " " + cnb.act_arrival.astype(str), format="%d %b %Y %H:%M", errors="coerce")
    cnb["t_evt"] = cnb.t_evt.fillna(cnb.t_rep)
    cnb = cnb[["date", "pos", "t_evt", "delay_arrival_min"]].rename(columns={"pos": "pos_cnb", "delay_arrival_min": "y"})
    up = df[(df.reported == 1) & df.t_rep.notna()].copy()
    up["x"] = up.delay_departure_min.fillna(up.delay_arrival_min)
    m = up.merge(cnb, on="date")
    m = m[(m.pos < m.pos_cnb) & m.x.notna()]
    m["delta"] = (m.t_evt - m.t_rep).dt.total_seconds() / 60
    m = m[(m.delta >= 5) & (m.delta <= 720)]
    pairs.append(m[["train_no", "date", "station_code", "x", "y", "delta"]])

P = pd.concat(pairs, ignore_index=True)
dd = pd.to_datetime(P.date)
P["season"] = np.where(dd.dt.month == 12, dd.dt.year, dd.dt.year - 1)
P["chain"] = P.station_code + ">CNB"
train = P[P.season.between(2021, 2024)].reset_index(drop=True)
test = P[P.season == 2025].reset_index(drop=True)


def describe(df):
    return f"{len(df):,} pairs | {df.groupby(['train_no', 'date']).ngroups:,} runs | {df.train_no.nunique()} trains | {df.chain.nunique()} chains"


print("TRAIN (winters 2021-22..2024-25):", describe(train))
print("TEST  (winter 2025-26, unseen):  ", describe(test))

# ---------------------------------------------------------------- 1b. choose the local-correction threshold WITHOUT the test winter
# Fit on winters 2021-22..2023-24, score candidate thresholds on 2024-25 (validation), pick the best by Brier.
# The test winter 2025-26 is not used here. (An earlier version picked 120 min after looking at test results.)
SLACKS = [30, 60, 90, 120, 180]                    # hypothetical onward train leaves CNB S min after feeder's scheduled arrival
TRANSFER = 10


def fit_c(df):
    """Fit global B+ and per-chain partial-pooling corrections on df. Returns a dict of fitted pieces."""
    Xf = np.column_stack([np.ones(len(df)), df.x, df.delta])
    cf, *_ = np.linalg.lstsq(Xf, df.y, rcond=None)
    res = df.y - Xf @ cf
    F = np.column_stack([np.ones(len(df)), np.log(df.delta), np.log1p(df.x)])
    th0 = np.zeros(3); th0[0] = np.log(res.std())
    th = optimize.minimize(lambda t: np.sum(F @ t + 0.5 * (res / np.exp(F @ t)) ** 2), th0, method="Nelder-Mead",
                           options={"maxiter": 20000, "xatol": 1e-6, "fatol": 1e-6}).x
    sg = np.exp(F @ th)
    rr = res / sg
    gg = pd.DataFrame({"chain": df.chain.values, "r": rr.values}).groupby("chain").r.agg(["mean", "var", "count"])
    gg = gg[gg["count"] >= 2]
    s2 = np.average(gg["var"], weights=gg["count"] - 1)
    t2 = max(1e-6, np.average((gg["mean"] - np.average(gg["mean"], weights=gg["count"])) ** 2, weights=gg["count"]) - np.mean(s2 / gg["count"]))
    gg["lam"] = gg["count"] / (gg["count"] + s2 / t2)
    gg["off"] = gg["lam"] * gg["mean"]
    e2 = pd.DataFrame({"chain": df.chain.values, "e2": (rr.values - df.chain.map(gg["off"]).fillna(0).values) ** 2})
    gg["lsc"] = 0.5 * np.log(e2.groupby("chain").e2.mean())
    t2s = max(1e-6, np.var(gg["lsc"]) - np.mean(0.5 / gg["count"]))
    gg["sc"] = np.exp(gg["count"] / (gg["count"] + 0.5 / t2s) * gg["lsc"])
    return {"coef": cf, "th": th, "tau2": t2, "g": gg}


def predict_c2(fit, df, thr):
    mu = fit["coef"][0] + fit["coef"][1] * df.x.values + fit["coef"][2] * df.delta.values
    sg = np.exp(fit["th"][0] + fit["th"][1] * np.log(df.delta.values) + fit["th"][2] * np.log1p(df.x.values))
    gg = fit["g"]
    off = df.chain.map(gg["off"]).fillna(0).values
    lam = df.chain.map(gg["lam"]).fillna(0).values
    sc = df.chain.map(gg["sc"]).fillna(1).values
    local = df.delta.values >= thr
    mu_out = np.where(local, mu + off * sg, mu)
    sg_out = np.where(local, sg * np.sqrt(sc ** 2 + (1 - lam) * fit["tau2"]), sg * np.sqrt(1 + (1 - lam) * fit["tau2"]))
    return mu_out, sg_out


def brier_of(mu, s, y):
    pp = np.concatenate([stats.norm.cdf((S - TRANSFER - mu) / s) for S in SLACKS])
    oo = np.concatenate([(y <= S - TRANSFER).astype(float) for S in SLACKS])
    return np.mean((pp - oo) ** 2)


inner_train = train[train.season.between(2021, 2023)].reset_index(drop=True)
inner_val = train[train.season == 2024].reset_index(drop=True)
inner_fit = fit_c(inner_train)
CANDIDATES = [0, 30, 60, 90, 120, 180, 240, 10_000]
sel = []
for thr in CANDIDATES:
    m_, s_ = predict_c2(inner_fit, inner_val, thr)
    z = (inner_val.y.values - m_) / s_
    crps_v = np.mean(s_ * (z * (2 * stats.norm.cdf(z) - 1) + 2 * stats.norm.pdf(z) - 1 / np.sqrt(np.pi)))
    sel.append({"threshold_min": thr, "val_brier": brier_of(m_, s_, inner_val.y.values), "val_crps": crps_v})
SEL = pd.DataFrame(sel)
LOCAL_MIN_DELTA = int(SEL.loc[SEL.val_brier.idxmin(), "threshold_min"])
print(f"\nTHRESHOLD SELECTION (fit 2021-22..2023-24: {len(inner_train):,} pairs; validate 2024-25: {len(inner_val):,} pairs; test winter not used)")
print(SEL.round(4).to_string(index=False))
print(f"selected local-correction threshold: {LOCAL_MIN_DELTA} min  (10000 = never use local)")

# ---------------------------------------------------------------- 2. parameter sets
models = {}


def engine(fog):
    def f(df):
        return df.x + 0.02 * fog * df.delta, fog * np.sqrt(9 + 0.25 * df.delta)
    return f


models["A  current engine (fog=1)"] = engine(1.0)
models["A' current engine (fog=1.5)"] = engine(1.5)

# B: global fitted. mean = a + w*x + b*delta (OLS); log sigma = al + p*log(delta) (+ q*log1p(x)) by Gaussian MLE
X = np.column_stack([np.ones(len(train)), train.x, train.delta])
coef, *_ = np.linalg.lstsq(X, train.y, rcond=None)
a, w, b = coef
res_tr = train.y - X @ coef


def fit_sigma(feats):
    def nll(th):
        ls = feats @ th
        return np.sum(ls + 0.5 * (res_tr / np.exp(ls)) ** 2)
    th0 = np.zeros(feats.shape[1]); th0[0] = np.log(res_tr.std())
    return optimize.minimize(nll, th0, method="Nelder-Mead", options={"maxiter": 20000, "xatol": 1e-6, "fatol": 1e-6}).x


Fs = lambda df: np.column_stack([np.ones(len(df)), np.log(df.delta)])
Fs2 = lambda df: np.column_stack([np.ones(len(df)), np.log(df.delta), np.log1p(df.x)])
th1, th2 = fit_sigma(Fs(train)), fit_sigma(Fs2(train))
mean_B = lambda df: a + w * df.x + b * df.delta
models["B  global fitted"] = lambda df: (mean_B(df), np.exp(Fs(df) @ th1))
models["B+ global fitted, sigma also grows with current delay"] = lambda df: (mean_B(df), np.exp(Fs2(df) @ th2))

# C: B+ plus local per-chain corrections, partial pooling (method of moments), extra variance (1-lambda)*tau^2
mu_tr, sg_tr = models["B+ global fitted, sigma also grows with current delay"](train)
r = (train.y - mu_tr) / sg_tr                     # standardised residuals
g = pd.DataFrame({"chain": train.chain, "r": r}).groupby("chain").r.agg(["mean", "var", "count"])
g = g[g["count"] >= 2]
s2w = np.average(g["var"], weights=g["count"] - 1)
tau2 = max(1e-6, np.average((g["mean"] - np.average(g["mean"], weights=g["count"])) ** 2, weights=g["count"]) - np.mean(s2w / g["count"]))
g["lam"] = g["count"] / (g["count"] + s2w / tau2)
g["off"] = g["lam"] * g["mean"]
# local scale: shrink log of chain RMS of (r - off) toward 0
g["lsc"] = pd.DataFrame({"chain": train.chain, "e2": (r - train.chain.map(g["off"]).fillna(0)) ** 2}).groupby("chain").e2.mean().pipe(np.log).mul(0.5)
v_l = np.var(g["lsc"]); tau2_s = max(1e-6, v_l - np.mean(0.5 / g["count"]))
g["lam_s"] = g["count"] / (g["count"] + 0.5 / tau2_s)
g["sc"] = np.exp(g["lam_s"] * g["lsc"])


def model_C(df):
    mu, sg = models["B+ global fitted, sigma also grows with current delay"](df)
    off = df.chain.map(g["off"]).fillna(0).values
    lam = df.chain.map(g["lam"]).fillna(0).values
    sc = df.chain.map(g["sc"]).fillna(1).values
    z_var = sc ** 2 + (1 - lam) * tau2           # parameter uncertainty for unfamiliar chains
    return mu + off * sg, sg * np.sqrt(z_var)


models["C  B+ with local chain corrections (partial pooling)"] = model_C

def model_C2(df):
    """C, but local corrections only when delta >= LOCAL_MIN_DELTA (chosen on the validation winter in 1b)."""
    mu_g, sg_g = models["B+ global fitted, sigma also grows with current delay"](df)
    mu_l, sg_l = model_C(df)
    lam = df.chain.map(g["lam"]).fillna(0).values
    use_local = (df.delta >= LOCAL_MIN_DELTA).values
    # short horizon: global mean and sigma, plus the unknown-chain extra variance (1 - lambda) * tau^2
    sg_short = sg_g * np.sqrt(1 + (1 - lam) * tau2)
    return np.where(use_local, mu_l, mu_g), np.where(use_local, sg_l, sg_short)


C2_NAME = f"C2 C, but local only when delta >= {LOCAL_MIN_DELTA} min"
models[C2_NAME] = model_C2

# ---------------------------------------------------------------- 3. metrics on unseen test data
def crps(y, mu, s):
    z = (y - mu) / s
    return s * (z * (2 * stats.norm.cdf(z) - 1) + 2 * stats.norm.pdf(z) - 1 / np.sqrt(np.pi))


base = np.mean([(train.y <= S - TRANSFER).mean() for S in SLACKS])
rows, rel, states, by_delta = [], {}, [], []
for name, fn in models.items():
    mu, s = (np.asarray(v, float) for v in fn(test))
    y = test.y.values
    e = y - mu
    cov = {c: np.mean(np.abs(e) <= stats.norm.ppf(0.5 + c / 2) * s) for c in (0.5, 0.8, 0.9)}
    pp, oo = [], []
    for S in SLACKS:
        pp.append(stats.norm.cdf((S - TRANSFER - mu) / s)); oo.append((y <= S - TRANSFER).astype(float))
    pp, oo = np.concatenate(pp), np.concatenate(oo)
    brier = np.mean((pp - oo) ** 2); brier_clim = np.mean((base - oo) ** 2)
    rows.append({"model": name, "bias": np.mean(e), "MAE": np.mean(np.abs(e)), "RMSE": np.sqrt(np.mean(e ** 2)),
                 "CRPS": np.mean(crps(y, mu, s)), "NLL": np.mean(-stats.norm.logpdf(y, mu, s)),
                 "cov50": cov[0.5], "cov80": cov[0.8], "cov90": cov[0.9], "width80": np.mean(2 * 1.2816 * s),
                 "Brier": brier, "BSS": 1 - brier / brier_clim})
    bins = np.linspace(0, 1, 11)
    idx = np.clip(np.digitize(pp, bins) - 1, 0, 9)
    rel[name] = pd.DataFrame({"bin": idx, "p": pp, "o": oo}).groupby("bin").agg(n=("o", "size"), predicted=("p", "mean"), observed=("o", "mean"))
    safe, risk = pp >= 0.85, pp < 0.25
    states.append({"model": name, "SAFE calls": int(safe.sum()), "missed despite SAFE": oo[safe].size and 1 - oo[safe].mean(),
                   "LIKELY_MISSED calls": int(risk.sum()), "made despite LIKELY_MISSED": oo[risk].size and oo[risk].mean(),
                   "misses caught (P<0.6)": np.mean(pp[oo == 0] < 0.6)})
    for lo, hi in [(5, 30), (30, 60), (60, 120), (120, 240), (240, 360), (360, 720)]:
        k = (test.delta >= lo) & (test.delta < hi)
        by_delta.append({"model": name.split()[0], "delta": f"{lo}-{hi}", "n": int(k.sum()), "bias": np.mean(e[k]),
                         "cov80": np.mean(np.abs(e[k]) <= 1.2816 * s[k]), "CRPS": np.mean(crps(y[k], mu[k], s[k])),
                         "MAE": np.mean(np.abs(e[k]))})

pd.set_option("display.width", 250); pd.set_option("display.max_columns", 30)
R = pd.DataFrame(rows).set_index("model")
print("\nFITTED GLOBAL PARAMS:  mean = %.2f + %.3f*x + %.4f*delta" % (a, w, b))
print("  sigma (B)  = exp(%.3f) * delta^%.3f" % tuple(th1))
print("  sigma (B+) = exp(%.3f) * delta^%.3f * (1+x)^%.3f" % tuple(th2))
print(f"  local (C): {len(g)} chains, tau={np.sqrt(tau2):.3f} (sd units), lambda median {g.lam.median():.2f} range {g.lam.min():.2f}-{g.lam.max():.2f}")
print("\nDELAY PREDICTION ON UNSEEN WINTER 2025-26 (minutes; coverage should equal nominal)")
print(R[["bias", "MAE", "RMSE", "CRPS", "NLL", "cov50", "cov80", "cov90", "width80"]].round(3).to_string())
print(f"\nCONNECTION PROBABILITY (onward leaves {SLACKS} min after scheduled arrival, {TRANSFER} min transfer; BSS vs climatology base rate {base:.2f})")
print(R[["Brier", "BSS"]].round(4).to_string())
print("\nSTATE-LEVEL OUTCOMES (SAFE >= 0.85, LIKELY_MISSED < 0.25)")
print(pd.DataFrame(states).set_index("model").round(3).to_string())
print("\nBY HORIZON")
print(pd.DataFrame(by_delta).pivot(index="delta", columns="model", values=["n", "bias", "cov80", "CRPS"]).round(2).to_string())
# short-horizon sanity: what the fitted mean implies for small reported delays close to the event
print("\nFitted mean at short horizons (x = reported delay):")
for x0 in (0, 10, 30, 60):
    print(f"  x={x0:>3}: " + "  ".join(f"delta={d0:>3} -> {a + w * x0 + b * d0:6.1f}" for d0 in (10, 30, 60, 180)))
for name in (list(models)[0], list(models)[-1]):
    print(f"\nRELIABILITY: {name}")
    print(rel[name].round(3).to_string())
R.to_csv(os.path.join(OUT, "backtest_metrics.csv"))

# ---------------------------------------------------------------- 4. export fitted set C2 for engineV2
if len(sys.argv) > 3:
    r4 = lambda v: round(float(v), 4)
    prior_y = train.drop_duplicates(["train_no", "date"]).y.values
    params = {
        "version": "v2-cnb-winter-2021-2025",
        "fittedOn": {"winters": "2021-22..2024-25 (Dec-Feb)", "testedOn": "2025-26",
                     "thresholdChosenOn": "2024-25 (fit on 2021-22..2023-24)",
                     "source": "huggingface.co/datasets/yadavsaurabh/indian-railways-runs",
                     "trains": int(train.train_no.nunique()), "runs": int(train.groupby(["train_no", "date"]).ngroups),
                     "pairs": int(len(train)), "transferStation": "CNB"},
        "mean": {"intercept": r4(a), "delayCoef": r4(w), "deltaCoef": r4(b)},
        "sigma": {"logScale": r4(th2[0]), "deltaExp": r4(th2[1]), "delayExp": r4(th2[2])},
        "deltaRangeMin": [5, 720],
        "tau": r4(np.sqrt(tau2)),
        "localMinDeltaMin": LOCAL_MIN_DELTA,
        # No-report prior, quantile-matched because delays are right-skewed: centre = median,
        # sd = half the 16th-84th percentile range (a mean/sd fit puts the centre ~2x too late).
        "noData": {"mean": r4(np.median(prior_y)), "sd": r4((np.percentile(prior_y, 84) - np.percentile(prior_y, 16)) / 2),
                   "method": "quantile-matched (median, (p84 - p16) / 2) over CNB arrival delays of all training runs",
                   "rawMean": r4(np.mean(prior_y)), "rawSd": r4(np.std(prior_y, ddof=1))},
        "chains": {c: {"n": int(row["count"]), "lambda": r4(row["lam"]), "offset": r4(row["off"]), "scale": r4(row["sc"])}
                   for c, row in g.sort_index().iterrows()},
    }
    with open(sys.argv[3], "w", encoding="utf-8", newline="\n") as fh:
        json.dump(params, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print(f"\nwrote {len(params['chains'])} chains -> {sys.argv[3]}")
    print(f"no-data prior: centre {params['noData']['mean']} min, sd {params['noData']['sd']} min "
          f"(mean/sd would be {params['noData']['rawMean']} / {params['noData']['rawSd']})")

# ---------------------------------------------------------------- 5. export test cases for the TypeScript parity check
# research/parity.ts runs packages/core engineV2 over these rows and compares with the Python C2 numbers.
# Derived from third-party data: write it under research/data/ (git-ignored).
if len(sys.argv) > 4:
    mu2, sg2 = model_C2(test)
    out = test[["train_no", "date", "chain", "x", "y", "delta"]].assign(mu_c2=np.round(mu2, 6), sigma_c2=np.round(sg2, 6))
    out.to_csv(sys.argv[4], index=False)
    print(f"wrote {len(out):,} test rows -> {sys.argv[4]}")
