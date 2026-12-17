import type { ScenarioDefinition, ScenarioMeta } from './types';

/**
 * Deterministic simulator scenarios (AGENTS.md §4.3).
 *
 * `startBeforeArrivalMin` anchors `simStart = legA.scheduled - startBeforeArrivalMin * 60_000`,
 * so at trip creation (`virtualNow = simStart`), `atMin = 0`.
 * With default `legA.scheduled = 18:00 IST` and `legB.scheduled = 18:35 IST` (35 min gap, 10 min transfer):
 * `atMin = 60` corresponds to `legA.scheduled` (18:00), and `atMin = 95` to `legB.scheduled` (18:35).
 */
export const SCENARIOS: Record<string, ScenarioDefinition> = {
  'dense-fog': {
    id: 'dense-fog',
    name: 'Dense Fog (Demo)',
    description:
      'Feeder delay creeps 8 → 15 → 25 min, feed goes silent for ~25 min with a false recovery report, then delay resumes.',
    defaultFog: 1.4,
    startBeforeArrivalMin: 60,
    feederReports: [
      { atMin: 0, delayMin: 4 },
      { atMin: 6, delayMin: 8 },
      { atMin: 12, delayMin: 15 },
      { atMin: 16, delayMin: 12 }, // brief false recovery; hysteresis prevents flapping back to SAFE
      { atMin: 18, delayMin: 16 },
      // Feed goes silent from atMin 18 to atMin 44 (~26 min gap -> stale then blind)
      { atMin: 44, delayMin: 25 },
      { atMin: 52, delayMin: 28 },
    ],
    onwardReports: [
      { atMin: 0, delayMin: 0 },
      { atMin: 10, delayMin: 0 },
      { atMin: 22, delayMin: 1 },
      { atMin: 34, delayMin: 0 },
      { atMin: 46, delayMin: 0 },
      { atMin: 56, delayMin: 0 },
    ],
  },

  'quiet-night': {
    id: 'quiet-night',
    name: 'Quiet Night',
    description: 'Small delays with frequent fresh telemetry updates. Connection stays SAFE with zero alerts.',
    defaultFog: 1.0,
    startBeforeArrivalMin: 60,
    feederReports: [
      { atMin: 0, delayMin: 2 },
      { atMin: 8, delayMin: 3 },
      { atMin: 16, delayMin: 2 },
      { atMin: 24, delayMin: 3 },
      { atMin: 32, delayMin: 2 },
      { atMin: 40, delayMin: 2 },
      { atMin: 48, delayMin: 1 },
      { atMin: 56, delayMin: 2 },
      { atMin: 62, delayMin: 2, actualAtTransfer: true },
    ],
    onwardReports: [
      { atMin: 0, delayMin: 0 },
      { atMin: 10, delayMin: 0 },
      { atMin: 20, delayMin: 1 },
      { atMin: 30, delayMin: 0 },
      { atMin: 40, delayMin: 0 },
      { atMin: 50, delayMin: 0 },
      { atMin: 60, delayMin: 0 },
    ],
  },

  'tight-squeak': {
    id: 'tight-squeak',
    name: 'Tight Squeak',
    description: 'Feeder runs ~20 min late and arrives just in time for the transfer. Transitions WATCH → DONE.',
    defaultFog: 1.1,
    startBeforeArrivalMin: 60,
    feederReports: [
      { atMin: 0, delayMin: 18 },
      { atMin: 10, delayMin: 19 },
      { atMin: 22, delayMin: 20 },
      { atMin: 35, delayMin: 21 },
      { atMin: 50, delayMin: 21 },
      { atMin: 65, delayMin: 22 },
      { atMin: 82, delayMin: 22, actualAtTransfer: true },
    ],
    onwardReports: [
      { atMin: 0, delayMin: 0 },
      { atMin: 15, delayMin: 0 },
      { atMin: 30, delayMin: 0 },
      { atMin: 45, delayMin: 0 },
      { atMin: 60, delayMin: 0 },
      { atMin: 75, delayMin: 0 },
      { atMin: 90, delayMin: 0 },
      { atMin: 95, delayMin: 0, actualAtTransfer: true },
    ],
  },

  'feeder-cancelled': {
    id: 'feeder-cancelled',
    name: 'Feeder Cancelled',
    description: 'Feeder shows creeping delay, then a late cancellation notice arrives (BROKEN + alternatives).',
    defaultFog: 1.2,
    startBeforeArrivalMin: 60,
    feederReports: [
      { atMin: 0, delayMin: 6 },
      { atMin: 12, delayMin: 15 },
      { atMin: 26, disruption: 'CANCELLED' },
    ],
    onwardReports: [
      { atMin: 0, delayMin: 0 },
      { atMin: 12, delayMin: 0 },
      { atMin: 24, delayMin: 0 },
    ],
  },

  'silent-feed': {
    id: 'silent-feed',
    name: 'Silent Feed',
    description: 'No telemetry at all for Train 1. Engine marks quality as none and refuses to report SAFE.',
    defaultFog: 1.2,
    startBeforeArrivalMin: 60,
    feederReports: [],
    onwardReports: [
      { atMin: 0, delayMin: 0 },
      { atMin: 10, delayMin: 0 },
      { atMin: 20, delayMin: 0 },
      { atMin: 30, delayMin: 0 },
      { atMin: 40, delayMin: 0 },
    ],
  },
};

export const DEFAULT_SCENARIO_ID = 'dense-fog';

export function getScenario(id?: string): ScenarioDefinition {
  if (id && SCENARIOS[id]) return SCENARIOS[id];
  return SCENARIOS[DEFAULT_SCENARIO_ID];
}

export function listScenarioMeta(): ScenarioMeta[] {
  return Object.values(SCENARIOS).map(({ id, name, description, defaultFog }) => ({
    id,
    name,
    description,
    defaultFog,
  }));
}
