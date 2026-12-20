import * as React from 'react';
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
      <Card className="p-5 sm:p-6 space-y-4">
      <div className="space-y-1.5">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-text">Scenario Lab</h1>
        <p className="text-[15px] text-muted max-w-2xl leading-relaxed">
          Runs the risk engine in your browser, no server needed. Keep the delay fixed and push the report age up: the
          delay estimate stays the same, but the uncertainty widens and the chance of making the change falls.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted mr-1">Try:</span>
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
          15 min late, report 2 min old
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
          15 min late, report 45 min old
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
          Dense fog, 26 min late
        </Button>
      </div>
      </Card>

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
