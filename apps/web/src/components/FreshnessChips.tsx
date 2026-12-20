import { WifiOff } from 'lucide-react';
import type { Assessment, LegSourceInfo, Quality } from '@fog/core';
import { QUALITY_META } from '../lib/format';
import { Card } from './ui';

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

function FreshnessRow({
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
    <li className="grid grid-cols-[6.5rem_4rem_minmax(0,1fr)] items-baseline gap-x-3 px-4 py-3 text-sm">
      <span className="font-mono text-text">{label}</span>
      <span className={`font-medium ${qm.textClass}`}>{qm.label}</span>
      <span className="text-muted break-words">{ageText}</span>
    </li>
  );
}

export function FreshnessChips({ assessment, trainA = 'Train 1', trainB = 'Train 2', sources }: FreshnessChipsProps) {
  const blindA = assessment.qualityA === 'blind' || assessment.qualityA === 'none';
  const blindB = assessment.qualityB === 'blind' || assessment.qualityB === 'none';

  return (
    <div className="space-y-2.5">
      <Card className="p-0">
        <h2 className="px-4 pt-3 pb-2 text-xs font-medium text-muted border-b border-[hsl(var(--border))]">
          How recent the reports are
        </h2>
        <ul className="divide-y divide-[hsl(var(--border))]">
          <FreshnessRow label={trainA} quality={assessment.qualityA} staleMin={assessment.staleMinA} source={sources?.A} />
          <FreshnessRow label={trainB} quality={assessment.qualityB} staleMin={assessment.staleMinB} source={sources?.B} />
        </ul>
      </Card>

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
