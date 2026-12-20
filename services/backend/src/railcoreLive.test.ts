import { describe, expect, it } from 'vitest';
import { fetchRailCoreLive, railCoreToObservation, type RCLive } from './provider/railcoreLive';

// Synthetic fixture in RailCore's documented shape (not real data).
function run(over: Partial<RCLive> = {}): RCLive {
  return {
    train_number: '12004',
    train_name: 'Test Shatabdi',
    journey_date: '2026-12-20',
    status: 'RUNNING',
    current_station_code: 'BDN',
    delay_minutes: 3,
    last_reported_at: '2026-12-20T09:23:47.000+05:30',
    cancellation: { status: 'NOT_CANCELLED', fully_cancelled: false, message: 'No cancellation reported for this run' },
    freshness: { state: 'fresh', age_seconds: 1 },
    stations: [
      { sequence: 1, station_code: 'NDLS', is_stopping: true, stop_type: 'ORIGIN', scheduled_departure: '2026-12-20T06:10:00.000+05:30', etd: '2026-12-20T06:14:55.000+05:30', delay_departure_minutes: 5, timing_basis: 'estimated' },
      { sequence: 39, station_code: 'TDL', is_stopping: true, scheduled_arrival: '2026-12-20T08:45:00.000+05:30', scheduled_departure: '2026-12-20T08:47:00.000+05:30', eta: '2026-12-20T08:44:08.000+05:30', etd: '2026-12-20T08:50:04.000+05:30', actual_arrival: '2026-12-20T08:44:08.000+05:30', actual_departure: '2026-12-20T08:50:04.000+05:30', delay_arrival_minutes: 0, delay_departure_minutes: 3, timing_basis: 'reported' },
      { sequence: 44, station_code: 'KAA', is_stopping: false, delay_departure_minutes: 2, timing_basis: 'estimated' },
      { sequence: 70, station_code: 'CNB', is_stopping: true, scheduled_arrival: '2026-12-20T11:23:00.000+05:30', scheduled_departure: '2026-12-20T11:28:00.000+05:30', eta: '2026-12-20T11:09:43.726+05:30', etd: '2026-12-20T11:28:00.000+05:30', delay_arrival_minutes: -13, delay_departure_minutes: 0, timing_basis: 'predicted' },
      { sequence: 83, station_code: 'LJN', is_stopping: true, stop_type: 'DESTINATION', scheduled_arrival: '2026-12-20T12:40:00.000+05:30', timing_basis: 'predicted' },
    ],
    ...over,
  };
}

describe('railCoreToObservation', () => {
  it("uses the live feed's report, not RailCore's forecast", () => {
    const r = railCoreToObservation(run(), 'cnb', 'arrival');
    expect(r.provider).toBe('railcore');
    expect(r.observation).toEqual({ delayMin: 3, observedAt: Date.parse('2026-12-20T09:23:47+05:30') });
    expect(r.reportKind).toBe('feed');
    expect(r.reportStation).toBe('BDN');
    expect(r.scheduledAt).toBe(Date.parse('2026-12-20T11:23:00+05:30'));
    expect(r.providerForecast?.delayMin).toBe(-13); // shown, never fed to the engine
    expect(r.stations.map((s) => s.station)).toEqual(['NDLS', 'TDL', 'CNB']); // halts only, up to the transfer
    expect(r.stations[1].kind).toBe('observed');
  });

  it('falls back to the last reported station when the feed has no report time', () => {
    const r = railCoreToObservation(run({ last_reported_at: undefined }), 'CNB', 'arrival');
    expect(r.observation).toEqual({ delayMin: 3, observedAt: Date.parse('2026-12-20T08:50:04+05:30') });
    expect(r.reportKind).toBe('station');
  });

  it('a train that has not started has no report', () => {
    const base = run({ status: 'NOT_STARTED', last_reported_at: undefined, delay_minutes: 0 });
    base.stations = base.stations.map((s) => ({ ...s, timing_basis: 'scheduled' as const }));
    expect(railCoreToObservation(base, 'CNB', 'departure').observation).toEqual({});
  });

  it('a reported time at the transfer station becomes actual', () => {
    const base = run();
    base.stations[3] = { ...base.stations[3], timing_basis: 'reported', actual_arrival: '2026-12-20T11:20:00.000+05:30', actual_departure: '2026-12-20T11:29:00.000+05:30' };
    expect(railCoreToObservation(base, 'CNB', 'arrival').observation.actual).toBe(Date.parse('2026-12-20T11:20:00+05:30'));
    expect(railCoreToObservation(base, 'CNB', 'departure').observation.actual).toBe(Date.parse('2026-12-20T11:29:00+05:30'));
  });

  it('whole-run cancellation', () => {
    const r = railCoreToObservation(run({ status: 'CANCELLED', cancellation: { status: 'CANCELLED', fully_cancelled: true, message: 'x' } }), 'CNB', 'arrival');
    expect(r.observation.disruption).toBe('CANCELLED');
  });

  it('part cancellation to the end of the route: terminated short; outside the section: no effect', () => {
    const cut = { status: 'PARTIALLY_CANCELLED' as const, message: 'TDL to LJN does not run', from_station_code: 'TDL', to_station_code: 'LJN' };
    expect(railCoreToObservation(run({ cancellation: cut }), 'CNB', 'arrival').observation.disruption).toBe('TERMINATED_SHORT');
    const early = { ...cut, from_station_code: 'NDLS', to_station_code: 'TDL' };
    expect(railCoreToObservation(run({ cancellation: early }), 'CNB', 'arrival').observation.disruption).toBeUndefined();
  });

  it('section ending at the transfer station: feeder cannot arrive there, onward train can still leave', () => {
    const cut = { status: 'PARTIALLY_CANCELLED' as const, message: 'TDL to CNB does not run', from_station_code: 'TDL', to_station_code: 'CNB' };
    expect(railCoreToObservation(run({ cancellation: cut }), 'CNB', 'arrival').observation.disruption).toBe('SKIPS_STATION');
    expect(railCoreToObservation(run({ cancellation: cut }), 'CNB', 'departure').observation.disruption).toBeUndefined();
  });

  it('station not on the route: error, unless the run is diverted', () => {
    expect(() => railCoreToObservation(run(), 'BSB', 'arrival')).toThrow(/not on train/);
    expect(railCoreToObservation(run({ status: 'DIVERTED' }), 'BSB', 'arrival').observation.disruption).toBe('SKIPS_STATION');
  });
});

describe('fetchRailCoreLive', () => {
  it('sends the key header and date, and reads the quota headers', async () => {
    let seen: { url: string; key: string | null } | undefined;
    const fake = (async (url: string, init?: RequestInit) => {
      seen = { url, key: new Headers(init?.headers).get('x-railcore-key') };
      return new Response(JSON.stringify({ success: true, data: run() }), {
        status: 200,
        headers: { 'x-railcore-credits-remaining': '498', 'x-railcore-ratelimit-day-remaining': '98', 'x-railcore-ratelimit-remaining': '59' },
      });
    }) as typeof fetch;
    const r = await fetchRailCoreLive('12004', 'k', '2026-12-20', fake);
    expect(seen).toEqual({ url: 'https://ir.railcore.tech/v1/trains/12004/live?date=2026-12-20', key: 'k' });
    expect(r.quota).toEqual({ monthRemaining: 498, dayRemaining: 98, minuteRemaining: 59 });
  });

  it('throws with the status and error code', async () => {
    const fake = (async () => new Response(JSON.stringify({ success: false, error: { code: 'SIGNATURE_INVALID', message: 'sign it' } }), { status: 401 })) as typeof fetch;
    await expect(fetchRailCoreLive('12004', 'k', undefined, fake)).rejects.toMatchObject({ status: 401, message: expect.stringContaining('SIGNATURE_INVALID') });
  });

  it('rejects a bad date before calling', async () => {
    await expect(fetchRailCoreLive('12004', 'k', '20-12-2026')).rejects.toThrow(/Bad date/);
  });
});
