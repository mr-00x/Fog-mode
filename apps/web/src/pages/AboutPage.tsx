import { Cloud, Cpu, Database, MailCheck } from 'lucide-react';
import { Card } from '../components/ui';

export default function AboutPage() {
  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-text">How Fog Mode works</h1>
        <p className="text-sm text-muted max-w-2xl">
          Built on AWS serverless primitives in <code className="text-text">ap-south-1</code> with a pure,
          deterministic TypeScript risk engine shared between Lambda and the browser.
        </p>
      </div>

      {/* Architecture diagram */}
      <Card className="p-5 space-y-3">
        <h2 className="text-sm font-semibold text-text">AWS Architecture</h2>
        <svg viewBox="0 0 720 210" className="w-full h-auto" role="img" aria-label="Fog Mode AWS Architecture">
          <rect x="14" y="55" width="128" height="72" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--accent))" strokeWidth="1.5" />
          <text x="78" y="86" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">React SPA</text>
          <text x="78" y="106" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">Amplify Hosting</text>

          <line x1="142" y1="91" x2="186" y2="91" stroke="hsl(var(--muted))" strokeWidth="1.5" />

          <rect x="186" y="55" width="132" height="72" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--border))" strokeWidth="1.5" />
          <text x="252" y="86" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">HTTP API</text>
          <text x="252" y="106" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">API Gateway v2</text>

          <line x1="318" y1="91" x2="362" y2="91" stroke="hsl(var(--muted))" strokeWidth="1.5" />

          <rect x="362" y="32" width="140" height="54" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--safe))" strokeWidth="1.5" />
          <text x="432" y="56" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">Lambda api</text>
          <text x="432" y="72" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">Node 22 · arm64</text>

          <rect x="362" y="114" width="140" height="54" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--watch))" strokeWidth="1.5" />
          <text x="432" y="138" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">Lambda checker</text>
          <text x="432" y="154" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">1-min EventBridge</text>

          <line x1="502" y1="59" x2="554" y2="59" stroke="hsl(var(--muted))" strokeWidth="1.5" />
          <line x1="502" y1="141" x2="554" y2="75" stroke="hsl(var(--muted))" strokeWidth="1.5" />
          <line x1="502" y1="141" x2="554" y2="148" stroke="hsl(var(--muted))" strokeWidth="1.5" />

          <rect x="554" y="28" width="150" height="62" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--border))" strokeWidth="1.5" />
          <text x="629" y="55" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">DynamoDB FogTable</text>
          <text x="629" y="73" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">GSI1 ACTIVE · TTL 7d</text>

          <rect x="554" y="118" width="150" height="62" rx="12" fill="hsl(var(--bg))" stroke="hsl(var(--risk))" strokeWidth="1.5" />
          <text x="629" y="145" textAnchor="middle" fill="hsl(var(--text))" fontSize="12" fontWeight="600">SNS AlertTopic</text>
          <text x="629" y="163" textAnchor="middle" fill="hsl(var(--muted))" fontSize="10">Per-trip filterPolicy</text>
        </svg>
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card className="p-5 space-y-2">
          <h3 className="text-sm font-semibold text-text flex items-center gap-2">
            <Cpu className="h-4 w-4 text-accent" aria-hidden="true" />
            The probability & staleness model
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
            Hysteresis & one calm alert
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
            delays are independent conditional on the shared fog multiplier. Historical delay calibration is planned as
            next work.
          </p>
        </Card>
      </div>
    </div>
  );
}
