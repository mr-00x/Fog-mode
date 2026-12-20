import type { LiveAlternative } from '@fog/core';
import { formatIstTime } from '../lib/format';
import { Card } from './ui';

interface LiveAlternativesCardProps {
  alternatives: LiveAlternative[];
  note?: string;
}

export function LiveAlternativesCard({ alternatives, note }: LiveAlternativesCardProps) {
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 sm:px-5 pt-4 pb-3">
        <h2 className="text-sm font-semibold text-text">Next you could take</h2>
        <span className="text-xs text-muted">From the RailCore station board</span>
      </div>

      {alternatives.length === 0 ? (
        <p className="border-t border-[hsl(var(--border))] px-4 sm:px-5 py-4 text-sm text-muted">
          {note ?? 'No catchable alternatives found on the station board right now.'}
        </p>
      ) : (
        <ul className="border-t border-[hsl(var(--border))] divide-y divide-[hsl(var(--border))]">
          {alternatives.map((alt) => {
            const estMs = alt.estimated_departure ? Date.parse(alt.estimated_departure) : null;
            const schedMs = alt.scheduled_departure ? Date.parse(alt.scheduled_departure) : null;
            const estTime = estMs !== null && Number.isFinite(estMs) ? formatIstTime(estMs) : 'n/a';
            const schedTime = schedMs !== null && Number.isFinite(schedMs) ? formatIstTime(schedMs) : null;
            const delay = alt.departure_delay_minutes;
            const delayLabel = delay !== null && delay > 0 ? `+${delay} min` : delay === 0 ? 'on time' : null;
            const platform = alt.platform_number && alt.platform_number !== '0' ? `PF ${alt.platform_number}` : null;

            return (
              <li key={alt.train_number} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 sm:px-5 py-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-sm font-semibold text-text">{alt.train_number}</span>
                    <span className="text-sm text-text">{alt.train_name}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-3 text-xs text-muted">
                    {alt.destination_station_name ? <span>To {alt.destination_station_name}</span> : null}
                    {platform ? <span className="font-mono">{platform}</span> : null}
                    {alt.ageMin !== null ? <span>Updated {alt.ageMin} min ago</span> : null}
                  </div>
                </div>

                <div className="text-right space-y-0.5">
                  <div className="font-mono text-sm font-semibold text-text">{estTime}</div>
                  <div className="flex justify-end gap-2 text-xs text-muted">
                    {schedTime && schedTime !== estTime ? <span className="font-mono">sched {schedTime}</span> : null}
                    {delayLabel ? (
                      <span className={delay && delay > 0 ? 'font-medium text-watch' : 'text-safe'}>{delayLabel}</span>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="border-t border-[hsl(var(--border))] px-4 sm:px-5 py-2.5 text-xs text-muted">
        Times are RailCore estimates. Fog Mode does not compute a catch chance for these.
      </p>
    </Card>
  );
}
