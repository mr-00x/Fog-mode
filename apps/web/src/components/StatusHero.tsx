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
      <Card className="relative overflow-hidden">
        <span className={`absolute inset-y-0 left-0 w-1 bg-current ${meta.colorClass}`} aria-hidden="true" />
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-[hsl(var(--border))] px-5 sm:px-6 py-2.5 text-xs text-muted">
          <div className="flex items-center gap-3">
            {trainA && trainB && station ? (
              <span className="font-mono text-text">
                {trainA} → {trainB} at {station}
              </span>
            ) : null}
            {closed ? <Badge className="border-[hsl(var(--border))] text-muted">Monitoring closed</Badge> : null}
          </div>
          <span className="font-mono">
            {isLive ? 'live' : 'sim'} {formatIstTime(simNow)} IST
            {!isLive && simSpeed ? <span className="opacity-70"> · {simSpeed}× speed</span> : null}
          </span>
        </div>

        <div className="grid gap-5 px-5 sm:px-6 py-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div className="space-y-2">
            <h1 className={`flex items-center gap-2 text-3xl sm:text-4xl font-semibold tracking-tight ${meta.colorClass}`}>
              <StatusIcon state={state} className="h-7 w-7 shrink-0" />
              {implausibleSlack ? 'Check dates' : meta.label}
            </h1>
            <p className="text-[15px] text-text/90 max-w-xl leading-relaxed">
              {implausibleSlack
                ? "These trains don't look like a connection on the same day. Check the train numbers and the date."
                : summarizeStatus(state, assessment)}
            </p>
          </div>

          {!implausibleSlack ? (
            <dl className="flex gap-6 sm:border-l sm:border-[hsl(var(--border))] sm:pl-6">
              <div>
                <dt className="text-xs text-muted">{isLive ? 'Chance it holds (estimate)' : 'Chance it holds'}</dt>
                <dd className="font-mono text-3xl sm:text-4xl font-semibold text-text">{pct}%</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Slack</dt>
                <dd className="font-mono text-3xl sm:text-4xl font-semibold text-text">
                  {slackRounded >= 0 ? `+${slackRounded}` : slackRounded}
                  <span className="text-base font-normal text-muted"> min</span>
                </dd>
              </div>
            </dl>
          ) : null}
        </div>
      </Card>
    </motion.div>
  );
}
