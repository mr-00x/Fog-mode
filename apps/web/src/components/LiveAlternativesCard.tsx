import { Clock, TrainFront } from 'lucide-react';
import type { LiveAlternative } from '@fog/core';
import { formatIstTime } from '../lib/format';
import { Badge, Card } from './ui';

interface LiveAlternativesCardProps {
  alternatives: LiveAlternative[];
  note?: string;
}

export function LiveAlternativesCard({ alternatives, note }: LiveAlternativesCardProps) {
  return (
    <Card className="p-4 sm:p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrainFront className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-text">Next you could take</h2>
        </div>
        <Badge className="border-[hsl(var(--border))] bg-transparent text-muted">
          RailCore estimate
        </Badge>
      </div>

      {alternatives.length === 0 ? (
        <p className="text-xs text-muted">
          {note ?? 'No catchable alternatives found on the station board right now.'}
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-2.5">
          {alternatives.map((alt) => {
            const estMs = alt.estimated_departure ? Date.parse(alt.estimated_departure) : null;
            const schedMs = alt.scheduled_departure ? Date.parse(alt.scheduled_departure) : null;
            const estTime = estMs !== null && Number.isFinite(estMs) ? formatIstTime(estMs) : 'n/a';
            const schedTime = schedMs !== null && Number.isFinite(schedMs) ? formatIstTime(schedMs) : null;
            const delay = alt.departure_delay_minutes;
            const delayLabel =
              delay !== null && delay > 0 ? `+${delay} min` : delay === 0 ? 'on time' : null;
            const platform =
              alt.platform_number && alt.platform_number !== '0' ? `PF ${alt.platform_number}` : null;

            return (
              <div
                key={alt.train_number}
                className="rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.45)] p-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-text tabular-nums">{alt.train_number}</span>
                    <span className="text-xs text-text/90">{alt.train_name}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted">
                    {alt.destination_station_name ? <span>To {alt.destination_station_name}</span> : null}
                    {platform ? <span className="tabular-nums">{platform}</span> : null}
                    {alt.ageMin !== null ? (
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        last update {alt.ageMin} min ago
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="text-right shrink-0 space-y-0.5 tabular-nums">
                  <div className="text-sm font-semibold text-text">
                    {estTime} IST
                  </div>
                  <div className="flex items-center justify-end gap-1.5 text-[11px] text-muted">
                    {schedTime && schedTime !== estTime ? <span>sched {schedTime}</span> : null}
                    {delayLabel ? (
                      <span className={delay && delay > 0 ? 'text-watch font-medium' : 'text-safe'}>
                        {delayLabel}
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className="text-[11px] text-muted">
        Station board times are RailCore estimates (no catch probability computed from the board).
      </p>
    </Card>
  );
}
