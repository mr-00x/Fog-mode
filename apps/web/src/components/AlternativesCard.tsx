import type { Alternative } from '@fog/core';
import { formatIstTime, QUALITY_META } from '../lib/format';
import { Card } from './ui';

export function AlternativesCard({ alternatives }: { alternatives: Alternative[] }) {
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 sm:px-5 pt-4 pb-3">
        <h2 className="text-sm font-semibold text-text">Next you could take</h2>
        <span className="text-xs text-muted">From the sample timetable, 60% or better chance to catch</span>
      </div>

      {alternatives.length === 0 ? (
        <p className="border-t border-[hsl(var(--border))] px-4 sm:px-5 py-4 text-sm text-muted">
          No safe alternative found. Ask station staff.
        </p>
      ) : (
        <ul className="border-t border-[hsl(var(--border))] divide-y divide-[hsl(var(--border))]">
          <li
            className="hidden sm:grid grid-cols-[minmax(0,1fr)_5rem_4.5rem_5rem_4rem] gap-4 px-5 py-2 text-xs text-muted"
            aria-hidden="true"
          >
            <span>Train</span>
            <span>Departs</span>
            <span>Wait</span>
            <span>Report</span>
            <span className="text-right">Chance</span>
          </li>
          {alternatives.map((alt) => {
            const qm = QUALITY_META[alt.quality];
            const pct = Math.round(alt.prob * 100);
            return (
              <li
                key={alt.id}
                className="px-4 sm:px-5 py-3 sm:grid sm:grid-cols-[minmax(0,1fr)_5rem_4.5rem_5rem_4rem] sm:items-center sm:gap-4"
              >
                <div className="flex items-baseline justify-between gap-3 sm:contents">
                  <span className="text-sm font-medium text-text">{alt.label}</span>
                  <span className="font-mono text-sm font-semibold text-safe sm:hidden">{pct}%</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm sm:mt-0 sm:contents">
                  <span className="font-mono text-text">
                    <span className="font-sans text-xs text-muted sm:hidden">Departs </span>
                    {formatIstTime(alt.predictedDeparture)}
                  </span>
                  <span className="font-mono text-muted">
                    <span className="font-sans text-xs sm:hidden">Wait </span>
                    {alt.waitMin} min
                  </span>
                  <span className={`font-medium ${qm.textClass}`}>{qm.label}</span>
                </div>
                <span className="hidden sm:block font-mono text-sm font-semibold text-safe text-right">{pct}%</span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
