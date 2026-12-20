/**
 * Parity check: run the TypeScript engineV2 over every test-winter case and compare with the Python backtest.
 *
 * Input: the CSV written by `backtest.py`'s 4th argument (train_no,date,chain,x,y,delta,mu_c2,sigma_c2).
 * Usage (repo root): npx tsx research/parity.ts research/data/test_pairs_c2.csv
 *
 * Reports (1) row-level agreement of mean and sigma where the TS floor is not active, and (2) test metrics
 * computed from the TS engine's own predictions (including its floor) next to the Python ones.
 */
import { readFileSync } from 'node:fs';
import { phi } from '../packages/core/src/engine';
import { DEFAULT_PARAMS_V2, projectV2 } from '../packages/core/src/engineV2';

const MIN = 60_000;
const SLACKS = [30, 60, 90, 120, 180];
const TRANSFER = 10;
const BASE = Date.UTC(2026, 0, 10, 2, 0);

const pdf = (z: number): number => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
const crps = (y: number, mu: number, s: number): number => {
  const z = (y - mu) / s;
  return s * (z * (2 * phi(z) - 1) + 2 * pdf(z) - 1 / Math.sqrt(Math.PI));
};

const [header, ...lines] = readFileSync(process.argv[2], 'utf8').trim().split(/\r?\n/);
const col = Object.fromEntries(header.split(',').map((h, i) => [h, i]));

let n = 0, floorRows = 0, clampRows = 0, maxDm = 0, maxRelDs = 0;
const acc = { ts: { crps: 0, cov: 0, brier: 0 }, py: { crps: 0, cov: 0, brier: 0 } };
let brierN = 0;

for (const line of lines) {
  const f = line.split(',');
  const x = Number(f[col.x]), y = Number(f[col.y]), delta = Number(f[col.delta]);
  const muPy = Number(f[col.mu_c2]), sgPy = Number(f[col.sigma_c2]);
  const chain = f[col.chain];
  // Build a leg whose report-to-event gap is exactly `delta`: report at BASE, expected arrival BASE + delta.
  const scheduled = BASE + (delta - x) * MIN;
  const pr = projectV2({ scheduled, delayMin: x, observedAt: BASE, chain }, BASE, false, DEFAULT_PARAMS_V2);
  const muTs = (pr.time - scheduled) / MIN;
  const sgTs = pr.sigma;
  n++;

  const clamped = pr.time === BASE && scheduled + muPy * MIN < BASE;
  const floored = muPy < Math.min(0, x);
  if (clamped) clampRows++;
  if (floored) floorRows++;
  if (!clamped && !floored) {
    maxDm = Math.max(maxDm, Math.abs(muTs - muPy));
    maxRelDs = Math.max(maxRelDs, Math.abs(sgTs / sgPy - 1));
  }

  for (const [k, mu, s] of [['ts', muTs, sgTs], ['py', muPy, sgPy]] as const) {
    acc[k].crps += crps(y, mu, s);
    acc[k].cov += Math.abs(y - mu) <= 1.2816 * s ? 1 : 0;
    for (const S of SLACKS) {
      const p = phi((S - TRANSFER - mu) / s);
      const o = y <= S - TRANSFER ? 1 : 0;
      acc[k].brier += (p - o) ** 2;
    }
  }
  brierN += SLACKS.length;
}

const fmt = (v: number, d = 4): string => v.toFixed(d);
console.log(`engineV2 params ${DEFAULT_PARAMS_V2.version}, localMinDeltaMin=${DEFAULT_PARAMS_V2.localMinDeltaMin}`);
console.log(`rows: ${n.toLocaleString()} | TS floor active (Python mean < min(0, x)): ${floorRows.toLocaleString()} | clamped to now: ${clampRows}`);
console.log(`row agreement where no floor/clamp: max |mean diff| = ${fmt(maxDm)} min, max relative sigma diff = ${fmt(maxRelDs * 100, 3)}%`);
console.log('test-winter metrics            TS engineV2   Python C2');
console.log(`  CRPS (min)                   ${fmt(acc.ts.crps / n, 3).padStart(10)}  ${fmt(acc.py.crps / n, 3).padStart(10)}`);
console.log(`  80% coverage                 ${fmt(acc.ts.cov / n, 4).padStart(10)}  ${fmt(acc.py.cov / n, 4).padStart(10)}`);
console.log(`  Brier (connection)           ${fmt(acc.ts.brier / brierN, 4).padStart(10)}  ${fmt(acc.py.brier / brierN, 4).padStart(10)}`);
