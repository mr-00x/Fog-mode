import { Bell, History } from 'lucide-react';
import type { TripEvent } from '@fog/core';
import { formatIstTime, STATUS_META } from '../lib/format';
import { Badge, Card } from './ui';

export function EventLog({ events }: { events: TripEvent[] }) {
  const ordered = [...events].reverse();

  return (
    <Card className="rounded-none border-x-0 border-b-0 bg-transparent p-4 sm:p-5">
      <h2 className="text-sm font-semibold text-text mb-3 flex items-center gap-2">
        <History className="h-4 w-4 text-accent" aria-hidden="true" />
        Alert & state timeline
      </h2>

      {ordered.length === 0 ? (
        <p className="text-sm text-muted">No state transitions recorded yet.</p>
      ) : (
        <ol className="space-y-3">
          {ordered.map((evt) => {
            const toMeta = STATUS_META[evt.to];
            const fromMeta = evt.from ? STATUS_META[evt.from] : null;
            return (
              <li
                key={evt.id}
                className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 border-l-2 border-[hsl(var(--border))] px-3.5 py-2.5"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-medium text-muted tabular-nums">{formatIstTime(evt.at)} IST</span>
                    {fromMeta ? (
                      <>
                        <span className={fromMeta.colorClass}>{fromMeta.label}</span>
                        <span className="text-muted">→</span>
                      </>
                    ) : (
                      <span className="text-muted">Initial</span>
                    )}
                    <span className={`font-semibold ${toMeta.colorClass}`}>{toMeta.label}</span>
                    <span className="text-muted tabular-nums">({Math.round(evt.prob * 100)}%)</span>
                  </div>
                  <p className="text-xs text-muted">{evt.reasons[0] ?? ''}</p>
                </div>

                {evt.notified && (
                  <Badge className="bg-accent/15 text-accent border-accent/35 self-start shrink-0">
                    <Bell className="h-3 w-3" aria-hidden="true" />
                    Alert sent
                  </Badge>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
