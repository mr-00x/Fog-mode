import {
  advance,
  assess,
  DEFAULT_PARAMS,
  DEFAULT_SCENARIO_ID,
  getScenario,
  listScenarioMeta,
  rankAlternatives,
  STATIONS,
  TIMETABLE_LABEL,
  TRAINS,
  timetableCandidates,
  virtualNow,
  type CreateTripRequest,
  type CreateTripResponse,
  type Leg,
  type MetaResponse,
  type ScenarioReport,
  type State,
  type TripDetailResponse,
  type TripEvent,
  type TripRecord,
} from '@fog/core';

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '');
const USE_LOCAL_MOCK = !API_BASE && import.meta.env.DEV;

const RECENT_TRIPS_KEY = 'fog_recent_trips_v1';
const LAST_SEEN_EVENT_PREFIX = 'fog_last_evt_';

export interface RecentTripEntry {
  tripId: string;
  label: string;
  createdAt: number;
}

export function getRecentTrips(): RecentTripEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_TRIPS_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as RecentTripEntry[];
  } catch {
    return [];
  }
}

export function saveRecentTrip(entry: RecentTripEntry): void {
  try {
    const prev = getRecentTrips().filter((t) => t.tripId !== entry.tripId);
    const next = [entry, ...prev].slice(0, 6);
    localStorage.setItem(RECENT_TRIPS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function getLastSeenEventId(tripId: string): string | null {
  try {
    return localStorage.getItem(`${LAST_SEEN_EVENT_PREFIX}${tripId}`);
  } catch {
    return null;
  }
}

export function setLastSeenEventId(tripId: string, eventId: string): void {
  try {
    localStorage.setItem(`${LAST_SEEN_EVENT_PREFIX}${tripId}`, eventId);
  } catch {
    // ignore
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// Local-only simulator fallback for `npm run dev:web` when VITE_API_URL is unset
const mockStore = {
  trips: new Map<string, TripRecord>(),
  events: new Map<string, TripEvent[]>(),
};

function mockObserveLeg(scenarioId: string, simStart: number, leg: 'A' | 'B', scheduled: number, now: number): Leg {
  const scenario = getScenario(scenarioId);
  const reports = leg === 'A' ? scenario.feederReports : scenario.onwardReports;
  const elapsedMin = (now - simStart) / 60_000;
  let latest: ScenarioReport | undefined;
  for (const r of reports) {
    if (r.atMin <= elapsedMin && (!latest || r.atMin >= latest.atMin)) latest = r;
  }
  if (!latest) return { scheduled };
  const observedAt = simStart + latest.atMin * 60_000;
  return {
    scheduled,
    ...(latest.delayMin !== undefined ? { delayMin: latest.delayMin } : {}),
    observedAt,
    ...(latest.actualAtTransfer ? { actual: observedAt } : {}),
    ...(latest.disruption ? { disruption: latest.disruption } : {}),
  };
}

function mockEvaluate(tripId: string): TripDetailResponse {
  const trip = mockStore.trips.get(tripId);
  if (!trip) throw new ApiError(404, 'TRIP_NOT_FOUND', `Trip ${tripId} not found`);
  const simNow = virtualNow(trip, Date.now());
  const finalStates = new Set<State>(['DONE', 'MISSED', 'BROKEN']);
  if (trip.status === 'CLOSED' || finalStates.has(trip.state)) {
    return {
      trip,
      assessment: trip.lastAssessment,
      alternatives: trip.lastAlternatives,
      events: mockStore.events.get(tripId) ?? [],
      simNow,
    };
  }
  const legA = mockObserveLeg(trip.scenarioId, trip.simStart, 'A', trip.legA.scheduled, simNow);
  const legB = mockObserveLeg(trip.scenarioId, trip.simStart, 'B', trip.legB.scheduled, simNow);
  const params = { ...DEFAULT_PARAMS, fog: trip.fog };
  const asmt = assess(legA, legB, trip.transferMin, simNow, params);
  const tr = advance(trip.version === 0 ? undefined : { state: trip.state, improveStreak: trip.improveStreak }, asmt, params);
  const alts = rankAlternatives(
    timetableCandidates(trip.legB.station, trip.legB.train, trip.legA.scheduled, simNow),
    asmt,
    trip.transferMin,
    simNow,
    params,
  );
  const close = finalStates.has(tr.state);
  const evts = mockStore.events.get(tripId) ?? [];
  if (tr.changed) {
    evts.push({
      id: `evt_${Math.round(simNow)}_${trip.version + 1}`,
      at: simNow,
      from: trip.version === 0 ? null : trip.state,
      to: tr.state,
      prob: asmt.prob,
      reasons: asmt.reasons,
      notified: tr.notify,
    });
    mockStore.events.set(tripId, evts);
  }
  const updated: TripRecord = {
    ...trip,
    status: close ? 'CLOSED' : 'ACTIVE',
    state: tr.state,
    improveStreak: tr.improveStreak,
    lastAssessment: asmt,
    lastAlternatives: alts,
    version: trip.version + 1,
  };
  mockStore.trips.set(tripId, updated);
  return { trip: updated, assessment: asmt, alternatives: alts, events: [...evts], simNow };
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  if (!API_BASE) {
    throw new ApiError(500, 'MISSING_API_URL', 'VITE_API_URL is not configured');
  }
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const errBody = data as { error?: { code?: string; message?: string } } | null;
    throw new ApiError(
      res.status,
      errBody?.error?.code ?? 'HTTP_ERROR',
      errBody?.error?.message ?? `Request failed with ${res.status}`,
    );
  }
  return data as T;
}

export async function fetchMeta(): Promise<MetaResponse> {
  if (USE_LOCAL_MOCK) {
    return {
      runtime: 'local',
      scenarios: listScenarioMeta(),
      stations: STATIONS,
      trains: TRAINS,
      defaults: {
        scenarioId: DEFAULT_SCENARIO_ID,
        simSpeed: 60,
        fog: 1.4,
        transferMin: 10,
        station: 'CNB',
        demoTrip: {
          legA: { train: '12420', station: 'CNB', offsetFromNowMin: 60 },
          legB: { train: '22434', station: 'CNB', offsetFromNowMin: 95 },
          transferMin: 10,
          fog: 1.4,
          scenarioId: DEFAULT_SCENARIO_ID,
          simSpeed: 60,
        },
      },
      notice: `Simulated feed · ${TIMETABLE_LABEL} (Local dev mode)`,
    };
  }
  return requestJson<MetaResponse>('/meta');
}

export async function createTrip(payload: CreateTripRequest): Promise<CreateTripResponse> {
  if (USE_LOCAL_MOCK) {
    const id = `mock_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36).slice(-4)}`;
    const scenario = getScenario(payload.scenarioId);
    const schedA = Date.parse(payload.legA.schedArrival);
    const schedB = Date.parse(payload.legB.schedDeparture);
    const now = Date.now();
    const simStart = schedA - scenario.startBeforeArrivalMin * 60_000;
    const trip: TripRecord = {
      tripId: id,
      status: 'ACTIVE',
      legA: { train: payload.legA.train, station: payload.legA.station, schedTime: payload.legA.schedArrival, scheduled: schedA },
      legB: { train: payload.legB.train, station: payload.legB.station, schedTime: payload.legB.schedDeparture, scheduled: schedB },
      transferMin: payload.transferMin,
      fog: payload.fog ?? scenario.defaultFog,
      scenarioId: scenario.id,
      simStart,
      simSpeed: payload.simSpeed ?? 60,
      createdAt: now,
      state: 'SAFE',
      improveStreak: 0,
      lastAssessment: {
        raw: 'SAFE',
        prob: 1,
        slackMin: 0,
        sigmaMin: 0,
        sigmaA: 0,
        sigmaB: 0,
        predictedArrival: schedA,
        predictedDeparture: schedB,
        qualityA: 'none',
        qualityB: 'none',
        staleMinA: 0,
        staleMinB: 0,
        reasons: [],
      },
      lastAlternatives: [],
      version: 0,
      ...(payload.email ? { email: payload.email } : {}),
      ttl: Math.floor((now + 7 * 86_400_000) / 1000),
    };
    mockStore.trips.set(id, trip);
    mockStore.events.set(id, []);
    mockEvaluate(id);
    return { tripId: id };
  }
  return requestJson<CreateTripResponse>('/trips', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function getTrip(tripId: string): Promise<TripDetailResponse> {
  if (USE_LOCAL_MOCK) {
    // Advance evaluation on poll in local dev mock so there's no need for a separate local cron
    return mockEvaluate(tripId);
  }
  return requestJson<TripDetailResponse>(`/trips/${encodeURIComponent(tripId)}`);
}

export async function evaluateTripNow(tripId: string): Promise<TripDetailResponse> {
  if (USE_LOCAL_MOCK) {
    return mockEvaluate(tripId);
  }
  return requestJson<TripDetailResponse>(`/trips/${encodeURIComponent(tripId)}/evaluate`, {
    method: 'POST',
  });
}

export async function closeTrip(tripId: string): Promise<void> {
  if (USE_LOCAL_MOCK) {
    const trip = mockStore.trips.get(tripId);
    if (!trip) throw new ApiError(404, 'TRIP_NOT_FOUND', `Trip ${tripId} not found`);
    mockStore.trips.set(tripId, { ...trip, status: 'CLOSED' });
    return;
  }
  return requestJson<void>(`/trips/${encodeURIComponent(tripId)}`, {
    method: 'DELETE',
  });
}

export const isMockMode = USE_LOCAL_MOCK;
