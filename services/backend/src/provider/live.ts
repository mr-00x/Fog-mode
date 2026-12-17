import type { Observation, TripRecord } from '@fog/core';
import type { TrainProvider } from './types';

export class LiveProvider implements TrainProvider {
  observe(
    _trip: Pick<TripRecord, 'scenarioId' | 'simStart' | 'legA' | 'legB'>,
    _leg: 'A' | 'B',
    _now: number,
  ): Observation {
    throw new Error('NotConfigured: Live train provider is not configured');
  }
}

export const liveProvider = new LiveProvider();
