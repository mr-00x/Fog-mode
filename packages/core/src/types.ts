import type { Alternative, Assessment, Disruption, Quality, State } from './engine';

export type TripStatus = 'ACTIVE' | 'CLOSED';

export type DataSource = 'sim' | 'live';

export type TripMode = 'simulated' | 'live';

export type TripEngine = 'v1' | 'v2';

/**
 * Slim parsed snapshot of one RailCore /v1/trains/{train}/live response.
 * Kept around ~1 KB when serialised. Never store or log the raw API body.
 */
export interface LiveLegRecord {
  train: string;
  runStartDate: string; // YYYY-MM-DD (origin departure date)
  fetchedAt: number; // epoch ms UTC
  status: string;
  final: boolean; // true when transfer station has has_arrived or actual_arrival
  actualTime: number | null; // epoch ms UTC of actual_arrival at transfer station
  cancellation: {
    status: string;
    fully_cancelled: boolean;
  } | null;
  transfer: {
    station_code: string;
    sequence: number;
    day: number;
    scheduled_arrival: string | null;
    scheduled_departure: string | null;
    actual_arrival: string | null;
    actual_departure: string | null;
    has_arrived: boolean;
    has_departed: boolean;
    is_stopping: boolean;
    is_diverted: boolean;
    platform_number: string | null;
  };
  reported: {
    station_code: string;
    sequence: number;
    delayMin: number | null;
    observedAt: number | null;
  } | null;
  top: {
    delay_minutes: number | null;
    last_reported_at: string | null;
    freshness_state: string | null;
    confidence: string | null;
    status_text: string | null;
    current_station_code: string | null;
  };
}

export interface LiveAlternative {
  train_number: string;
  train_name: string;
  scheduled_departure: string | null;
  estimated_departure: string | null;
  departure_delay_minutes: number | null;
  timing_basis: string | null;
  last_reported_at: string | null;
  platform_number: string | null;
  status: string;
  cancelled: boolean;
  destination_station_name: string | null;
  sourceLabel: 'RailCore estimate';
  ageMin: number | null;
}

export interface LegSourceInfo {
  dataSource: DataSource;
  observedAt?: number;
  ageMin?: number;
  station?: string;
  delayMin?: number;
  estimated: false;
  assumed?: boolean;
  unavailable?: boolean;
  quotaReached?: boolean;
  noReport?: boolean;
}

export interface LegDebugSummary {
  topDelayMin: number | null;
  topLastReportedAt: string | null;
  freshnessState: string | null;
  confidence: string | null;
  status: string;
  statusText: string | null;
  currentStationCode: string | null;
  cancellationStatus: string | null;
  fullyCancelled: boolean;
  assumed?: boolean;
  extraReasons?: string[];
  runStartDate?: string;
  platformNumber?: string | null;
  isDiverted?: boolean;
}

export interface TripLegStored {
  train: string;
  station: string;
  schedTime: string; // ISO string with +05:30
  scheduled: number; // epoch ms UTC
}

export interface TripRecord {
  tripId: string;
  status: TripStatus;
  legA: TripLegStored;
  legB: TripLegStored;
  transferMin: number;
  fog: number;
  scenarioId: string;
  simStart: number; // epoch ms UTC
  simSpeed: number;
  createdAt: number; // epoch ms UTC
  state: State;
  improveStreak: number;
  lastAssessment: Assessment;
  lastAlternatives: Alternative[];
  version: number;
  email?: string;
  ttl: number; // epoch seconds
  mode?: TripMode;
  dataSource?: DataSource;
  engine?: TripEngine;
  lastLiveRecordA?: LiveLegRecord;
  lastLiveRecordB?: LiveLegRecord;
  lastSourceA?: LegSourceInfo;
  lastSourceB?: LegSourceInfo;
  lastDebugA?: LegDebugSummary;
  lastDebugB?: LegDebugSummary;
  lastLiveRefreshAt?: number;
  liveAlternatives?: LiveAlternative[];
  liveAlternativesNote?: string;
  runStartDateA?: string;
  runStartDateB?: string;
}

export interface TripEvent {
  id: string;
  at: number; // epoch ms UTC
  from: State | null;
  to: State;
  prob: number;
  reasons: string[];
  notified: boolean;
}

export interface CreateTripRequest {
  legA: {
    train: string;
    station: string;
    schedArrival: string;
    runStartDate?: string;
  };
  legB: {
    train: string;
    station: string;
    schedDeparture: string;
    runStartDate?: string;
  };
  transferMin: number;
  fog?: number;
  scenarioId?: string;
  simSpeed?: number;
  email?: string;
  dataSource?: DataSource;
  mode?: TripMode;
}

export interface CreateTripResponse {
  tripId: string;
}

export interface TripDetailResponse {
  trip: TripRecord;
  assessment: Assessment;
  alternatives: Alternative[];
  events: TripEvent[];
  simNow: number;
  mode?: TripMode;
  dataSource?: DataSource;
  engine?: TripEngine;
  model?: TripEngine;
  paramsVersion?: string;
  paramSourceA?: string;
  paramSourceB?: string;
  nextRefreshAt?: string; // ISO string when live manual refresh bypass is next allowed
  refreshThrottled?: boolean;
  liveAlternatives?: LiveAlternative[];
  liveAlternativesNote?: string;
  sources?: {
    A?: LegSourceInfo;
    B?: LegSourceInfo;
  };
  debug?: {
    A?: LegDebugSummary;
    B?: LegDebugSummary;
  };
}

export interface StationMeta {
  code: string;
  name: string;
  defaultTransferMin: number;
}

export interface TrainMeta {
  number: string;
  name: string;
  corridor: string;
  station: string;
  role: 'FEEDER' | 'ONWARD';
  defaultTimeIST: string;
  origin: string;
  destination: string;
}

export interface ScenarioMeta {
  id: string;
  name: string;
  description: string;
  defaultFog: number;
}

export type FogRuntime = 'aws' | 'local';

export interface MetaResponse {
  runtime: FogRuntime;
  scenarios: ScenarioMeta[];
  stations: StationMeta[];
  trains: TrainMeta[];
  defaults: {
    scenarioId: string;
    simSpeed: number;
    fog: number;
    transferMin: number;
    station: string;
    demoTrip: {
      legA: { train: string; station: string; offsetFromNowMin: number };
      legB: { train: string; station: string; offsetFromNowMin: number };
      transferMin: number;
      fog: number;
      scenarioId: string;
      simSpeed: number;
    };
  };
  notice: string;
  liveModeLabel?: string;
  liveEnabled?: boolean;
}

export interface Observation {
  delayMin?: number;
  observedAt?: number; // epoch ms UTC
  actual?: number; // epoch ms UTC
  disruption?: Disruption;
  chain?: string;
  source?: LegSourceInfo;
  debug?: LegDebugSummary;
  liveRecord?: LiveLegRecord;
}

export interface ScenarioReport {
  atMin: number; // minutes from scenario start (simStart)
  delayMin?: number;
  disruption?: Disruption;
  actualAtTransfer?: boolean;
}

export interface ScenarioDefinition extends ScenarioMeta {
  startBeforeArrivalMin: number;
  feederReports: ScenarioReport[];
  onwardReports: ScenarioReport[];
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

export type { Alternative, Assessment, Disruption, Quality, State };
