/**
 * Build a compact per-train timetable index from datameet/railways (CC0, https://github.com/datameet/railways).
 * The data is a 2016 snapshot: train numbers, stops and times may have changed since. It is the live-data router's
 * last fallback only (scheduled times, never delays).
 *
 *   npm run timetable:index                      # downloads into research/data/datameet/ if missing, then builds
 *   npx tsx scripts/build-timetable-index.ts <schedules.json> <out.json>
 *
 * Output: { source, builtAt, trains: { "<number>": { name, stops: [[code, name, arrival|null, departure|null, day], ...] } } }
 * Stops keep datameet's row order (route order). Times are IST "HH:MM:SS".
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const DIR = 'research/data/datameet';
const SRC_URL = 'https://raw.githubusercontent.com/datameet/railways/master/schedules.json';
const src = process.argv[2] ?? `${DIR}/schedules.json`;
const out = process.argv[3] ?? `${DIR}/timetable_index.json`;

interface Row {
  id: number;
  train_number: string;
  train_name: string;
  station_code: string;
  station_name: string;
  arrival: string;
  departure: string;
  day: number | null;
}

async function main(): Promise<void> {
  if (!existsSync(src)) {
    console.log(`Downloading ${SRC_URL} (~82 MB) ...`);
    const res = await fetch(SRC_URL);
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    mkdirSync(dirname(src), { recursive: true });
    writeFileSync(src, Buffer.from(await res.arrayBuffer()));
  }
  const rows = JSON.parse(readFileSync(src, 'utf8')) as Row[];
  const time = (t: string) => (/^\d{2}:\d{2}(:\d{2})?$/.test(t) ? t : null);
  const byTrain = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.train_number || !r.station_code) continue;
    const list = byTrain.get(r.train_number) ?? [];
    list.push(r);
    byTrain.set(r.train_number, list);
  }
  const trains: Record<string, { name: string; stops: [string, string, string | null, string | null, number][] }> = {};
  for (const [no, list] of byTrain) {
    list.sort((a, b) => a.id - b.id);
    trains[no] = {
      name: list[0].train_name,
      stops: list.map((r) => [r.station_code, r.station_name, time(r.arrival), time(r.departure), r.day ?? 1]),
    };
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ source: 'datameet/railways (CC0), 2016 snapshot', builtAt: new Date().toISOString(), trains }));
  console.log(`${Object.keys(trains).length} trains, ${rows.length} stop rows -> ${out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
