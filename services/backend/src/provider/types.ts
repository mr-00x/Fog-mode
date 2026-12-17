import type { Leg, Observation, TripRecord } from '@fog/core';

export interface TrainProvider {
  observe(trip: Pick<TripRecord, 'scenarioId' | 'simStart' | 'legA' | 'legB'>, leg: 'A' | 'B', now: number): Observation;
}

export function toLeg(scheduled: number, obs: Observation): Leg {
  const leg: Leg = { scheduled };
  if (obs.delayMin !== undefined) leg.delayMin = obs.delayMin;
  if (obs.observedAt !== undefined) leg.observedAt = obs.observedAt;
  if (obs.actual !== undefined) leg.actual = obs.actual;
  if (obs.disruption !== undefined) leg.disruption = obs.disruption;
  return leg;
}
