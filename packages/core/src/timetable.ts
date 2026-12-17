import { istToEpoch, type Candidate } from './engine';
import type { StationMeta, TrainMeta } from './types';

export const TIMETABLE_LABEL = 'Sample timetable';

export const STATIONS: StationMeta[] = [
  { code: 'CNB', name: 'Kanpur Central', defaultTransferMin: 10 },
  { code: 'NDLS', name: 'New Delhi', defaultTransferMin: 20 },
  { code: 'LKO', name: 'Lucknow Charbagh', defaultTransferMin: 10 },
  { code: 'PRYJ', name: 'Prayagraj Jn', defaultTransferMin: 10 },
  { code: 'GZB', name: 'Ghaziabad Jn', defaultTransferMin: 5 },
];

export const TRAINS: TrainMeta[] = [
  // CNB (Kanpur Central) — Feeders arriving
  {
    number: '12420',
    name: 'Gomti Express',
    corridor: 'NDLS → CNB → LKO',
    station: 'CNB',
    role: 'FEEDER',
    defaultTimeIST: '18:00',
    origin: 'NDLS',
    destination: 'LKO',
  },
  {
    number: '12004',
    name: 'Lucknow Swarna Shatabdi',
    corridor: 'NDLS → CNB → LKO',
    station: 'CNB',
    role: 'FEEDER',
    defaultTimeIST: '11:20',
    origin: 'NDLS',
    destination: 'LKO',
  },
  {
    number: '12302',
    name: 'Howrah Rajdhani',
    corridor: 'NDLS → CNB → PRYJ',
    station: 'CNB',
    role: 'FEEDER',
    defaultTimeIST: '21:35',
    origin: 'NDLS',
    destination: 'HWH',
  },
  {
    number: '12556',
    name: 'Gorakhdham SF Express',
    corridor: 'NDLS → CNB → LKO',
    station: 'CNB',
    role: 'FEEDER',
    defaultTimeIST: '04:30',
    origin: 'BHI',
    destination: 'GKP',
  },
  {
    number: '12034',
    name: 'Kanpur Shatabdi',
    corridor: 'NDLS → CNB',
    station: 'CNB',
    role: 'FEEDER',
    defaultTimeIST: '20:50',
    origin: 'NDLS',
    destination: 'CNB',
  },
  {
    number: '14164',
    name: 'Sangam Express',
    corridor: 'GZB → CNB → PRYJ',
    station: 'CNB',
    role: 'FEEDER',
    defaultTimeIST: '08:15',
    origin: 'MB',
    destination: 'PRYJ',
  },

  // CNB (Kanpur Central) — Onward departures (including alternatives)
  {
    number: '22434',
    name: 'Ghazipur City SF Express',
    corridor: 'CNB → LKO',
    station: 'CNB',
    role: 'ONWARD',
    defaultTimeIST: '18:35',
    origin: 'ANVT',
    destination: 'GCT',
  },
  {
    number: '15066',
    name: 'Panvel–Gorakhpur Express',
    corridor: 'CNB → LKO',
    station: 'CNB',
    role: 'ONWARD',
    defaultTimeIST: '19:05',
    origin: 'PNVL',
    destination: 'GKP',
  },
  {
    number: '11109',
    name: 'VGLJ–Lucknow Intercity',
    corridor: 'CNB → LKO',
    station: 'CNB',
    role: 'ONWARD',
    defaultTimeIST: '19:45',
    origin: 'VGLJ',
    destination: 'LJN',
  },
  {
    number: '14101',
    name: 'Prayagraj–Kanpur Intercity',
    corridor: 'CNB → PRYJ',
    station: 'CNB',
    role: 'ONWARD',
    defaultTimeIST: '20:20',
    origin: 'CNB',
    destination: 'PRYJ',
  },
  {
    number: '12003',
    name: 'New Delhi Swarna Shatabdi',
    corridor: 'CNB → NDLS',
    station: 'CNB',
    role: 'ONWARD',
    defaultTimeIST: '21:15',
    origin: 'LJN',
    destination: 'NDLS',
  },
  {
    number: '14218',
    name: 'Unchahar Express',
    corridor: 'CNB → PRYJ',
    station: 'CNB',
    role: 'ONWARD',
    defaultTimeIST: '22:10',
    origin: 'CDG',
    destination: 'PRYJ',
  },
  {
    number: '12180',
    name: 'Agra–Lucknow Intercity',
    corridor: 'CNB → LKO',
    station: 'CNB',
    role: 'ONWARD',
    defaultTimeIST: '09:05',
    origin: 'AF',
    destination: 'LJN',
  },
  {
    number: '15003',
    name: 'Chauri Chaura Express',
    corridor: 'CNB → PRYJ',
    station: 'CNB',
    role: 'ONWARD',
    defaultTimeIST: '16:50',
    origin: 'CNB',
    destination: 'GKP',
  },

  // NDLS (New Delhi)
  {
    number: '12419',
    name: 'Gomti Express',
    corridor: 'LKO → CNB → NDLS',
    station: 'NDLS',
    role: 'FEEDER',
    defaultTimeIST: '15:00',
    origin: 'LKO',
    destination: 'NDLS',
  },
  {
    number: '12952',
    name: 'Mumbai Tejas Rajdhani',
    corridor: 'NDLS → MMCT',
    station: 'NDLS',
    role: 'ONWARD',
    defaultTimeIST: '16:55',
    origin: 'NDLS',
    destination: 'MMCT',
  },
  {
    number: '12002',
    name: 'Bhopal Shatabdi',
    corridor: 'NDLS → RKMP',
    station: 'NDLS',
    role: 'ONWARD',
    defaultTimeIST: '06:00',
    origin: 'NDLS',
    destination: 'RKMP',
  },

  // LKO (Lucknow Charbagh)
  {
    number: '12230',
    name: 'Lucknow Mail',
    corridor: 'NDLS → LKO',
    station: 'LKO',
    role: 'FEEDER',
    defaultTimeIST: '06:55',
    origin: 'NDLS',
    destination: 'LKO',
  },
  {
    number: '15008',
    name: 'Krishak Express',
    corridor: 'LKO → GKP',
    station: 'LKO',
    role: 'ONWARD',
    defaultTimeIST: '23:10',
    origin: 'LJN',
    destination: 'BSB',
  },

  // PRYJ (Prayagraj Jn)
  {
    number: '12418',
    name: 'Prayagraj Express',
    corridor: 'NDLS → CNB → PRYJ',
    station: 'PRYJ',
    role: 'FEEDER',
    defaultTimeIST: '07:00',
    origin: 'NDLS',
    destination: 'PRYJ',
  },
  {
    number: '12168',
    name: 'BSB–LTT SF Express',
    corridor: 'PRYJ → LTT',
    station: 'PRYJ',
    role: 'ONWARD',
    defaultTimeIST: '12:35',
    origin: 'BSB',
    destination: 'LTT',
  },

  // GZB (Ghaziabad Jn)
  {
    number: '12056',
    name: 'Jan Shatabdi Express',
    corridor: 'DDN → GZB → NDLS',
    station: 'GZB',
    role: 'FEEDER',
    defaultTimeIST: '10:20',
    origin: 'DDN',
    destination: 'NDLS',
  },
  {
    number: '12398',
    name: 'Mahabodhi Express',
    corridor: 'GZB → CNB → GAYA',
    station: 'GZB',
    role: 'ONWARD',
    defaultTimeIST: '13:30',
    origin: 'NDLS',
    destination: 'GAYA',
  },
];

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** Format an epoch ms UTC timestamp as YYYY-MM-DD in IST. */
export function epochToIstDate(epochMs: number): string {
  const d = new Date(epochMs + IST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Build alternative onward candidates at `station` for a trip around `legAScheduled` (epoch ms). */
export function timetableCandidates(
  station: string,
  excludeTrain: string,
  legAScheduled: number,
  now: number,
): Candidate[] {
  const dateStr = epochToIstDate(legAScheduled);
  const stationOnwards = TRAINS.filter((t) => t.station === station && t.role === 'ONWARD' && t.number !== excludeTrain);
  const pool = stationOnwards.length > 0 ? stationOnwards : TRAINS.filter((t) => t.role === 'ONWARD' && t.number !== excludeTrain);

  const candidates: Candidate[] = [];
  for (const t of pool) {
    const t0 = istToEpoch(dateStr, t.defaultTimeIST, 0);
    const t1 = istToEpoch(dateStr, t.defaultTimeIST, 1);
    const sched = t0 >= legAScheduled ? t0 : t1;
    if (sched - legAScheduled > 12 * 3_600_000) continue;
    // Candidate has mild fresh simulated telemetry so rankAlternatives produces useful probabilities
    candidates.push({
      id: `${t.number}@${epochToIstDate(sched)}`,
      label: `${t.number} ${t.name}`,
      scheduledDeparture: sched,
      delayMin: 2,
      observedAt: now - 3 * 60_000,
    });
  }

  // Ensure there is always at least one catchable fallback if the user picked an unusual time
  if (candidates.length === 0) {
    const fallbackTimes = [45, 90, 150];
    fallbackTimes.forEach((offsetMin, idx) => {
      const sched = legAScheduled + offsetMin * 60_000;
      const num = String(15100 + idx);
      candidates.push({
        id: `${num}@${epochToIstDate(sched)}`,
        label: `${num} Corridor Special`,
        scheduledDeparture: sched,
        delayMin: 0,
        observedAt: now - 2 * 60_000,
      });
    });
  }

  return candidates.sort((a, b) => a.scheduledDeparture - b.scheduledDeparture);
}

export function getStationDefaultTransfer(code: string): number {
  return STATIONS.find((s) => s.code === code)?.defaultTransferMin ?? 10;
}

export const ONE_DAY_MS = DAY_MS;
