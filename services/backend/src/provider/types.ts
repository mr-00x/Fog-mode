import type { Leg, Observation, TripRecord } from '@fog/core';

export interface ObserveOptions {
  bypassCache?: boolean;
}

export interface TrainProvider {
  observe(trip: Pick<TripRecord, 'scenarioId' | 'simStart' | 'legA' | 'legB'>, leg: 'A' | 'B', now: number): Observation;
  observeAsync?(
    trip: Pick<TripRecord, 'scenarioId' | 'simStart' | 'legA' | 'legB' | 'dataSource' | 'runStartDateA' | 'runStartDateB'>,
    leg: 'A' | 'B',
    now: number,
    opts?: ObserveOptions,
  ): Promise<Observation>;
}

export function toLeg(scheduled: number, obs: Observation): Leg & { chain?: string } {
  const leg: Leg & { chain?: string } = { scheduled };
  if (obs.delayMin !== undefined) leg.delayMin = obs.delayMin;
  if (obs.observedAt !== undefined) leg.observedAt = obs.observedAt;
  if (obs.actual !== undefined) leg.actual = obs.actual;
  if (obs.disruption !== undefined) leg.disruption = obs.disruption;
  if (obs.chain !== undefined) leg.chain = obs.chain;
  return leg;
}
