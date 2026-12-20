import { Radio, WifiOff } from 'lucide-react';
import type { Assessment, LegSourceInfo, Quality } from '@fog/core';
import { QUALITY_META } from '../lib/format';
import { Badge, Card } from './ui';

interface FreshnessChipsProps {
  assessment: Assessment;
  trainA?: string;
  trainB?: string;
  sources?: {
    A?: LegSourceInfo;
    B?: LegSourceInfo;
  };
}

function formatSourceText(label: string, quality: Quality, staleMin: number, source?: LegSourceInfo): string {
  if (source?.dataSource === 'live') {
    if (source.quotaReached) return 'live quota reached today';
    if (source.unavailable) return `Live feed unavailable for ${label}`;
    if (source.assumed) return 'Assumed on time (no live report)';
    if (source.noReport || quality === 'none') return 'No live report yet';
    if (source.station) {
      const age = source.ageMin ?? Math.round(staleMin);
      const delayText =
        typeof source.delayMin === 'number'
          ? ` (${source.delayMin > 0 ? `+${source.delayMin}` : source.delayMin} min)`
          : '';
      return `Live · ${age} min ago at ${source.station}${delayText}`;
    }
  }
  return quality === 'none' ? 'Simulated · no updates yet' : `Simulated · last heard ${Math.round(staleMin)} min ago`;
}

function FreshnessChip({
  label,
  quality,
  staleMin,
  source,
}: {
  label: string;
  quality: Quality;
  staleMin: number;
  source?: LegSourceInfo;
}) {
  const qm = QUALITY_META[quality];
  const ageText = formatSourceText(label, quality, staleMin, source);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.55)] px-3.5 py-2.5 min-h-[44px]">
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        {quality === 'fresh' && !source?.unavailable && !source?.quotaReached ? (
          <span className="relative flex h-2.5 w-2.5 shrink-0 mt-1.5" aria-hidden="true">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-safe opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-safe" />
          </span>
        ) : (
          <Radio className="h-3.5 w-3.5 text-muted shrink-0 mt-1" aria-hidden="true" />
        )}
        <span className="text-sm text-text leading-snug break-words tabular-nums">
          <span className="font-medium">{label}</span> · <span className="text-muted">{ageText}</span>
        </span>
      </div>
      <Badge className={`${qm.badgeClass} shrink-0`}>{qm.label}</Badge>
    </div>
  );
}

export function FreshnessChips({ assessment, trainA = 'Train 1', trainB = 'Train 2', sources }: FreshnessChipsProps) {
  const blindA = assessment.qualityA === 'blind' || assessment.qualityA === 'none';
  const blindB = assessment.qualityB === 'blind' || assessment.qualityB === 'none';

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <FreshnessChip label={trainA} quality={assessment.qualityA} staleMin={assessment.staleMinA} source={sources?.A} />
        <FreshnessChip label={trainB} quality={assessment.qualityB} staleMin={assessment.staleMinB} source={sources?.B} />
      </div>

      {(blindA || blindB) && (
        <Card className="flex items-center gap-2.5 px-3.5 py-2.5 border-risk/40 bg-risk/10 text-xs text-text">
          <WifiOff className="h-4 w-4 text-risk shrink-0" aria-hidden="true" />
          <span>
            We can&apos;t see {blindA && blindB ? 'either train' : blindA ? trainA : trainB} clearly right now.
            Uncertainty bands widen automatically and Fog Mode will not call this safe without high margin.
          </span>
        </Card>
      )}
    </div>
  );
}
