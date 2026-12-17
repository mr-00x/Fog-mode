import type { Alternative, Assessment, Disruption, Quality, State } from './engine';

export type TripStatus = 'ACTIVE' | 'CLOSED';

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
  };
  legB: {
    train: string;
    station: string;
    schedDeparture: string;
  };
  transferMin: number;
  fog?: number;
  scenarioId?: string;
  simSpeed?: number;
  email?: string;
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
}

export interface Observation {
  delayMin?: number;
  observedAt?: number; // epoch ms UTC
  actual?: number; // epoch ms UTC
  disruption?: Disruption;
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
