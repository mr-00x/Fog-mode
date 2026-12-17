import {
  advance,
  assess,
  DEFAULT_PARAMS,
  rankAlternatives,
  timetableCandidates,
  virtualNow,
  type Alternative,
  type Assessment,
  type State,
  type TripEvent,
  type TripRecord,
} from '@fog/core';
import { getNotifier, type AlertNotifier } from './alerts';
import { getStore, type TripStore } from './db';
import { getProvider, toLeg, type TrainProvider } from './provider';

const FINAL_STATES: ReadonlySet<State> = new Set<State>(['DONE', 'MISSED', 'BROKEN']);

export interface EvaluateResult {
  trip: TripRecord;
  assessment: Assessment;
  alternatives: Alternative[];
  events: TripEvent[];
  simNow: number;
  changed: boolean;
  notified: boolean;
  conflict: boolean;
}

export async function evaluateTrip(
  store: TripStore,
  provider: TrainProvider,
  notifier: AlertNotifier,
  trip: TripRecord,
  realNow: number = Date.now(),
): Promise<EvaluateResult> {
  const started = Date.now();
  const simNow = virtualNow(trip, realNow);

  if (trip.status === 'CLOSED' || FINAL_STATES.has(trip.state)) {
    const events = await store.listEvents(trip.tripId);
    return {
      trip,
      assessment: trip.lastAssessment,
      alternatives: trip.lastAlternatives,
      events,
      simNow,
      changed: false,
      notified: false,
      conflict: false,
    };
  }

  const obsA = provider.observe(trip, 'A', simNow);
  const obsB = provider.observe(trip, 'B', simNow);
  const legA = toLeg(trip.legA.scheduled, obsA);
  const legB = toLeg(trip.legB.scheduled, obsB);
  const params = { ...DEFAULT_PARAMS, fog: trip.fog };

  const assessment = assess(legA, legB, trip.transferMin, simNow, params);
  const prevMemory = trip.version === 0 ? undefined : { state: trip.state, improveStreak: trip.improveStreak };
  const transition = advance(prevMemory, assessment, params);
  const candidates = timetableCandidates(trip.legB.station, trip.legB.train, trip.legA.scheduled, simNow);
  const alternatives = rankAlternatives(candidates, assessment, trip.transferMin, simNow, params);
  const close = FINAL_STATES.has(transition.state);

  const event: TripEvent | undefined = transition.changed
    ? {
        id: `evt_${Math.round(simNow)}_${trip.version + 1}`,
        at: simNow,
        from: trip.version === 0 ? null : trip.state,
        to: transition.state,
        prob: assessment.prob,
        reasons: assessment.reasons,
        notified: transition.notify,
      }
    : undefined;

  const commitResult = await store.commitEvaluation({
    tripId: trip.tripId,
    expectedVersion: trip.version,
    nextState: transition.state,
    improveStreak: transition.improveStreak,
    lastAssessment: assessment,
    lastAlternatives: alternatives,
    close,
    event,
    eventSeq: trip.version + 1,
    ttl: trip.ttl,
  });

  if (commitResult === 'CONFLICT') {
    const latest = (await store.getTrip(trip.tripId)) ?? trip;
    const events = await store.listEvents(trip.tripId);
    return {
      trip: latest,
      assessment: latest.lastAssessment,
      alternatives: latest.lastAlternatives,
      events,
      simNow,
      changed: false,
      notified: false,
      conflict: true,
    };
  }

  let notified = false;
  if (transition.notify && trip.email) {
    try {
      await notifier.publishAlert(
        trip,
        trip.version === 0 ? null : trip.state,
        transition.state,
        assessment,
        alternatives,
      );
      notified = true;
    } catch (err) {
      console.warn(JSON.stringify({ tripId: trip.tripId, warn: 'sns_publish_failed', message: String(err) }));
    }
  }

  console.log(
    JSON.stringify({
      tripId: trip.tripId,
      state: transition.state,
      prob: Number(assessment.prob.toFixed(4)),
      staleA: Math.round(assessment.staleMinA),
      staleB: Math.round(assessment.staleMinB),
      ms: Date.now() - started,
    }),
  );

  const updatedTrip: TripRecord = {
    ...trip,
    status: close ? 'CLOSED' : trip.status,
    state: transition.state,
    improveStreak: transition.improveStreak,
    lastAssessment: assessment,
    lastAlternatives: alternatives,
    version: trip.version + 1,
  };
  const events = await store.listEvents(trip.tripId);

  return {
    trip: updatedTrip,
    assessment,
    alternatives,
    events,
    simNow,
    changed: transition.changed,
    notified: transition.notify || notified,
    conflict: false,
  };
}

export interface CheckerTickSummary {
  processed: number;
  failed: number;
  transitions: number;
  notifications: number;
}

export async function runCheckerTick(
  store: TripStore = getStore(),
  provider: TrainProvider = getProvider(),
  notifier: AlertNotifier = getNotifier(),
  realNow: number = Date.now(),
): Promise<CheckerTickSummary> {
  const trips = await store.listActiveTrips(200);
  let processed = 0;
  let failed = 0;
  let transitions = 0;
  let notifications = 0;

  for (let i = 0; i < trips.length; i += 20) {
    const chunk = trips.slice(i, i + 20);
    const results = await Promise.allSettled(
      chunk.map(async (trip) => {
        try {
          return await evaluateTrip(store, provider, notifier, trip, realNow);
        } catch (err) {
          console.error(JSON.stringify({ tripId: trip.tripId, error: 'checker_trip_failed', message: String(err) }));
          throw err;
        }
      }),
    );
    for (const r of results) {
      if (r.status === 'fulfilled') {
        processed++;
        if (r.value.changed) transitions++;
        if (r.value.notified) notifications++;
      } else {
        failed++;
      }
    }
  }

  return { processed, failed, transitions, notifications };
}

export const handler = async (_event?: unknown): Promise<CheckerTickSummary> => {
  return runCheckerTick();
};
