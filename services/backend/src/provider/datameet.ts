/**
 * Timetable-only source from datameet/railways (CC0, 2016 snapshot). Last fallback of the live-data router:
 * it knows scheduled times, never delays, so its Observation is always {} ("no live report").
 * Build the index with `npm run timetable:index` (git-ignored, research/data/datameet/timetable_index.json).
 */
import { existsSync, readFileSync } from 'node:fs';
import { ist, type LiveObservation, type Side, type StationRow } from './railradar';

export type TimetableStop = [code: string, name: string, arrival: string | null, departure: string | null, day: number];
export interface TimetableIndex {
  source: string;
  trains: Record<string, { name: string; stops: TimetableStop[] }>;
}

export const DEFAULT_TIMETABLE_INDEX = 'research/data/datameet/timetable_index.json';

let cached: { path: string; index: TimetableIndex } | undefined;

/** Load (once) and return the index, or undefined when the file is missing. */
export function loadTimetableIndex(path = process.env.TIMETABLE_INDEX ?? DEFAULT_TIMETABLE_INDEX): TimetableIndex | undefined {
  if (cached?.path === path) return cached.index;
  if (!existsSync(path)) return undefined;
  const index = JSON.parse(readFileSync(path, 'utf8')) as TimetableIndex;
  cached = { path, index };
  return index;
}

/** IST date string (YYYY-MM-DD) of `now`. */
export function istDate(now = Date.now()): string {
  return new Date(now + 330 * 60_000).toISOString().slice(0, 10);
}

/** Epoch ms of an IST wall-clock time on day `day` (1 = the run's start date). */
function istEpoch(runDate: string, hhmmss: string, day: number): number {
  const base = Date.parse(`${runDate}T${hhmmss.length === 5 ? `${hhmmss}:00` : hhmmss}+05:30`);
  return base + (day - 1) * 86_400_000;
}

export function timetableToObservation(index: TimetableIndex, train: string, transferStation: string, side: Side, runDate = istDate()): LiveObservation {
  const t = index.trains[train];
  if (!t) throw new Error(`Train ${train} is not in the timetable (${index.source})`);
  const transfer = transferStation.toUpperCase();
  const ti = t.stops.findIndex((s) => s[0] === transfer);
  if (ti < 0) throw new Error(`Station ${transfer} is not on train ${train}'s route in the timetable`);

  const when = (s: TimetableStop, dep: boolean): number | undefined => {
    const hh = dep ? s[3] ?? s[2] : s[2] ?? s[3];
    return hh ? istEpoch(runDate, hh, s[4]) : undefined;
  };
  const stations: StationRow[] = t.stops.slice(0, ti + 1).map((s, i) => ({
    station: s[0],
    name: s[1],
    scheduled: ist(when(s, i !== ti || side === 'departure')),
    kind: 'none',
  }));
  return {
    provider: 'datameet',
    train,
    trainName: t.name,
    runDate,
    transferStation: transfer,
    side,
    observation: {},
    scheduledAt: when(t.stops[ti], side === 'departure'),
    readable: { scheduledAtTransfer: ist(when(t.stops[ti], side === 'departure')) },
    reportKind: 'none',
    trackingMode: 'timetable',
    exceptions: [],
    warnings: [
      'Timetable only: no live report, so the engine treats this leg as "no data".',
      `Times are from ${index.source} and may be out of date.`,
    ],
    stations,
  };
}
