import { Info } from 'lucide-react';
import { Card } from './ui';

export function ReasonsList({ reasons }: { reasons: string[] }) {
  return (
    <Card className="rounded-none border-x-0 border-b-0 bg-transparent p-4 sm:p-5">
      <h2 className="text-sm font-semibold text-text mb-2.5 flex items-center gap-2">
        <Info className="h-4 w-4 text-accent" aria-hidden="true" />
        Why the engine says this
      </h2>
      {reasons.length === 0 ? (
        <p className="text-sm text-muted">No diagnostic reasons recorded yet.</p>
      ) : (
        <ul className="space-y-1.5 text-sm text-text/90">
          {reasons.map((r, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span className="mt-2 h-1.5 w-1.5 rounded-full bg-accent shrink-0" aria-hidden="true" />
              <span>{r}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
