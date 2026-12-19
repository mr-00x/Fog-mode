"""Feasibility probe: in winter runs of one train, how much does an upstream delay report
predict the delay at CNB, as a function of the time gap between the report and CNB arrival?"""
import sys
import numpy as np
import pandas as pd

df = pd.read_csv(sys.argv[1], dtype={"train_no": str}, low_memory=False)
df["d"] = pd.to_datetime(df["date"])
df = df[df.d.dt.month.isin([12, 1, 2]) & (df.reported == 1)].copy()
df["t"] = pd.to_datetime(df["reported_at"], utc=True, format="ISO8601")
df = df.drop_duplicates(["date", "station_code"])

cnb = df[df.station_code == "CNB"][["date", "t", "delay_arrival_min"]].rename(columns={"t": "t_cnb", "delay_arrival_min": "y"})
up = df[df.station_code.isin(["NDLS", "GZB", "ALJN", "TDL", "ETW", "PHD", "PNKD"])][["date", "station_code", "t", "delay_arrival_min", "delay_departure_min"]]
up["x"] = up.delay_departure_min.fillna(up.delay_arrival_min)
p = up.merge(cnb, on="date").dropna(subset=["x", "y"])
p["gap"] = (p.t_cnb - p.t).dt.total_seconds() / 60
p = p[p.gap > 0]
mu = p.drop_duplicates("date").y.mean()
s = p.drop_duplicates("date").y.std()
print(f"winter runs with CNB report: {p.date.nunique()} | report->CNB pairs: {len(p)} | CNB delay mu={mu:.0f} s={s:.0f} min")

bins = [0, 60, 120, 180, 240, 360, 2000]
p["bucket"] = pd.cut(p.gap, bins)
rows = []
for b, g in p.groupby("bucket", observed=True):
    if len(g) < 15:
        continue
    slope = np.polyfit(g.x - mu, g.y - mu, 1)[0]
    resid = (g.y - mu) - slope * (g.x - mu)
    rows.append((str(b), len(g), round(g.gap.median()), round(slope, 2), round(resid.std(), 1)))
print(pd.DataFrame(rows, columns=["gap bucket (min)", "pairs", "median gap", "slope = W", "residual sd"]).to_string(index=False))

r = pd.DataFrame(rows, columns=["b", "n", "gap", "W", "sd"])
r = r[r.W > 0]
if len(r) >= 3:
    k, c = np.polyfit(r.gap, np.log(r.W), 1)
    print(f"\nexp fit W = K*exp(-theta*gap): K={np.exp(c):.2f}, theta={-k:.4f}/min, memory time 1/theta={-1/k:.0f} min" if k < 0 else "\nno decay visible")
