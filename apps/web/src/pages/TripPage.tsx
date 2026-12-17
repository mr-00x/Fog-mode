import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, BellRing, ChevronDown, RefreshCw, StopCircle, WifiOff } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import type { TripDetailResponse } from '@fog/core';
import { AlternativesCard } from '../components/AlternativesCard';
import { EventLog } from '../components/EventLog';
import { FogTimeline } from '../components/FogTimeline';
import { FreshnessChips } from '../components/FreshnessChips';
import { HowItWorksPanel } from '../components/HowItWorksPanel';
import { ReasonsList } from '../components/ReasonsList';
import { StatusHero } from '../components/StatusHero';
import { Button, Card, Skeleton } from '../components/ui';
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
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to refresh');
    },
  });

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
      <div className="space-y-4">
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

  if (tripQuery.isError) {
    const isNotFound = tripQuery.error.status === 404;
    return (
      <Card className="p-6 text-center space-y-4">
        <AlertTriangle className="h-8 w-8 text-risk mx-auto" aria-hidden="true" />
        <h1 className="font-display text-2xl font-semibold text-text">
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
  const { trip, assessment, alternatives, events, simNow } = data;
  const isClosed = trip.status === 'CLOSED';

  return (
    <div className="space-y-4">
      {offline && (
        <Card className="p-3.5 border-watch/45 bg-watch/15 flex items-center gap-2.5 text-sm text-text">
          <WifiOff className="h-4 w-4 text-watch shrink-0" aria-hidden="true" />
          <span>You are offline. Showing the last fetched status; polling will resume automatically.</span>
        </Card>
      )}

      {bannerAlert && (
        <Card className="p-3.5 border-risk/50 bg-risk/15 flex items-center justify-between gap-3">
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
            disabled={evalMutation.isPending || isClosed}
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

      <StatusHero
        state={trip.state}
        assessment={assessment}
        simNow={simNow}
        simSpeed={trip.simSpeed}
        closed={isClosed}
        trainA={trip.legA.train}
        trainB={trip.legB.train}
        station={trip.legB.station}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted">
        <span>
          Alerts: in-app ✓ {trip.email ? `· email (${trip.email}) pending confirmation` : ''}
        </span>
        <span>Scenario: {trip.scenarioId}</span>
      </div>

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
      />

      <ReasonsList reasons={assessment.reasons} />

      <AlternativesCard alternatives={alternatives} />

      <EventLog events={events} />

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
    </div>
  );
}
