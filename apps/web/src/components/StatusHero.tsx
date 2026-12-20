import { motion, useReducedMotion } from 'motion/react';
import type { Assessment, State } from '@fog/core';
import { formatIstTime, STATUS_META, summarizeStatus } from '../lib/format';
import { StatusIcon } from './StatusIcon';
import { Badge, Card } from './ui';

interface StatusHeroProps {
  state: State;
  assessment: Assessment;
  simNow: number;
  simSpeed?: number;
  closed?: boolean;
  trainA?: string;
  trainB?: string;
  station?: string;
  isLive?: boolean;
}

export function StatusHero({
  state,
  assessment,
  simNow,
  simSpeed,
  closed,
  trainA,
  trainB,
  station,
  isLive,
}: StatusHeroProps) {
  const reduced = useReducedMotion();
  const meta = STATUS_META[state];
  const pct = Math.round(assessment.prob * 100);
  const slackRounded = Math.round(assessment.slackMin);
  const implausibleSlack = Boolean(isLive) && (assessment.slackMin > 720 || assessment.slackMin < -120);

  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
    >
      <Card className={`p-5 sm:p-6 border ${meta.borderClass}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2 text-xs text-muted">
            {trainA && trainB && station ? (
              <span className="font-medium text-text tabular-nums">
                {trainA} → {trainB} · {station}
              </span>
            ) : null}
            {closed ? (
              <Badge className="bg-[hsl(var(--border)/0.45)] text-muted border-[hsl(var(--border))]">
                Monitoring closed
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted tabular-nums">
            <span>{isLive ? `Live time ${formatIstTime(simNow)} IST` : `Sim time ${formatIstTime(simNow)} IST`}</span>
            {!isLive && simSpeed ? <span className="opacity-70">({simSpeed}×)</span> : null}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-2">
            <div className={`inline-flex items-center gap-2.5 ${meta.colorClass}`}>
              <span className={`inline-flex h-10 w-10 items-center justify-center rounded-control ${meta.bgClass}`}>
                <StatusIcon state={state} className="h-6 w-6" />
              </span>
              <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">
                {implausibleSlack ? 'Check dates' : meta.label}
              </h1>
            </div>
            <p className="text-sm sm:text-base text-text/90 max-w-xl leading-relaxed">
              {implausibleSlack
                ? "These trains don't look like a connection on the same day. Check the train numbers and the date."
                : summarizeStatus(state, assessment)}
            </p>
          </div>

          {!implausibleSlack ? (
            <div className="flex sm:flex-col items-baseline sm:items-end justify-between gap-1 rounded-control bg-[hsl(var(--border)/0.25)] px-4 py-3 shrink-0">
              <span className={`text-sm font-semibold ${meta.colorClass}`}>{meta.bandLabel}</span>
              <span className="text-2xl sm:text-3xl font-semibold tabular-nums text-text">{pct}%</span>
              {isLive ? (
                <span className="text-[11px] font-medium text-muted uppercase tracking-wider">estimate</span>
              ) : null}
              <span className="text-xs text-muted tabular-nums">
                {slackRounded >= 0 ? `+${slackRounded} min slack` : `${slackRounded} min slack`}
              </span>
            </div>
          ) : null}
        </div>
      </Card>
    </motion.div>
  );
}
