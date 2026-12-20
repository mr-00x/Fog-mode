import {
  advance,
  assess,
  assessV2,
  DEFAULT_PARAMS,
  rankAlternatives,
  timetableCandidates,
  virtualNow,
  type Alternative,
  type Assessment,
  type AssessmentV2,
  type DataSource,
  type LegDebugSummary,
  type LegSourceInfo,
  type LiveAlternative,
  type Observation,
  type State,
  type TripEngine,
  type TripEvent,
  type TripMode,
  type TripRecord,
} from '@fog/core';
import { getNotifier, type AlertNotifier } from './alerts';
import { getStore, type TripStore } from './db';
import {
  buildUnavailableObservation,
  getProvider,
  liveProvider as defaultLiveProvider,
  MANUAL_REFRESH_COOLDOWN_MS,
  simProvider as defaultSimProvider,
  toLeg,
  type LiveProvider,
  type TrainProvider,
} from './provider';

const FINAL_STATES: ReadonlySet<State> = new Set<State>(['DONE', 'MISSED', 'BROKEN']);

export function extractAssessmentModelMeta(asmt: Assessment): {
  model: TripEngine;
  paramsVersion?: string;
  paramSourceA?: string;
  paramSourceB?: string;
} {
  const maybeV2 = asmt as Partial<AssessmentV2>;
  if (maybeV2.model === 'v2') {
    return {
      model: 'v2',
      ...(maybeV2.paramsVersion ? { paramsVersion: maybeV2.paramsVersion } : {}),
      ...(maybeV2.paramSourceA ? { paramSourceA: maybeV2.paramSourceA } : {}),
      ...(maybeV2.paramSourceB ? { paramSourceB: maybeV2.paramSourceB } : {}),
    };
  }
  return { model: 'v1' };
}

export interface EvaluateResult {
  trip: TripRecord;
  assessment: Assessment;
  alternatives: Alternative[];
  events: TripEvent[];
  simNow: number;
  changed: boolean;
  notified: boolean;
  conflict: boolean;
  mode: TripMode;
  dataSource: DataSource;
  engine: TripEngine;
  model: TripEngine;
  paramsVersion?: string;
  paramSourceA?: string;
  paramSourceB?: string;
  nextRefreshAt?: string;
  refreshThrottled?: boolean;
  liveAlternatives?: LiveAlternative[];
  liveAlternativesNote?: string;
  sources: {
    A?: LegSourceInfo;
    B?: LegSourceInfo;
  };
  debug?: {
    A?: LegDebugSummary;
    B?: LegDebugSummary;
  };
}

export interface EvaluateOptions {
  manualRefresh?: boolean;
  liveProvider?: TrainProvider;
  simProvider?: TrainProvider;
}

export function computeNextRefreshAt(lastLiveRefreshAt?: number): string | undefined {
  if (!lastLiveRefreshAt || !Number.isFinite(lastLiveRefreshAt)) return undefined;
  return new Date(lastLiveRefreshAt + MANUAL_REFRESH_COOLDOWN_MS).toISOString();
}

export async function evaluateTrip(
  store: TripStore,
  provider: TrainProvider,
  notifier: AlertNotifier,
  trip: TripRecord,
  realNow: number = Date.now(),
  opts: EvaluateOptions = {},
): Promise<EvaluateResult> {
  const started = Date.now();
  const mode: TripMode = trip.mode ?? (trip.dataSource === 'live' ? 'live' : 'simulated');
  const isLive = mode === 'live';
  const dataSource: DataSource = isLive ? 'live' : 'sim';
  const engine: TripEngine = trip.engine ?? (isLive ? 'v2' : 'v1');
  const simNow = isLive ? realNow : virtualNow(trip, realNow);

  if (trip.status === 'CLOSED' || FINAL_STATES.has(trip.state)) {
    const events = await store.listEvents(trip.tripId);
    const meta = extractAssessmentModelMeta(trip.lastAssessment);
    const nextRefreshAt = isLive ? computeNextRefreshAt(trip.lastLiveRefreshAt) : undefined;
    return {
      trip,
      assessment: trip.lastAssessment,
      alternatives: trip.lastAlternatives,
      events,
      simNow,
      changed: false,
      notified: false,
      conflict: false,
      mode,
      dataSource,
      engine,
      ...meta,
      ...(nextRefreshAt ? { nextRefreshAt } : {}),
      ...(trip.liveAlternatives ? { liveAlternatives: trip.liveAlternatives } : {}),
      ...(trip.liveAlternativesNote ? { liveAlternativesNote: trip.liveAlternativesNote } : {}),
      sources: { A: trip.lastSourceA, B: trip.lastSourceB },
      ...(trip.lastDebugA || trip.lastDebugB ? { debug: { A: trip.lastDebugA, B: trip.lastDebugB } } : {}),
    };
  }

  let obsA: Observation;
  let obsB: Observation;
  let bypassCache = false;
  let refreshThrottled = false;
  let updatedLiveRefreshAt: number | undefined;

  if (isLive) {
    // Live trips ALWAYS use the live provider and NEVER fall back to simulated data.
    const canBypass =
      opts.manualRefresh === true &&
      (!trip.lastLiveRefreshAt || realNow - trip.lastLiveRefreshAt >= MANUAL_REFRESH_COOLDOWN_MS);
    bypassCache = canBypass;
    refreshThrottled = opts.manualRefresh === true && !canBypass;
    if (canBypass) updatedLiveRefreshAt = realNow;

    const liveProv = opts.liveProvider ?? (provider.observeAsync ? provider : defaultLiveProvider);
    if (liveProv.observeAsync) {
      [obsA, obsB] = await Promise.all([
        liveProv.observeAsync(trip, 'A', simNow, { bypassCache }),
        liveProv.observeAsync(trip, 'B', simNow, { bypassCache }),
      ]);
    } else {
      obsA = buildUnavailableObservation(false, trip.legA.train).obs;
      obsB = buildUnavailableObservation(false, trip.legB.train).obs;
    }
  } else {
    // Simulated trips ALWAYS use the simulator provider (never RailCore, even if global provider is live).
    const simProv = opts.simProvider ?? (!provider.observeAsync ? provider : defaultSimProvider);
    obsA = simProv.observe(trip, 'A', simNow);
    obsB = simProv.observe(trip, 'B', simNow);
  }

  const legA = toLeg(trip.legA.scheduled, obsA);
  const legB = toLeg(trip.legB.scheduled, obsB);
  const params = { ...DEFAULT_PARAMS, fog: trip.fog };

  const extraReasons = [
    ...(obsA.debug?.extraReasons ?? []),
    ...(obsB.debug?.extraReasons ?? []),
  ];
  const SANITY_MSG = "These trains don't look like a connection on the same day. Check the train numbers and the date.";

  // Final leg guard: if a live feeder leg has already arrived at the transfer station,
  // do NOT ask the engine for a probability for it.
  let baseAssessment: Assessment;
  if (isLive && obsA.liveRecord?.final) {
    const arrivedAt = obsA.liveRecord.actualTime ?? trip.legA.scheduled;
    const arrivedStr = obsA.liveRecord.transfer.actual_arrival ?? new Date(arrivedAt).toISOString();
    const depAt = obsB.actual ?? trip.legB.scheduled;
    const slackMin = (depAt - arrivedAt) / 60_000 - trip.transferMin;
    baseAssessment = {
      raw: slackMin >= 0 ? 'DONE' : 'MISSED',
      prob: slackMin >= 0 ? 1 : 0,
      slackMin,
      sigmaMin: 0,
      sigmaA: 0,
      sigmaB: 0,
      predictedArrival: arrivedAt,
      predictedDeparture: depAt,
      qualityA: 'fresh',
      qualityB: obsB.actual !== undefined ? 'fresh' : obsB.observedAt !== undefined ? 'stale' : 'none',
      staleMinA: 0,
      staleMinB: obsB.observedAt !== undefined ? Math.max(0, (simNow - obsB.observedAt) / 60_000) : 0,
      reasons: [`FINAL: arrived at ${arrivedStr}`],
    };
  } else if (engine === 'v2') {
    baseAssessment = assessV2(legA, legB, trip.transferMin, simNow);
  } else {
    baseAssessment = assess(legA, legB, trip.transferMin, simNow, params);
  }

  const implausibleSlack = isLive && (baseAssessment.slackMin > 720 || baseAssessment.slackMin < -120);
  if (implausibleSlack) {
    extraReasons.unshift(SANITY_MSG);
  }

  const assessment: Assessment =
    extraReasons.length > 0
      ? { ...baseAssessment, reasons: [...baseAssessment.reasons, ...extraReasons] }
      : baseAssessment;

  const modelMeta = extractAssessmentModelMeta(assessment);
  const prevMemory = trip.version === 0 ? undefined : { state: trip.state, improveStreak: trip.improveStreak };
  const transition = advance(prevMemory, assessment, params);
  // Simulated trips use engine v1 rankAlternatives; live trips use the shared station board (no catch probability).
  const alternatives = isLive
    ? []
    : rankAlternatives(
        timetableCandidates(trip.legB.station, trip.legB.train, trip.legA.scheduled, simNow),
        assessment,
        trip.transferMin,
        simNow,
        params,
      );

  let liveAlternatives: LiveAlternative[] | undefined;
  let liveAlternativesNote: string | undefined;
  if (isLive) {
    const liveProv = (opts.liveProvider ?? (provider.observeAsync ? provider : defaultLiveProvider)) as Partial<LiveProvider>;
    if (liveProv.board) {
      const boardRes = await liveProv.board.getAlternativesForTrip({
        stationCode: trip.legB.station,
        excludeTrain: trip.legB.train,
        predictedArrivalMs: assessment.predictedArrival,
        transferMin: trip.transferMin,
        now: simNow,
      });
      liveAlternatives = boardRes.alternatives;
      liveAlternativesNote = boardRes.note;
    } else {
      liveAlternatives = [];
      liveAlternativesNote = 'Station board unavailable';
    }
  }
  const close = FINAL_STATES.has(transition.state);

  const sourceA: LegSourceInfo =
    obsA.source ?? { dataSource: 'sim', observedAt: obsA.observedAt, estimated: false };
  const sourceB: LegSourceInfo =
    obsB.source ?? { dataSource: 'sim', observedAt: obsB.observedAt, estimated: false };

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
    ...(obsA.liveRecord ? { lastLiveRecordA: obsA.liveRecord } : {}),
    ...(obsB.liveRecord ? { lastLiveRecordB: obsB.liveRecord } : {}),
    lastSourceA: sourceA,
    lastSourceB: sourceB,
    ...(obsA.debug ? { lastDebugA: obsA.debug } : {}),
    ...(obsB.debug ? { lastDebugB: obsB.debug } : {}),
    ...(updatedLiveRefreshAt !== undefined ? { lastLiveRefreshAt: updatedLiveRefreshAt } : {}),
    ...(liveAlternatives !== undefined ? { liveAlternatives } : {}),
    ...(liveAlternativesNote !== undefined ? { liveAlternativesNote } : {}),
  });

  if (commitResult === 'CONFLICT') {
    const latest = (await store.getTrip(trip.tripId)) ?? trip;
    const events = await store.listEvents(trip.tripId);
    const latestMeta = extractAssessmentModelMeta(latest.lastAssessment);
    const latestMode: TripMode = latest.mode ?? (latest.dataSource === 'live' ? 'live' : 'simulated');
    const latestNextRefreshAt = latestMode === 'live' ? computeNextRefreshAt(latest.lastLiveRefreshAt) : undefined;
    return {
      trip: latest,
      assessment: latest.lastAssessment,
      alternatives: latest.lastAlternatives,
      events,
      simNow,
      changed: false,
      notified: false,
      conflict: true,
      mode: latestMode,
      dataSource: latestMode === 'live' ? 'live' : 'sim',
      engine: latest.engine ?? (latestMode === 'live' ? 'v2' : 'v1'),
      ...latestMeta,
      ...(latestNextRefreshAt ? { nextRefreshAt: latestNextRefreshAt } : {}),
      sources: { A: latest.lastSourceA, B: latest.lastSourceB },
      ...(latest.lastDebugA || latest.lastDebugB ? { debug: { A: latest.lastDebugA, B: latest.lastDebugB } } : {}),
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
      dataSource,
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
    ...(obsA.liveRecord ? { lastLiveRecordA: obsA.liveRecord } : {}),
    ...(obsB.liveRecord ? { lastLiveRecordB: obsB.liveRecord } : {}),
    lastSourceA: sourceA,
    lastSourceB: sourceB,
    ...(obsA.debug ? { lastDebugA: obsA.debug } : {}),
    ...(obsB.debug ? { lastDebugB: obsB.debug } : {}),
    ...(updatedLiveRefreshAt !== undefined ? { lastLiveRefreshAt: updatedLiveRefreshAt } : {}),
    ...(liveAlternatives !== undefined ? { liveAlternatives } : {}),
    ...(liveAlternativesNote !== undefined ? { liveAlternativesNote } : {}),
  };
  const events = await store.listEvents(trip.tripId);

  const nextRefreshAt = isLive ? computeNextRefreshAt(updatedTrip.lastLiveRefreshAt) : undefined;

  return {
    trip: updatedTrip,
    assessment,
    alternatives,
    events,
    simNow,
    changed: transition.changed,
    notified: transition.notify || notified,
    conflict: false,
    mode,
    dataSource,
    engine,
    ...modelMeta,
    ...(nextRefreshAt ? { nextRefreshAt } : {}),
    ...(isLive ? { refreshThrottled } : {}),
    ...(liveAlternatives !== undefined ? { liveAlternatives } : {}),
    ...(liveAlternativesNote !== undefined ? { liveAlternativesNote } : {}),
    sources: { A: sourceA, B: sourceB },
    ...(obsA.debug || obsB.debug ? { debug: { A: obsA.debug, B: obsB.debug } } : {}),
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
