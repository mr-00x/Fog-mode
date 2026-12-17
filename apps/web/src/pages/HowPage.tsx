import { HowItWorksPanel } from '../components/HowItWorksPanel';

export default function HowPage() {
  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-text">How Fog Mode works</h1>
        <p className="text-sm text-muted max-w-2xl">
          Built on AWS serverless primitives with a pure, deterministic TypeScript risk engine shared between Lambda
          and the browser.
        </p>
      </div>
      <HowItWorksPanel />
    </div>
  );
}
