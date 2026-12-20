import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudFog, Moon, Sun } from 'lucide-react';
import { Link, NavLink, useMatch } from 'react-router-dom';
import type { TripDetailResponse } from '@fog/core';
import { fetchMeta } from '../lib/api';
import { useMode } from '../lib/mode';
import { Badge } from './ui';

export function AppShell({ children }: { children: React.ReactNode }) {
  const { data: meta } = useQuery({
    queryKey: ['meta'],
    queryFn: fetchMeta,
    staleTime: 60_000,
  });
  const { dataSource: selectedSource } = useMode();
  const tripMatch = useMatch('/t/:id');
  const labMatch = useMatch('/lab');
  const tripId = tripMatch?.params?.id;
  const queryClient = useQueryClient();
  const { data: tripData } = useQuery<TripDetailResponse>({
    queryKey: ['trip', tripId],
    enabled: false,
    initialData: () => (tripId ? queryClient.getQueryData<TripDetailResponse>(['trip', tripId]) : undefined),
  });

  const isLiveTrip =
    Boolean(tripId) &&
    tripData !== undefined &&
    (tripData.mode ?? (tripData.dataSource === 'live' ? 'live' : 'simulated')) === 'live';

  const isLiveHeader = tripId
    ? isLiveTrip
    : labMatch
      ? false
      : selectedSource === 'live';

  const activeEngine = tripId
    ? (tripData?.model ?? tripData?.engine ?? (isLiveTrip ? 'v2' : 'v1'))
    : isLiveHeader
      ? 'v2'
      : 'v1';

  const engineLabel = activeEngine === 'v2' ? 'Engine v2 (fitted)' : 'Engine v1 (handpicked)';

  const [dark, setDark] = React.useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('fog_theme');
      if (saved === 'light') return false;
      return true;
    } catch {
      return true;
    }
  });

  React.useEffect(() => {
    const root = document.documentElement;
    if (dark) {
      root.classList.add('dark');
      try {
        localStorage.setItem('fog_theme', 'dark');
      } catch {
        // ignore
      }
    } else {
      root.classList.remove('dark');
      try {
        localStorage.setItem('fog_theme', 'light');
      } catch {
        // ignore
      }
    }
  }, [dark]);

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `px-3 py-2 rounded-control text-sm font-medium transition min-h-[44px] inline-flex items-center ${
      isActive ? 'bg-[hsl(var(--border)/0.6)] text-text' : 'text-muted hover:text-text'
    }`;

  return (
    <div className="relative min-h-screen flex flex-col">
      <div className="fog-backdrop" aria-hidden="true">
        <div className="fog-layer w-[460px] h-[460px] -top-28 -left-24" />
        <div className="fog-layer fog-layer-2 w-[540px] h-[420px] top-1/3 -right-32" />
      </div>

      <header className="relative z-10 border-b border-[hsl(var(--border))] bg-surface/75 backdrop-blur-md">
        <div className="mx-auto max-w-4xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <Link to="/" className="flex items-center gap-2 text-text font-semibold tracking-tight min-h-[44px]">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-control bg-accent/15 text-accent">
                <CloudFog className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="font-display text-lg">Fog Mode</span>
            </Link>
            {isLiveHeader ? (
              <Badge className="border-watch/40 bg-watch/10 text-watch whitespace-normal text-left leading-tight">
                Live trains (beta) · {engineLabel} · unofficial data, not for safety-critical decisions
              </Badge>
            ) : (
              <>
                <Badge className="hidden sm:inline-flex border-[hsl(var(--border))] text-muted bg-transparent whitespace-normal text-left leading-tight">
                  Simulated feed · {engineLabel} · Sample timetable
                </Badge>
                {meta ? (
                  <Badge
                    className={
                      meta.runtime === 'local'
                        ? 'border-watch/40 bg-watch/10 text-watch'
                        : 'border-safe/40 bg-safe/10 text-safe'
                    }
                  >
                    {meta.runtime === 'local' ? 'Local AWS emulation · SAM CLI + LocalStack' : 'Running on AWS'}
                  </Badge>
                ) : null}
              </>
            )}
          </div>

          <nav className="flex items-center gap-1" aria-label="Main navigation">
            <NavLink to="/" end className={navLinkClass}>
              Monitor
            </NavLink>
            <NavLink to="/lab" className={navLinkClass}>
              Scenario Lab
            </NavLink>
            <NavLink to="/how" className={navLinkClass}>
              How it works
            </NavLink>
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className="ml-1 inline-flex items-center justify-center h-11 w-11 rounded-control text-muted hover:text-text hover:bg-[hsl(var(--border)/0.4)] transition"
              aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
              title={dark ? 'Light mode' : 'Dark mode'}
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </nav>
        </div>
      </header>

      <main className="relative z-10 flex-1 mx-auto w-full max-w-4xl px-4 py-6 sm:py-8">{children}</main>

      <footer className="relative z-10 border-t border-[hsl(var(--border))] py-4 px-4 text-center text-xs text-muted">
        {isLiveHeader
          ? `Fog Mode · ${engineLabel} · Train data from RailCore (unofficial). May be delayed or wrong. Not for safety-critical decisions.`
          : `Fog Mode · ${engineLabel} · Simulated train telemetry & sample timetable · AWS Winter Hacks 2026`}
      </footer>
    </div>
  );
}
