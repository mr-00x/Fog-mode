import type { Assessment, State } from '@fog/core';
import { formatIstTime, STATUS_META } from '../lib/format';
import { Card } from './ui';

interface FogTimelineProps {
  assessment: Assessment;
  state: State;
  transferMin: number;
  simNow: number;
  trainALabel?: string;
  trainBLabel?: string;
}

const MIN_MS = 60_000;

export function FogTimeline({
  assessment,
  state,
  transferMin,
  simNow,
  trainALabel = 'Train 1 arrival',
  trainBLabel = 'Train 2 departure',
}: FogTimelineProps) {
  const arr = assessment.predictedArrival;
  const dep = assessment.predictedDeparture;
  const sigA = assessment.sigmaA * MIN_MS;
  const sigB = assessment.sigmaB * MIN_MS;
  const transferEnd = arr + transferMin * MIN_MS;

  const minTime = Math.min(simNow, arr - sigA * 1.4, dep - sigB * 1.4) - 8 * MIN_MS;
  const maxTime = Math.max(simNow + 10 * MIN_MS, arr + sigA * 1.4, transferEnd, dep + sigB * 1.4) + 8 * MIN_MS;
  const span = Math.max(15 * MIN_MS, maxTime - minTime);

  const W = 640;
  const PAD_L = 28;
  const PAD_R = 28;
  const PLOT_W = W - PAD_L - PAD_R;
  const xOf = (t: number) => PAD_L + ((t - minTime) / span) * PLOT_W;

  const xNow = xOf(simNow);
  const xArr = xOf(arr);
  const xDep = xOf(dep);
  const xTransferEnd = xOf(transferEnd);

  const xArrLo = xOf(arr - sigA);
  const xArrHi = xOf(arr + sigA);
  const xDepLo = xOf(dep - sigB);
  const xDepHi = xOf(dep + sigB);

  const statusColor = STATUS_META[state].hex;

  // Generate 4 clean axis ticks
  const ticks = [0, 0.33, 0.66, 1].map((f) => minTime + f * span);

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-sm font-semibold text-text">Connection & uncertainty band</h2>
          <p className="text-xs text-muted">
            Shaded bands are ±1σ. They widen when reports are older or the fog is thicker.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: statusColor }} />
            {trainALabel} (±{Math.round(assessment.sigmaA)}m)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: 'hsl(var(--train-b))' }} />
            {trainBLabel} (±{Math.round(assessment.sigmaB)}m)
          </span>
        </div>
      </div>

      <p className="mb-2 text-xs text-muted sm:hidden">Scroll the timeline horizontally to see both trains.</p>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Connection timeline; scroll horizontally on small screens">
      <svg
        viewBox="0 0 640 190"
        className="block w-full min-w-[560px] max-w-[760px] h-auto"
        role="img"
        aria-label="Timeline comparing Train 1 predicted arrival, transfer window, and Train 2 predicted departure with uncertainty bands"
      >
        <defs>
          <linearGradient id="fogBandA" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor={statusColor} stopOpacity="0.06" />
            <stop offset="50%" stopColor={statusColor} stopOpacity="0.32" />
            <stop offset="100%" stopColor={statusColor} stopOpacity="0.06" />
          </linearGradient>
          <linearGradient id="fogBandB" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="hsl(var(--train-b))" stopOpacity="0.06" />
            <stop offset="50%" stopColor="hsl(var(--train-b))" stopOpacity="0.28" />
            <stop offset="100%" stopColor="hsl(var(--train-b))" stopOpacity="0.06" />
          </linearGradient>
        </defs>

        {/* Horizontal base axis */}
        <line x1={PAD_L} y1={148} x2={W - PAD_R} y2={148} stroke="hsl(var(--border))" strokeWidth="1.5" />
        {ticks.map((t, i) => {
          const tx = xOf(t);
          return (
            <g key={i}>
              <line x1={tx} y1={144} x2={tx} y2={152} stroke="hsl(var(--border))" strokeWidth="1.5" />
              <text
                x={tx}
                y={168}
                textAnchor="middle"
                fill="hsl(var(--muted))"
                fontSize="11"
                className="tabular-nums"
              >
                {formatIstTime(t)}
              </text>
            </g>
          );
        })}

        {/* Now line */}
        <line
          x1={xNow}
          y1={16}
          x2={xNow}
          y2={148}
          stroke="hsl(var(--muted))"
          strokeWidth="1.2"
          strokeDasharray="4 4"
        />
        <text x={xNow} y={12} textAnchor="middle" fill="hsl(var(--muted))" fontSize="11" fontWeight="600">
          Now {formatIstTime(simNow)}
        </text>

        {/* Required transfer window */}
        <rect
          x={Math.min(xArr, xTransferEnd)}
          y={44}
          width={Math.max(4, Math.abs(xTransferEnd - xArr))}
          height={86}
          rx={6}
          fill={statusColor}
          fillOpacity={0.1}
          stroke={statusColor}
          strokeOpacity={0.3}
          strokeDasharray="3 3"
        />
        <text
          x={(xArr + xTransferEnd) / 2}
          y={140}
          textAnchor="middle"
          fill="hsl(var(--muted))"
          fontSize="10"
          className="tabular-nums"
        >
          {transferMin}m transfer
        </text>

        {/* Train 1 uncertainty band + marker */}
        <rect
          x={xArrLo}
          y={48}
          width={Math.max(6, xArrHi - xArrLo)}
          height={28}
          rx={14}
          fill="url(#fogBandA)"
        />
        <line x1={xArr} y1={42} x2={xArr} y2={82} stroke={statusColor} strokeWidth="2.5" strokeLinecap="round" />
        <circle cx={xArr} cy={62} r={5.5} fill={statusColor} />
        <text x={xArr} y={36} textAnchor="middle" fill="hsl(var(--text))" fontSize="11.5" fontWeight="600" className="tabular-nums">
          Arr {formatIstTime(arr)}
        </text>

        {/* Train 2 uncertainty band + marker */}
        <rect
          x={xDepLo}
          y={92}
          width={Math.max(6, xDepHi - xDepLo)}
          height={28}
          rx={14}
          fill="url(#fogBandB)"
        />
        <line
          x1={xDep}
          y1={86}
          x2={xDep}
          y2={126}
          stroke="hsl(var(--train-b))"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <circle cx={xDep} cy={106} r={5.5} fill="hsl(var(--train-b))" />
        <text x={xDep} y={132} textAnchor="middle" fill="hsl(var(--train-b))" fontSize="11.5" fontWeight="600" className="tabular-nums">
          Dep {formatIstTime(dep)}
        </text>
      </svg>
      </div>
    </Card>
  );
}
