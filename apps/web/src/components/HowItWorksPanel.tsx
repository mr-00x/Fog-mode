import { useQuery } from '@tanstack/react-query';
import { Cloud, Cpu, Database, MailCheck } from 'lucide-react';
import type { FogRuntime } from '@fog/core';
import { fetchMeta } from '../lib/api';
import { Badge, Card } from './ui';

interface ServiceRow {
  service: string;
  role: string;
  localStatus: string;
  awsStatus: string;
}

const SERVICES: ServiceRow[] = [
  {
    service: 'API Gateway (HTTP API v2)',
    role: 'Exposes REST routes (/trips, /trips/{id}, /meta) with CORS and rate/burst throttling.',
    localStatus: 'Emulated locally (SAM CLI)',
    awsStatus: 'Live AWS (ap-south-1)',
  },
  {
    service: 'AWS Lambda (api & checker)',
    role: 'Runs trip API handlers and 1-minute risk evaluations using @fog/core.',
    localStatus: 'Emulated locally (SAM CLI / Node)',
    awsStatus: 'Live AWS (Node 22 arm64)',
  },
  {
    service: 'Amazon DynamoDB (FogTable)',
    role: 'Single-table store (GSI1 ACTIVE index, optimistic version lock, 7-day TTL).',
    localStatus: 'Emulated locally (LocalStack)',
    awsStatus: 'Live AWS (On-demand)',
  },
  {
    service: 'Amazon EventBridge',
    role: 'Schedules checker ticks every 1 minute (and api warm-up every 5 minutes in AWS).',
    localStatus: 'Rule in LocalStack · loop invokes checker',
    awsStatus: 'Live AWS (rate(1 minute))',
  },
  {
    service: 'Amazon SNS (AlertTopic)',
    role: 'Optional per-trip email alerts when risk worsens; in-app alerts are always primary.',
    localStatus: 'Emulated locally (LocalStack)',
    awsStatus: 'Live AWS (Email filterPolicy)',
  },
  {
    service: 'AWS Amplify Hosting',
    role: 'Production static SPA hosting target for the locally built Vite bundle.',
    localStatus: 'Production hosting target (Vite dev locally)',
    awsStatus: 'Live AWS (Static SPA)',
  },
];

export function HowItWorksPanel({ runtime: runtimeProp }: { runtime?: FogRuntime }) {
  const { data: meta } = useQuery({
    queryKey: ['meta'],
    queryFn: fetchMeta,
    staleTime: 60_000,
    enabled: runtimeProp === undefined,
  });

  const runtime: FogRuntime = runtimeProp ?? meta?.runtime ?? 'aws';
  const isLocal = runtime === 'local';

  return (
    <div className="space-y-4">
      <Card className="p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-text">AWS Architecture</h2>
          <Badge className={isLocal ? 'border-watch/40 bg-watch/15 text-watch' : 'border-safe/40 bg-safe/15 text-safe'}>
            {isLocal ? 'Local AWS emulation · SAM CLI + LocalStack' : 'Running on AWS (ap-south-1)'}
          </Badge>
        </div>
        <svg viewBox="0 0 740 230" className="w-full h-auto" role="img" aria-label="Fog Mode AWS Architecture">
          <rect x="12" y="64" width="132" height="76" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--accent))" strokeWidth="1.5" />
          <text x="78" y="96" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">React SPA</text>
          <text x="78" y="116" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">Amplify Hosting</text>
          <text x="78" y="130" textAnchor="middle" fill="hsl(var(--muted))" fontSize="9">(prod target)</text>

          <line x1="144" y1="102" x2="188" y2="102" stroke="hsl(var(--muted))" strokeWidth="1.5" />

          <rect x="188" y="64" width="134" height="76" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--border))" strokeWidth="1.5" />
          <text x="255" y="96" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">API Gateway</text>
          <text x="255" y="116" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">HTTP API v2</text>

          <line x1="322" y1="102" x2="366" y2="62" stroke="hsl(var(--muted))" strokeWidth="1.5" />

          <rect x="366" y="28" width="152" height="58" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--safe))" strokeWidth="1.5" />
          <text x="442" y="53" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">Lambda · api</text>
          <text x="442" y="71" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">Node 22 · arm64</text>

          <rect x="366" y="102" width="152" height="58" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--watch))" strokeWidth="1.5" />
          <text x="442" y="127" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">Lambda · checker</text>
          <text x="442" y="145" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">@fog/core engine</text>

          <rect x="188" y="168" width="134" height="48" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--watch))" strokeWidth="1.5" strokeDasharray={isLocal ? '4 3' : undefined} />
          <text x="255" y="190" textAnchor="middle" fill="hsl(var(--text))" fontSize="11.5" fontWeight="600">EventBridge</text>
          <text x="255" y="206" textAnchor="middle" fill="hsl(var(--muted))" fontSize="9.5">rate(1 minute)</text>

          <line x1="322" y1="192" x2="366" y2="140" stroke="hsl(var(--muted))" strokeWidth="1.5" />

          <line x1="518" y1="57" x2="566" y2="57" stroke="hsl(var(--muted))" strokeWidth="1.5" />
          <line x1="518" y1="131" x2="566" y2="75" stroke="hsl(var(--muted))" strokeWidth="1.5" />
          <line x1="518" y1="131" x2="566" y2="152" stroke="hsl(var(--muted))" strokeWidth="1.5" />

          <rect x="566" y="26" width="160" height="64" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--border))" strokeWidth="1.5" />
          <text x="646" y="54" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">DynamoDB FogTable</text>
          <text x="646" y="72" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">GSI1 ACTIVE · TTL 7d</text>

          <rect x="566" y="122" width="160" height="64" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--risk))" strokeWidth="1.5" />
          <text x="646" y="150" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">SNS AlertTopic</text>
          <text x="646" y="168" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">Email notifications</text>
        </svg>
      </Card>

      <Card className="p-5 space-y-3">
        <h2 className="text-sm font-semibold text-text">AWS services &amp; runtime status</h2>
        <div className="divide-y divide-[hsl(var(--border))]">
          {SERVICES.map((item) => (
            <div key={item.service} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-text">{item.service}</div>
                <div className="text-xs text-muted">{item.role}</div>
              </div>
              <Badge
                className={`shrink-0 self-start sm:self-center ${
                  isLocal ? 'border-watch/35 bg-watch/10 text-watch' : 'border-safe/35 bg-safe/10 text-safe'
                }`}
              >
                {isLocal ? item.localStatus : item.awsStatus}
              </Badge>
            </div>
          ))}
        </div>
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card className="p-5 space-y-2">
          <h3 className="text-sm font-semibold text-text flex items-center gap-2">
            <Cpu className="h-4 w-4 text-accent" aria-hidden="true" />
            The probability &amp; staleness model
          </h3>
          <p className="text-xs text-muted leading-relaxed">
            Each train&apos;s arrival or departure is modeled as a Normal distribution around its last observed delay plus
            small fog drift over remaining distance. Uncertainty (<code className="text-text">σ</code>) grows with the
            square root of update staleness and distance left to run, scaled by the fog multiplier.
          </p>
        </Card>

        <Card className="p-5 space-y-2">
          <h3 className="text-sm font-semibold text-text flex items-center gap-2">
            <MailCheck className="h-4 w-4 text-safe" aria-hidden="true" />
            Hysteresis &amp; one calm alert
          </h3>
          <p className="text-xs text-muted leading-relaxed">
            Worsening updates state immediately and notifies once. Recovering requires crossing the threshold plus a
            5% margin for two consecutive checks—so patchy feeds never flap between SAFE and WATCH.
          </p>
        </Card>

        <Card className="p-5 space-y-2">
          <h3 className="text-sm font-semibold text-text flex items-center gap-2">
            <Database className="h-4 w-4 text-watch" aria-hidden="true" />
            What is simulated
          </h3>
          <p className="text-xs text-muted leading-relaxed">
            The default data provider is a deterministic simulator with five scenarios and a sample fog-belt corridor
            timetable. A <code className="text-text">TrainProvider</code> interface separates telemetry from the core
            risk engine so a live feed can plug in without changing risk math.
          </p>
        </Card>

        <Card className="p-5 space-y-2">
          <h3 className="text-sm font-semibold text-text flex items-center gap-2">
            <Cloud className="h-4 w-4 text-risk" aria-hidden="true" />
            Known limitations
          </h3>
          <p className="text-xs text-muted leading-relaxed">
            Parameters in <code className="text-text">DEFAULT_PARAMS</code> are uncalibrated and assume the two trains&apos;
            delays are independent conditional on the shared fog multiplier. In local mode, the 1-minute EventBridge
            scheduler is simulated by <code className="text-text">checker-loop.ts</code>.
          </p>
        </Card>
      </div>
    </div>
  );
}
