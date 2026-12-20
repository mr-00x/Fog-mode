import type { Assessment, Quality, State } from '@fog/core';

const istTimeFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const istDateTimeFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatIstTime(epochMs: number): string {
  return istTimeFmt.format(new Date(epochMs));
}

export function formatIstDateTime(epochMs: number): string {
  return istDateTimeFmt.format(new Date(epochMs));
}

export function todayIstDateInput(): string {
  const istNow = new Date(Date.now() + 330 * 60_000);
  const y = istNow.getUTCFullYear();
  const m = String(istNow.getUTCMonth() + 1).padStart(2, '0');
  const d = String(istNow.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toIstIsoString(dateStr: string, hhmm: string): string {
  return `${dateStr}T${hhmm}:00+05:30`;
}

export interface StatusStyle {
  label: string;
  bandLabel: string;
  colorClass: string;
  bgClass: string;
  borderClass: string;
  hex: string;
}

export const STATUS_META: Record<State, StatusStyle> = {
  SAFE: {
    label: 'Safe',
    bandLabel: 'Safe',
    colorClass: 'text-safe',
    bgClass: 'bg-safe/15',
    borderClass: 'border-safe/35',
    hex: 'hsl(var(--safe))',
  },
  WATCH: {
    label: 'Watch',
    bandLabel: 'Watch',
    colorClass: 'text-watch',
    bgClass: 'bg-watch/15',
    borderClass: 'border-watch/35',
    hex: 'hsl(var(--watch))',
  },
  AT_RISK: {
    label: 'At risk',
    bandLabel: 'At risk',
    colorClass: 'text-risk',
    bgClass: 'bg-risk/15',
    borderClass: 'border-risk/35',
    hex: 'hsl(var(--risk))',
  },
  LIKELY_MISSED: {
    label: 'Likely missed',
    bandLabel: 'Likely missed',
    colorClass: 'text-missed',
    bgClass: 'bg-missed/15',
    borderClass: 'border-missed/35',
    hex: 'hsl(var(--missed))',
  },
  MISSED: {
    label: 'Missed',
    bandLabel: 'Missed',
    colorClass: 'text-missed',
    bgClass: 'bg-missed/15',
    borderClass: 'border-missed/35',
    hex: 'hsl(var(--missed))',
  },
  BROKEN: {
    label: 'Broken',
    bandLabel: 'Broken',
    colorClass: 'text-missed',
    bgClass: 'bg-missed/15',
    borderClass: 'border-missed/35',
    hex: 'hsl(var(--missed))',
  },
  DONE: {
    label: 'Connected',
    bandLabel: 'Safe',
    colorClass: 'text-safe',
    bgClass: 'bg-safe/15',
    borderClass: 'border-safe/35',
    hex: 'hsl(var(--safe))',
  },
};

export const QUALITY_META: Record<Quality, { label: string; badgeClass: string; textClass: string }> = {
  fresh: { label: 'Fresh', badgeClass: 'bg-safe/15 text-safe border-safe/30', textClass: 'text-safe' },
  stale: { label: 'Stale', badgeClass: 'bg-watch/15 text-watch border-watch/30', textClass: 'text-watch' },
  blind: { label: 'Blind', badgeClass: 'bg-risk/15 text-risk border-risk/30', textClass: 'text-risk' },
  none: { label: 'No data', badgeClass: 'bg-missed/15 text-missed border-missed/30', textClass: 'text-missed' },
};

export function summarizeStatus(state: State, assessment: Assessment): string {
  const headline = assessment.reasons[0] ?? 'Monitoring live telemetry.';
  switch (state) {
    case 'SAFE':
      return `Your connection looks safe. ${headline}.`;
    case 'WATCH':
      return `Keep an eye on this transfer. ${headline}.`;
    case 'AT_RISK':
      return `Your connection is at risk. ${headline}.`;
    case 'LIKELY_MISSED':
      return `You are likely to miss this connection. ${headline}.`;
    case 'MISSED':
      return 'Train 2 has already departed before Train 1 could connect.';
    case 'BROKEN':
      return `Connection broken: ${headline}.`;
    case 'DONE':
      return 'Connection feasible and Train 2 has departed.';
  }
}
