import type { Observation, TripRecord } from '@fog/core';
import {
  buildUnavailableObservation,
  epochToIstDate,
  RailCoreClient,
  recordToLegObservation,
  type FetchLiveOutcome,
} from './railcore';
import { RailCoreBoardService } from './railcoreBoard';
import type { ObserveOptions, TrainProvider } from './types';

export class LiveProvider implements TrainProvider {
  public readonly board: RailCoreBoardService;

  constructor(public readonly client: RailCoreClient = new RailCoreClient()) {
    this.board = new RailCoreBoardService(this.client);
  }

  observe(
    _trip: Pick<TripRecord, 'scenarioId' | 'simStart' | 'legA' | 'legB'>,
    _leg: 'A' | 'B',
    _now: number,
  ): Observation {
    throw new Error('LiveProvider requires async observeAsync()');
  }

  async fetchLegOutcome(
    trip: Pick<TripRecord, 'legA' | 'legB' | 'runStartDateA' | 'runStartDateB'>,
    leg: 'A' | 'B',
    opts?: ObserveOptions & { transferDateOverrideYmd?: string; ignoreStoredRunDate?: boolean },
  ): Promise<FetchLiveOutcome> {
    const legData = leg === 'A' ? trip.legA : trip.legB;
    const role = leg === 'A' ? 'arrival' : 'departure';
    const tripTransferDateYmd = opts?.transferDateOverrideYmd ?? epochToIstDate(legData.scheduled);
    const runStartDate = opts?.ignoreStoredRunDate ? undefined : leg === 'A' ? trip.runStartDateA : trip.runStartDateB;

    return this.client.fetchTrainLive({
      train: legData.train,
      transferStation: legData.station,
      role,
      tripTransferDateYmd,
      transferEventEpoch: legData.scheduled,
      runStartDate,
      bypassCache: opts?.bypassCache === true,
    });
  }

  /**
   * Never falls back to simulated data.
   * If RailCore returns unavailable or quota reached, returns an observation
   * with no delay/observedAt and an explicit unavailable/quotaReached source flag.
   */
  async observeAsync(
    trip: Pick<TripRecord, 'scenarioId' | 'simStart' | 'legA' | 'legB' | 'dataSource' | 'runStartDateA' | 'runStartDateB'>,
    leg: 'A' | 'B',
    now: number,
    opts?: ObserveOptions,
  ): Promise<Observation> {
    const legData = leg === 'A' ? trip.legA : trip.legB;
    const role = leg === 'A' ? 'arrival' : 'departure';

    const outcome = await this.fetchLegOutcome(trip, leg, opts);
    if (outcome.status === 'ok') {
      return recordToLegObservation(outcome.record, role, legData.scheduled, now).obs;
    }
    if (outcome.status === 'quota_reached') {
      return buildUnavailableObservation(true, legData.train).obs;
    }
    return buildUnavailableObservation(false, legData.train).obs;
  }
}

export const liveProvider = new LiveProvider();
