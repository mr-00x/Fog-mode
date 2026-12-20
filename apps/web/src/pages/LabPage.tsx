import * as React from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { assess, DEFAULT_PARAMS, istToEpoch, type Leg } from '@fog/core';
import { FogTimeline } from '../components/FogTimeline';
import { FreshnessChips } from '../components/FreshnessChips';
import { ReasonsList } from '../components/ReasonsList';
import { StatusHero } from '../components/StatusHero';
import { Button, Card, Slider } from '../components/ui';

const BASE_NOW = istToEpoch('2026-12-17', '17:20');
const SCHED_A = istToEpoch('2026-12-17', '18:00');

export default function LabPage() {
  const [delayMin, setDelayMin] = React.useState(15);
  const [staleMin, setStaleMin] = React.useState(2);
  const [fog, setFog] = React.useState(1.4);
  const [transferMin, setTransferMin] = React.useState(10);
  const [gapMin, setGapMin] = React.useState(35);

  const schedB = SCHED_A + gapMin * 60_000;
  const legA: Leg = {
    scheduled: SCHED_A,
    delayMin,
    observedAt: BASE_NOW - staleMin * 60_000,
  };
  const legB: Leg = {
    scheduled: schedB,
    delayMin: 0,
    observedAt: BASE_NOW - 2 * 60_000,
  };

  const assessment = assess(legA, legB, transferMin, BASE_NOW, { ...DEFAULT_PARAMS, fog });

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-text flex items-center gap-2.5">
          <SlidersHorizontal className="h-6 w-6 text-accent" aria-hidden="true" />
          Scenario Lab
        </h1>
        <p className="text-sm text-muted max-w-2xl">
          Explore connection risk offline. Adjust the
          data-age slider to see how older reports widen uncertainty around your transfer.
        </p>
      </div>

      {/* Quick comparison presets */}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            setDelayMin(15);
            setStaleMin(2);
            setFog(1.4);
            setTransferMin(10);
            setGapMin(35);
          }}
        >
          1. Fresh feed (15m late, 2m old)
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            setDelayMin(15);
            setStaleMin(45);
            setFog(1.4);
            setTransferMin(10);
            setGapMin(35);
          }}
        >
          2. Blind feed (15m late, 45m old)
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            setDelayMin(26);
            setStaleMin(28);
            setFog(1.6);
            setTransferMin(10);
            setGapMin(35);
          }}
        >
          3. Dense fog crunch
        </Button>
      </div>

      <StatusHero state={assessment.raw} assessment={assessment} simNow={BASE_NOW} trainA="12420" trainB="22434" station="CNB" />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <Card className="p-5 space-y-4 lg:col-span-5">
          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="font-medium text-muted">Train 1 delay</span>
              <span className="font-semibold text-text tabular-nums">{delayMin} min</span>
            </div>
            <Slider min={-10} max={60} step={1} aria-label="Train 1 delay" value={[delayMin]} onValueChange={([v]) => setDelayMin(v)} />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="font-medium text-muted">Train 1 data age (staleness)</span>
              <span className="font-semibold text-text tabular-nums">{staleMin} min</span>
            </div>
            <Slider min={0} max={90} step={1} aria-label="Train 1 data age" value={[staleMin]} onValueChange={([v]) => setStaleMin(v)} />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="font-medium text-muted">Fog density multiplier</span>
              <span className="font-semibold text-text tabular-nums">{fog.toFixed(1)}×</span>
            </div>
            <Slider min={0.5} max={2.0} step={0.1} aria-label="Fog density multiplier" value={[fog]} onValueChange={([v]) => setFog(v)} />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="font-medium text-muted">Transfer buffer needed</span>
              <span className="font-semibold text-text tabular-nums">{transferMin} min</span>
            </div>
            <Slider min={3} max={45} step={1} aria-label="Transfer buffer needed" value={[transferMin]} onValueChange={([v]) => setTransferMin(v)} />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="font-medium text-muted">Scheduled connection gap</span>
              <span className="font-semibold text-text tabular-nums">{gapMin} min</span>
            </div>
            <Slider min={15} max={90} step={5} aria-label="Scheduled connection gap" value={[gapMin]} onValueChange={([v]) => setGapMin(v)} />
          </div>
        </Card>

        <div className="space-y-4 lg:col-span-7">
          <FogTimeline assessment={assessment} state={assessment.raw} transferMin={transferMin} simNow={BASE_NOW} />
          <FreshnessChips assessment={assessment} />
          <ReasonsList reasons={assessment.reasons} />
        </div>
      </div>
    </div>
  );
}
