import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, CloudFog, Mail, Play, SlidersHorizontal } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import type { CreateTripRequest } from '@fog/core';
import { Badge, Button, Card, Skeleton, Slider } from '../components/ui';
import {
  createTrip,
  fetchMeta,
  getRecentTrips,
  saveRecentTrip,
  type RecentTripEntry,
} from '../lib/api';
import { todayIstDateInput, toIstIsoString } from '../lib/format';
import { useMode } from '../lib/mode';

const TRANSFER_PRESETS = [
  { label: 'Same platform · 5m', value: 5 },
  { label: 'Cross-platform · 10m', value: 10 },
  { label: 'Big station · 20m', value: 20 },
];

export function HomePage() {
  const navigate = useNavigate();
  const { data: meta, isLoading, isError, refetch } = useQuery({
    queryKey: ['meta'],
    queryFn: fetchMeta,
    staleTime: 60_000,
  });

  const [station, setStation] = React.useState('CNB');
  const [dateStr, setDateStr] = React.useState(todayIstDateInput);
  const [originDateA, setOriginDateA] = React.useState(todayIstDateInput);
  const [originDateB, setOriginDateB] = React.useState(todayIstDateInput);
  const [trainA, setTrainA] = React.useState('12420');
  const [arrTime, setArrTime] = React.useState('18:00');
  const [trainB, setTrainB] = React.useState('22434');
  const [depTime, setDepTime] = React.useState('18:35');
  const [transferMin, setTransferMin] = React.useState(10);
  const [fog, setFog] = React.useState(1.4);
  const [scenarioId, setScenarioId] = React.useState('dense-fog');
  const [simSpeed, setSimSpeed] = React.useState(60);
  const { dataSource, setDataSource } = useMode();
  const [email, setEmail] = React.useState('');
  const [recentTrips, setRecentTrips] = React.useState<RecentTripEntry[]>(getRecentTrips);

  const mutation = useMutation({
    mutationFn: (payload: CreateTripRequest) => createTrip(payload),
    onSuccess: (res, vars) => {
      const label = `${vars.legA.train} → ${vars.legB.train} · ${vars.legB.station}`;
      saveRecentTrip({ tripId: res.tripId, label, createdAt: Date.now() });
      setRecentTrips(getRecentTrips());
      navigate(`/t/${res.tripId}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Could not start watching trip');
    },
  });

  const handleDemo = () => {
    const today = todayIstDateInput();
    mutation.mutate({
      legA: { train: '12420', station: 'CNB', schedArrival: toIstIsoString(today, '18:00') },
      legB: { train: '22434', station: 'CNB', schedDeparture: toIstIsoString(today, '18:35') },
      transferMin: 10,
      fog: 1.4,
      scenarioId: 'dense-fog',
      simSpeed: 60,
    });
  };

  const handleStationChange = (code: string) => {
    setStation(code);
    const st = meta?.stations.find((s) => s.code === code);
    if (st) setTransferMin(st.defaultTransferMin);
  };

  const handleScenarioChange = (id: string) => {
    setScenarioId(id);
    const sc = meta?.scenarios.find((s) => s.id === id);
    if (sc) setFog(sc.defaultFog);
  };

  const liveEnabled = meta?.liveEnabled === true;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (dataSource === 'live') {
      mutation.mutate({
        legA: {
          train: trainA.trim(),
          station: station.trim().toUpperCase(),
          schedArrival: toIstIsoString(originDateA, '12:00'),
          runStartDate: originDateA,
        },
        legB: {
          train: trainB.trim(),
          station: station.trim().toUpperCase(),
          schedDeparture: toIstIsoString(originDateB, '12:30'),
          runStartDate: originDateB,
        },
        transferMin,
        fog,
        mode: 'live',
        dataSource: 'live',
        ...(email.trim() ? { email: email.trim() } : {}),
      });
      return;
    }
    mutation.mutate({
      legA: { train: trainA.trim(), station, schedArrival: toIstIsoString(dateStr, arrTime) },
      legB: { train: trainB.trim(), station, schedDeparture: toIstIsoString(dateStr, depTime) },
      transferMin,
      fog,
      mode: 'simulated',
      dataSource: 'sim',
      scenarioId,
      simSpeed,
      ...(email.trim() ? { email: email.trim() } : {}),
    });
  };

  const feederTrains = meta?.trains.filter((t) => t.role === 'FEEDER') ?? [];
  const onwardTrains = meta?.trains.filter((t) => t.role === 'ONWARD') ?? [];

  return (
    <div className="home-layout">
      {/* Hero */}
      <section className="home-intro space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="border-accent/35 bg-accent/10 text-accent">
            <CloudFog className="h-3.5 w-3.5" aria-hidden="true" />
            {dataSource === 'live'
              ? 'Live trains (beta) · Engine v2 (fitted) · unofficial data'
              : `${meta?.notice ?? 'Simulated feed · Sample timetable'} · Engine v1 (handpicked)`}
          </Badge>
        </div>

        <h1 className="font-display text-4xl sm:text-5xl font-semibold tracking-tight text-text leading-[1.12] max-w-2xl">
          Know before the fog costs you your connection
        </h1>
        <p className="text-sm sm:text-base text-muted max-w-xl leading-relaxed">
          Enter your incoming and onward trains. Fog Mode tracks simulated delays and ageing reports, fires one calm
          alert when risk shifts, and lines up the next trains you can still catch.
        </p>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button
            type="button"
            onClick={handleDemo}
            disabled={mutation.isPending}
            className="text-base px-5 py-3"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            {mutation.isPending ? 'Starting demo…' : 'Try the fog demo'}
          </Button>
          <Link
            to="/lab"
            className="inline-flex items-center gap-2 rounded-control border border-[hsl(var(--border))] px-4 py-2.5 min-h-[44px] text-sm font-medium text-text hover:bg-[hsl(var(--border)/0.4)] transition"
          >
            <SlidersHorizontal className="h-4 w-4 text-accent" aria-hidden="true" />
            Open Scenario Lab (offline)
          </Link>
        </div>
      </section>

      {isError ? (
        <Card className="p-4 border-missed/40 bg-missed/10 flex items-center justify-between gap-3">
          <p className="text-sm text-text">Could not load timetable metadata from the API.</p>
          <Button variant="secondary" onClick={() => refetch()}>
            Retry
          </Button>
        </Card>
      ) : null}

      {/* Form */}
      <Card className="p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
          <div>
            <h2 className="text-lg font-semibold text-text">Watch a custom two-train transfer</h2>
            <p className="text-xs text-muted">All times in Indian Standard Time (IST).</p>
          </div>
          {isLoading ? <Skeleton className="h-6 w-28" /> : null}
        </div>

        {mutation.isError ? <p role="alert" className="mb-4 text-sm text-missed">{mutation.error instanceof Error ? mutation.error.message : 'Could not create trip. Please try again.'}</p> : null}
        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Data source toggle — always visible; default is Simulated demo */}
          <div className="space-y-2">
            <span id="data-source-label" className="text-xs font-medium text-muted">Data source</span>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="data-source-label">
              <button
                type="button"
                onClick={() => setDataSource('sim')}
                aria-pressed={dataSource === 'sim'}
                className={`min-h-[44px] rounded-control px-3.5 text-xs font-medium border transition ${
                  dataSource === 'sim'
                    ? 'border-accent bg-accent/15 text-accent'
                    : 'border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.5)] text-muted hover:text-text'
                }`}
              >
                Simulated demo
              </button>
              <button
                type="button"
                disabled={Boolean(meta && !liveEnabled)}
                onClick={() => setDataSource('live')}
                aria-pressed={dataSource === 'live'}
                className={`min-h-[44px] rounded-control px-3.5 text-xs font-medium border transition ${
                  meta && !liveEnabled
                    ? 'border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.35)] text-muted opacity-55 cursor-not-allowed'
                    : dataSource === 'live'
                      ? 'border-accent bg-accent/15 text-accent'
                      : 'border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.5)] text-muted hover:text-text'
                }`}
              >
                {meta?.liveModeLabel ?? 'Live trains (beta)'}
              </button>
            </div>
            {meta && !liveEnabled ? (
              <p className="text-xs text-muted">
                Live feed needs a RailCore key on the server
              </p>
            ) : dataSource === 'live' ? (
              <p className="text-xs text-muted">
                Uses RailCore live status and fitted model v2. Never silently falls back to simulated data if unavailable.
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {dataSource === 'live' ? (
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted">Transfer station code</span>
                <input
                  list="station-codes"
                  value={station}
                  onChange={(e) => handleStationChange(e.target.value.toUpperCase())}
                  required
                  placeholder="CNB"
                  className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.65)] px-3 text-sm text-text uppercase focus:outline-none focus:ring-2 focus:ring-accent/50"
                />
                <datalist id="station-codes">
                  {(meta?.stations ?? [{ code: 'CNB', name: 'Kanpur Central', defaultTransferMin: 10 }]).map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </datalist>
              </label>
            ) : (
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted">Transfer station</span>
                <select
                  value={station}
                  onChange={(e) => handleStationChange(e.target.value)}
                  className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.65)] px-3 text-sm text-text focus:outline-none focus:ring-2 focus:ring-accent/50"
                >
                  {(meta?.stations ?? [{ code: 'CNB', name: 'Kanpur Central', defaultTransferMin: 10 }]).map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {dataSource === 'sim' ? (
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted">Journey date (IST)</span>
                <input
                  type="date"
                  value={dateStr}
                  onChange={(e) => setDateStr(e.target.value)}
                  required
                  className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.65)] px-3 text-sm text-text tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/50"
                />
              </label>
            ) : (
              <div className="rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.35)] px-3 py-2.5 text-xs text-muted flex items-center">
                Enter the date each train leaves its origin station below.
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="border-t border-[hsl(var(--border))] pt-4 space-y-3">
              <div className="text-sm font-semibold text-muted">Train 1 · Feeder arriving</div>
              <label className="block space-y-1">
                <span className="text-xs text-muted">Train number (3–6 digits)</span>
                <input
                  list="feeder-trains" inputMode="numeric" name="trainA"
                  value={trainA}
                  onChange={(e) => setTrainA(e.target.value)}
                  pattern="\d{3,6}"
                  required
                  placeholder="12420"
                  className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-surface px-3 text-sm text-text tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/50"
                />
                <datalist id="feeder-trains">
                  {feederTrains.map((t) => (
                    <option key={t.number} value={t.number}>
                      {t.number} {t.name} ({t.defaultTimeIST})
                    </option>
                  ))}
                </datalist>
              </label>
              {dataSource === 'live' ? (
                <label className="block space-y-1">
                  <span className="text-xs text-muted">Date train leaves its origin (IST)</span>
                  <input
                    type="date"
                    value={originDateA}
                    onChange={(e) => setOriginDateA(e.target.value)}
                    required
                    className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-surface px-3 text-sm text-text tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/50"
                  />
                </label>
              ) : (
                <label className="block space-y-1">
                  <span className="text-xs text-muted">Scheduled arrival (IST)</span>
                  <input
                    type="time"
                    value={arrTime}
                    onChange={(e) => setArrTime(e.target.value)}
                    required
                    className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-surface px-3 text-sm text-text tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/50"
                  />
                </label>
              )}
            </div>

            <div className="border-t border-[hsl(var(--border))] pt-4 space-y-3">
              <div className="text-sm font-semibold text-muted">Train 2 · Onward departing</div>
              <label className="block space-y-1">
                <span className="text-xs text-muted">Train number (3–6 digits)</span>
                <input
                  list="onward-trains" inputMode="numeric" name="trainB"
                  value={trainB}
                  onChange={(e) => setTrainB(e.target.value)}
                  pattern="\d{3,6}"
                  required
                  placeholder="22434"
                  className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-surface px-3 text-sm text-text tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/50"
                />
                <datalist id="onward-trains">
                  {onwardTrains.map((t) => (
                    <option key={t.number} value={t.number}>
                      {t.number} {t.name} ({t.defaultTimeIST})
                    </option>
                  ))}
                </datalist>
              </label>
              {dataSource === 'live' ? (
                <label className="block space-y-1">
                  <span className="text-xs text-muted">Date train leaves its origin (IST)</span>
                  <input
                    type="date"
                    value={originDateB}
                    onChange={(e) => setOriginDateB(e.target.value)}
                    required
                    className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-surface px-3 text-sm text-text tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/50"
                  />
                </label>
              ) : (
                <label className="block space-y-1">
                  <span className="text-xs text-muted">Scheduled departure (IST)</span>
                  <input
                    type="time"
                    value={depTime}
                    onChange={(e) => setDepTime(e.target.value)}
                    required
                    className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-surface px-3 text-sm text-text tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/50"
                  />
                </label>
              )}
            </div>
          </div>

          {/* Transfer presets */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted">Required transfer buffer</span>
              <span className="text-xs font-semibold text-text tabular-nums">{transferMin} min</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {TRANSFER_PRESETS.map((p) => {
                const active = transferMin === p.value;
                return (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => setTransferMin(p.value)}
                    aria-pressed={active}
                    className={`min-h-[44px] rounded-control px-3.5 text-xs font-medium border transition ${
                      active
                        ? 'border-accent bg-accent/15 text-accent'
                        : 'border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.5)] text-muted hover:text-text'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Fog density & scenario — hidden in Live mode */}
          {dataSource === 'sim' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-muted">Fog density multiplier</span>
                  <span className="font-semibold text-text tabular-nums">{fog.toFixed(1)}×</span>
                </div>
                <Slider
                  min={0.5}
                  max={2}
                  step={0.1}
                  value={[fog]}
                  onValueChange={([v]) => setFog(v)}
                  aria-label="Fog density multiplier"
                />
                <div className="flex justify-between text-xs text-muted">
                  <span>0.5× Clear</span>
                  <span>1.0× Normal</span>
                  <span>2.0× Severe fog</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-muted">Simulator scenario</span>
                  <select
                    value={scenarioId}
                    onChange={(e) => handleScenarioChange(e.target.value)}
                    className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.65)] px-2.5 text-xs text-text focus:outline-none focus:ring-2 focus:ring-accent/50"
                  >
                    {(meta?.scenarios ?? [{ id: 'dense-fog', name: 'Dense Fog (Demo)' }]).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-muted">Clock speed</span>
                  <select
                    value={simSpeed}
                    onChange={(e) => setSimSpeed(Number(e.target.value))}
                    className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.65)] px-2.5 text-xs text-text focus:outline-none focus:ring-2 focus:ring-accent/50"
                  >
                    <option value={60}>60× (1s = 1m)</option>
                    <option value={1}>1× (Real-time)</option>
                  </select>
                </label>
              </div>
            </div>
          ) : null}

          {/* Optional email */}
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted flex items-center gap-1.5">
              <Mail className="h-3.5 w-3.5" aria-hidden="true" />
              Email alert (optional · SNS)
            </span>
            <input
              type="email" name="email" autoComplete="email" spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full min-h-[44px] rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.65)] px-3 text-sm text-text focus:outline-none focus:ring-2 focus:ring-accent/50"
            />
            <span className="block text-xs text-muted">
              Amazon SNS sends a confirmation email first—click confirm to receive alerts. In-app alerts always work.
            </span>
          </label>

          <Button type="submit" disabled={mutation.isPending} className="w-full sm:w-auto">
            {mutation.isPending ? 'Creating watcher…' : 'Start watching connection'}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
          {dataSource === 'live' && (
            <p className="text-xs text-muted pt-1">
              Train data from RailCore (unofficial). May be delayed or wrong. Not for safety-critical decisions.
            </p>
          )}
        </form>
      </Card>

      {recentTrips.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="text-sm font-semibold text-muted">Recent watched trips</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {recentTrips.map((t) => (
              <Link
                key={t.tripId}
                to={`/t/${t.tripId}`}
                className="rounded-control border border-[hsl(var(--border))] bg-surface px-3.5 py-3 min-h-[44px] flex items-center justify-between text-sm text-text hover:border-accent/50 transition"
              >
                <span className="font-medium truncate">{t.label}</span>
                <ArrowRight className="h-4 w-4 text-muted shrink-0" aria-hidden="true" />
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
