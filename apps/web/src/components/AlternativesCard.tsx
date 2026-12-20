import { ArrowRight, TrainFront } from 'lucide-react';
import type { Alternative } from '@fog/core';
import { formatIstTime, QUALITY_META } from '../lib/format';
import { Badge, Card } from './ui';

export function AlternativesCard({ alternatives }: { alternatives: Alternative[] }) {
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold text-text flex items-center gap-2">
          <TrainFront className="h-4 w-4 text-accent" aria-hidden="true" />
          Next you could take
        </h2>
        <span className="text-xs text-muted">Sample timetable · ≥ 60% catchable</span>
      </div>

      {alternatives.length === 0 ? (
        <div className="rounded-control border border-dashed border-[hsl(var(--border))] px-4 py-5 text-center text-sm text-muted">
          No safe alternative found. Ask station staff.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5">
          {alternatives.map((alt) => {
            const qm = QUALITY_META[alt.quality];
            const pct = Math.round(alt.prob * 100);
            return (
              <div
                key={alt.id}
                className="rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.5)] p-3.5 flex flex-col justify-between gap-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-sm font-semibold text-text leading-snug">{alt.label}</div>
                  <Badge className={qm.badgeClass}>{qm.label}</Badge>
                </div>
                <div className="flex flex-wrap gap-3 items-center justify-between text-xs text-muted tabular-nums pt-1 border-t border-[hsl(var(--border)/0.6)]">
                  <span>
                    Dep <strong className="text-text">{formatIstTime(alt.predictedDeparture)}</strong> IST
                  </span>
                  <span>Wait {alt.waitMin}m</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-safe">
                    {pct}% <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
