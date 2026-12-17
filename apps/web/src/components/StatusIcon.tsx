import {
  AlertCircle,
  AlertOctagon,
  AlertTriangle,
  Ban,
  CheckCircle2,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { State } from '@fog/core';

export function StatusIcon({ state, className = 'h-5 w-5' }: { state: State; className?: string }) {
  switch (state) {
    case 'SAFE':
      return <ShieldCheck className={className} aria-hidden="true" />;
    case 'WATCH':
      return <AlertCircle className={className} aria-hidden="true" />;
    case 'AT_RISK':
      return <AlertTriangle className={className} aria-hidden="true" />;
    case 'LIKELY_MISSED':
      return <AlertOctagon className={className} aria-hidden="true" />;
    case 'MISSED':
      return <XCircle className={className} aria-hidden="true" />;
    case 'BROKEN':
      return <Ban className={className} aria-hidden="true" />;
    case 'DONE':
      return <CheckCircle2 className={className} aria-hidden="true" />;
  }
}
