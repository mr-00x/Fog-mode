import { getScenario, type Observation, type ScenarioReport, type TripRecord } from '@fog/core';
import type { TrainProvider } from './types';

const MIN_MS = 60_000;

export class SimProvider implements TrainProvider {
  observe(
    trip: Pick<TripRecord, 'scenarioId' | 'simStart' | 'legA' | 'legB'>,
    leg: 'A' | 'B',
    now: number,
  ): Observation {
    const scenario = getScenario(trip.scenarioId);
    const reports = leg === 'A' ? scenario.feederReports : scenario.onwardReports;
    const elapsedMin = (now - trip.simStart) / MIN_MS;

    let latest: ScenarioReport | undefined;
    for (const r of reports) {
      if (r.atMin <= elapsedMin && (!latest || r.atMin >= latest.atMin)) {
        latest = r;
      }
    }

    if (!latest) return {};

    const observedAt = trip.simStart + latest.atMin * MIN_MS;
    const obs: Observation = {
      observedAt,
    };
    if (latest.delayMin !== undefined) obs.delayMin = latest.delayMin;
    if (latest.disruption !== undefined) obs.disruption = latest.disruption;
    if (latest.actualAtTransfer) obs.actual = observedAt;
    return obs;
  }
}

export const simProvider = new SimProvider();
