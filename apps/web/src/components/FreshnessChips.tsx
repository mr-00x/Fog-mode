import { Radio, WifiOff } from 'lucide-react';
import type { Assessment, Quality } from '@fog/core';
import { QUALITY_META } from '../lib/format';
import { Badge, Card } from './ui';

interface FreshnessChipsProps {
  assessment: Assessment;
  trainA?: string;
  trainB?: string;
}

function FreshnessChip({ label, quality, staleMin }: { label: string; quality: Quality; staleMin: number }) {
  const qm = QUALITY_META[quality];
  const ageText = quality === 'none' ? 'no updates yet' : `last heard ${Math.round(staleMin)} min ago`;

  return (
    <div className="flex items-center justify-between gap-3 rounded-control border border-[hsl(var(--border))] bg-[hsl(var(--bg)/0.55)] px-3.5 py-2.5 min-h-[44px]">
      <div className="flex items-center gap-2.5 min-w-0">
        {quality === 'fresh' ? (
          <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-safe opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-safe" />
          </span>
        ) : (
          <Radio className="h-3.5 w-3.5 text-muted shrink-0" aria-hidden="true" />
        )}
        <span className="text-sm text-text truncate tabular-nums">
          <span className="font-medium">{label}</span> · <span className="text-muted">{ageText}</span>
        </span>
      </div>
      <Badge className={`${qm.badgeClass} shrink-0`}>{qm.label}</Badge>
    </div>
  );
}

export function FreshnessChips({ assessment, trainA = 'Train 1', trainB = 'Train 2' }: FreshnessChipsProps) {
  const blindA = assessment.qualityA === 'blind' || assessment.qualityA === 'none';
  const blindB = assessment.qualityB === 'blind' || assessment.qualityB === 'none';

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <FreshnessChip label={trainA} quality={assessment.qualityA} staleMin={assessment.staleMinA} />
        <FreshnessChip label={trainB} quality={assessment.qualityB} staleMin={assessment.staleMinB} />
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
