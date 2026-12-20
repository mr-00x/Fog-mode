import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, BellRing, ChevronDown, RefreshCw, StopCircle, WifiOff } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import type { TripDetailResponse } from '@fog/core';
import { AlternativesCard } from '../components/AlternativesCard';
import { LiveAlternativesCard } from '../components/LiveAlternativesCard';
import { EventLog } from '../components/EventLog';
import { FogTimeline } from '../components/FogTimeline';
import { FreshnessChips } from '../components/FreshnessChips';
import { HowItWorksPanel } from '../components/HowItWorksPanel';
import { ReasonsList } from '../components/ReasonsList';
import { StatusHero } from '../components/StatusHero';
import { Button, Card, Slider, Skeleton } from '../components/ui';
import {
  ApiError,
  closeTrip,
  evaluateTripNow,
  getLastSeenEventId,
  getTrip,
  setLastSeenEventId,
} from '../lib/api';
import { STATUS_META } from '../lib/format';

export function TripPage() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const [bannerAlert, setBannerAlert] = React.useState<string | null>(null);
  const [howOpen, setHowOpen] = React.useState(false);
  const [estOpen, setEstOpen] = React.useState(false);
  const [justUpdated, setJustUpdated] = React.useState(false);
  const [clockMs, setClockMs] = React.useState(() => Date.now());
  const [offline, setOffline] = React.useState<boolean>(() => (typeof navigator !== 'undefined' ? !navigator.onLine : false));

  React.useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const tripQuery = useQuery<TripDetailResponse, ApiError>({
    queryKey: ['trip', id],
    queryFn: () => getTrip(id!),
    enabled: Boolean(id),
    retry: (failureCount, err) => (err.status === 404 ? false : failureCount < 2),
    refetchIntervalInBackground: false,
    refetchInterval: (query) => {
      if (query.state.data?.trip.status === 'CLOSED') return false;
      if (query.state.error) return Math.min(30_000, 5000 * 2 ** Math.min(query.state.errorUpdateCount, 3));
      return 5000;
    },
  });

  // Detect new notified events and trigger toast + sticky banner
  React.useEffect(() => {
    const data = tripQuery.data;
    if (!data || !id) return;
    const latestNotified = [...data.events].reverse().find((e) => e.notified);
    if (!latestNotified) return;
    const lastSeen = getLastSeenEventId(id);
    if (lastSeen !== latestNotified.id) {
      setLastSeenEventId(id, latestNotified.id);
      const label = STATUS_META[latestNotified.to].label;
      const msg = `Connection is now ${label} (${Math.round(latestNotified.prob * 100)}%). ${latestNotified.reasons[0] ?? ''}`;
      setBannerAlert(msg);
      toast.warning(`Fog Mode Alert: ${label}`, { description: latestNotified.reasons[0] });
    }
  }, [tripQuery.data, id]);

  const evalMutation = useMutation({
    mutationFn: () => evaluateTripNow(id!),
    onSuccess: (fresh) => {
      queryClient.setQueryData(['trip', id], fresh);
      setClockMs(Date.now());
      setJustUpdated(true);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to refresh');
    },
  });

  const nextRefreshAtIso = tripQuery.data?.nextRefreshAt;
  const nextRefreshMs = nextRefreshAtIso ? Date.parse(nextRefreshAtIso) : 0;
  const isLiveTrip = (tripQuery.data?.mode ?? (tripQuery.data?.dataSource === 'live' ? 'live' : 'simulated')) === 'live';

  React.useEffect(() => {
    if (!isLiveTrip || !nextRefreshMs) return;
    if (Date.now() >= nextRefreshMs) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClockMs(now);
      if (now >= nextRefreshMs) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isLiveTrip, nextRefreshMs]);

  const cooldownSec =
    isLiveTrip && nextRefreshMs > clockMs ? Math.ceil((nextRefreshMs - clockMs) / 1000) : 0;
  const formatCountdown = (sec: number): string => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const stopMutation = useMutation({
    mutationFn: () => closeTrip(id!),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['trip', id] });
      const previous = queryClient.getQueryData<TripDetailResponse>(['trip', id]);
      if (previous) {
        queryClient.setQueryData<TripDetailResponse>(['trip', id], {
          ...previous,
          trip: { ...previous.trip, status: 'CLOSED' },
        });
      }
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(['trip', id], ctx.previous);
      toast.error('Could not stop watching trip');
    },
    onSuccess: () => {
      toast.success('Stopped watching this trip');
    },
  });

  if (tripQuery.isLoading) {
    return (
      <div role="status" aria-label="Loading trip" className="space-y-4">
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-48 w-full" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (tripQuery.isError && !tripQuery.data) {
    const isNotFound = tripQuery.error.status === 404;
    return (
      <Card className="p-6 text-center space-y-4">
        <AlertTriangle className="h-8 w-8 text-risk mx-auto" aria-hidden="true" />
        <h1 className="text-2xl font-semibold text-text">
          {isNotFound ? 'Trip not found' : 'Unable to load trip'}
        </h1>
        <p className="text-sm text-muted max-w-md mx-auto">
          {isNotFound
            ? 'This trip link may have expired (trips are kept for 7 days) or does not exist.'
            : tripQuery.error.message}
        </p>
        <div className="flex justify-center gap-3">
          {!isNotFound && (
            <Button onClick={() => tripQuery.refetch()}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Retry
            </Button>
          )}
          <Link
            to="/"
            className="inline-flex items-center gap-2 rounded-control border border-[hsl(var(--border))] px-4 py-2.5 min-h-[44px] text-sm text-text hover:bg-[hsl(var(--border)/0.4)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Create a trip
          </Link>
        </div>
      </Card>
    );
  }

  const data = tripQuery.data!;
  const {
    trip,
    assessment,
    alternatives,
    liveAlternatives,
    liveAlternativesNote,
    events,
    simNow,
    sources,
    model,
    paramsVersion,
    paramSourceA,
    paramSourceB,
  } = data;
  const isLive = (data.dataSource ?? trip.dataSource) === 'live';
  const isClosed = trip.status === 'CLOSED';
  const outsideFittedCorridor = isLive && trip.legB.station.trim().toUpperCase() !== 'CNB';
  const unavailableA = isLive && Boolean(sources?.A?.unavailable);
  const unavailableB = isLive && Boolean(sources?.B?.unavailable);
  const quotaReached = isLive && Boolean(sources?.A?.quotaReached || sources?.B?.quotaReached);

  return (
    <div className="space-y-4">
      {tripQuery.isError && (
        <Card role="status" className="p-3.5 text-sm text-watch">
          Could not update this trip. Showing the last received status. Try Refresh now.
        </Card>
      )}
      {offline && (
        <Card className="p-3.5 border-watch/45 bg-watch/15 flex items-center gap-2.5 text-sm text-text">
          <WifiOff className="h-4 w-4 text-watch shrink-0" aria-hidden="true" />
          <span>You are offline. Showing the last fetched status; polling will resume automatically.</span>
        </Card>
      )}

      {bannerAlert && (
        <Card role="status" className="p-3.5 border-risk/50 bg-risk/15 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm text-text">
            <BellRing className="h-4 w-4 text-risk shrink-0" aria-hidden="true" />
            <span>{bannerAlert}</span>
          </div>
          <Button variant="ghost" onClick={() => setBannerAlert(null)} className="px-2.5 py-1 text-xs">
            Dismiss
          </Button>
        </Card>
      )}

      {/* Top action bar */}
      <Card className="px-4 py-2 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-text min-h-[44px]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            New trip
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={() => evalMutation.mutate()}
              disabled={evalMutation.isPending || isClosed || (isLive && cooldownSec > 0)}
            >
              <RefreshCw className={`h-4 w-4 ${evalMutation.isPending ? 'animate-spin' : ''}`} aria-hidden="true" />
              {evalMutation.isPending ? 'Evaluating…' : 'Refresh now'}
            </Button>
            {!isClosed && (
              <Button
                variant="danger"
                onClick={() => stopMutation.mutate()}
                disabled={stopMutation.isPending}
              >
                <StopCircle className="h-4 w-4" aria-hidden="true" />
                Stop watching
              </Button>
            )}
          </div>
        </div>
        {isLive && (cooldownSec > 0 || justUpdated) ? (
          <p className="text-right text-xs text-muted tabular-nums">
            {cooldownSec > 0
              ? `Updated just now. Live data refreshes at most every 2 minutes. Next refresh in ${formatCountdown(cooldownSec)}`
              : 'Updated just now'}
          </p>
        ) : null}
      </Card>

      <StatusHero
        state={trip.state}
        assessment={assessment}
        simNow={simNow}
        simSpeed={trip.simSpeed}
        closed={isClosed}
        trainA={trip.legA.train}
        trainB={trip.legB.train}
        station={trip.legB.station}
        isLive={isLive}
      />

      {outsideFittedCorridor && (
        <Card className="px-3.5 py-2.5 border-watch/45 bg-watch/10 text-xs font-medium text-text flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-watch shrink-0" aria-hidden="true" />
          <span>Outside the fitted corridor: less reliable</span>
        </Card>
      )}

      {(unavailableA || unavailableB) && (
        <Card className="p-3.5 border-risk/45 bg-risk/10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm text-text">
            <AlertTriangle className="h-4 w-4 text-risk shrink-0" aria-hidden="true" />
            <span>
              {quotaReached
                ? 'live quota reached today'
                : `Live feed unavailable for ${
                    unavailableA && unavailableB
                      ? `Train ${trip.legA.train} and Train ${trip.legB.train}`
                      : unavailableA
                        ? `Train ${trip.legA.train}`
                        : `Train ${trip.legB.train}`
                  }`}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => evalMutation.mutate()} disabled={evalMutation.isPending}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </Button>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-control border border-[hsl(var(--border))] px-3 py-2 min-h-[44px] text-xs font-medium text-text hover:bg-[hsl(var(--border)/0.4)]"
            >
              Switch to simulator demo
            </Link>
          </div>
        </Card>
      )}

      <Card className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-muted">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-text">
            {isLive
              ? `Live · ${(model ?? data.engine ?? 'v2') === 'v2' ? 'v2 (fitted)' : 'v1 (handpicked)'}`
              : `Simulated · ${(model ?? data.engine ?? 'v1') === 'v2' ? 'v2 (fitted)' : 'v1 (handpicked)'}`}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Alerts: in-app ✓ {trip.email ? `· email (${trip.email}) pending confirmation` : ''}
          </span>
        </div>
        <span>{isLive ? 'Source: Live trains (beta)' : `Scenario: ${trip.scenarioId}`}</span>
      </Card>

      <FogTimeline
        assessment={assessment}
        state={trip.state}
        transferMin={trip.transferMin}
        simNow={simNow}
        trainALabel={`Train ${trip.legA.train}`}
        trainBLabel={`Train ${trip.legB.train}`}
      />

      <FreshnessChips
        assessment={assessment}
        trainA={`Train ${trip.legA.train}`}
        trainB={`Train ${trip.legB.train}`}
        sources={sources}
      />

      <ReasonsList reasons={assessment.reasons} />

      {isLive && (
        <Card className="p-4 space-y-2 opacity-80">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-muted">Fog density multiplier</span>
            <span className="font-semibold text-muted">Disabled</span>
          </div>
          <Slider min={0.5} max={2} step={0.1} value={[trip.fog]} disabled aria-label="Fog density multiplier disabled" />
          <p className="text-xs text-muted">Fog density is not used by the fitted model</p>
        </Card>
      )}

      {isLive ? (
        <LiveAlternativesCard
          alternatives={liveAlternatives ?? trip.liveAlternatives ?? []}
          note={liveAlternativesNote ?? trip.liveAlternativesNote}
        />
      ) : (
        <AlternativesCard alternatives={alternatives} />
      )}

      <EventLog events={events} />

      {isLive && (
        <Card className="overflow-hidden">
          <button
            type="button"
            onClick={() => setEstOpen((v) => !v)}
            aria-expanded={estOpen}
            className="w-full px-4 sm:px-5 py-3.5 min-h-[44px] flex items-center justify-between gap-3 text-left hover:bg-[hsl(var(--border)/0.25)] transition"
          >
            <div>
              <div className="text-sm font-semibold text-text">How we estimated this</div>
              <div className="text-xs text-muted">Model version, parameter sources, and engine reasons</div>
            </div>
            <ChevronDown
              className={`h-4 w-4 text-muted transition-transform ${estOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>
          {estOpen ? (
            <div className="border-t border-[hsl(var(--border))] p-4 sm:p-5 space-y-2 text-xs text-muted">
              <div><span className="font-medium text-text">Model:</span> {model ?? data.engine ?? 'v2'}</div>
              <div><span className="font-medium text-text">Parameters version:</span> {paramsVersion ?? 'n/a'}</div>
              <div><span className="font-medium text-text">Train 1 source:</span> {paramSourceA ?? 'n/a'}</div>
              <div><span className="font-medium text-text">Train 2 source:</span> {paramSourceB ?? 'n/a'}</div>
              <div className="pt-1">
                <span className="font-medium text-text">Reasons:</span>
                <ul className="list-disc pl-5 mt-1 space-y-0.5">
                  {assessment.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
        </Card>
      )}

      <Card className="overflow-hidden">
        <button
          type="button"
          onClick={() => setHowOpen((v) => !v)}
          aria-expanded={howOpen}
          className="w-full px-4 sm:px-5 py-3.5 min-h-[44px] flex items-center justify-between gap-3 text-left hover:bg-[hsl(var(--border)/0.25)] transition"
        >
          <div>
            <div className="text-sm font-semibold text-text">How it works &amp; AWS architecture</div>
            <div className="text-xs text-muted">See which AWS services run live vs. locally emulated</div>
          </div>
          <ChevronDown
            className={`h-4 w-4 text-muted transition-transform ${howOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
        {howOpen ? (
          <div className="border-t border-[hsl(var(--border))] p-4 sm:p-5">
            <HowItWorksPanel />
          </div>
        ) : null}
      </Card>

      {isLive && (
        <p className="text-center text-xs text-muted pt-2">
          Train data from RailCore (unofficial). May be delayed or wrong. Not for safety-critical decisions.
        </p>
      )}
    </div>
  );
}
