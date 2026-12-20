import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudFog, Moon, Sun } from 'lucide-react';
import { Link, NavLink, useMatch } from 'react-router-dom';
import type { TripDetailResponse } from '@fog/core';
import { fetchMeta } from '../lib/api';
import { useMode } from '../lib/mode';

/**
 * Full-screen looping train video behind the glass panels. Muted, inline and
 * decorative (aria-hidden). Under prefers-reduced-motion it stays paused on a
 * still frame instead of playing.
 */
function BackgroundVideo() {
  const ref = React.useRef<HTMLVideoElement>(null);

  React.useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => {
      if (mq.matches) {
        video.pause();
        if (video.currentTime < 1) video.currentTime = 6;
      } else {
        void video.play().catch(() => {
          // Autoplay refused (e.g. power saving): the still frame is fine.
        });
      }
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  return (
    <div className="bg-video" aria-hidden="true">
      <video ref={ref} src="/media/train-bg.mp4" muted loop playsInline preload="auto" tabIndex={-1} />
    </div>
  );
}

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
    `px-3 min-h-[44px] inline-flex items-center text-sm transition ${
      isActive ? 'text-text font-medium shadow-[inset_0_-2px_0_hsl(var(--text))]' : 'text-muted hover:text-text'
    }`;

  return (
    <div className="relative min-h-screen flex flex-col">
      <BackgroundVideo />
      <a href="#main-content" className="skip-link">Skip to content</a>
      <header className="relative sm:sticky top-0 z-20 pt-3">
        <div className="page-container">
        <div className="glass rounded-card flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-1.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-0">
            <Link to="/" className="inline-flex items-center gap-2 min-h-[44px] text-text">
              <CloudFog className="h-[18px] w-[18px]" aria-hidden="true" />
              <span className="text-[15px] font-semibold tracking-tight">Fog Mode</span>
            </Link>
            <p className="text-xs text-muted">
              {isLiveHeader ? (
                <>
                  <span className="font-medium text-watch">Live trains (beta)</span> · {engineLabel} · unofficial data, not
                  for safety-critical decisions
                </>
              ) : (
                <>
                  Simulated feed · sample timetable · {engineLabel}
                  {meta ? (
                    <>
                      {' · '}
                      <span className={meta.runtime === 'local' ? 'text-watch' : 'text-safe'}>
                        {meta.runtime === 'local' ? 'local AWS emulation' : 'running on AWS'}
                      </span>
                    </>
                  ) : null}
                </>
              )}
            </p>
          </div>

          <nav className="flex flex-wrap items-center" aria-label="Main navigation">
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
              className="ml-2 inline-flex items-center justify-center h-11 w-11 rounded-control text-muted hover:text-text hover:bg-[hsl(var(--border)/0.6)] transition"
              aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
              title={dark ? 'Light mode' : 'Dark mode'}
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </nav>
        </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="page-container relative z-10 flex-1 py-8 sm:py-12">{children}</main>

      <footer className="relative z-10 page-container pb-4">
        <p className="glass rounded-card px-4 py-3 text-center text-xs text-muted">
        {isLiveHeader
          ? `Fog Mode · ${engineLabel} · Train data from RailCore (unofficial). May be delayed or wrong. Not for safety-critical decisions.`
          : `Fog Mode · ${engineLabel} · Simulated train telemetry & sample timetable · AWS Winter Hacks 2026`}
        </p>
      </footer>
    </div>
  );
}
