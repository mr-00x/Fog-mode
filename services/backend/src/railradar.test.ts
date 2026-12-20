import { describe, expect, it } from 'vitest';
import { disruptionFor, fetchRailRadarLive, railRadarToObservation, type RRLive } from './provider/railradar';

// Synthetic fixture in RailRadar's documented shape (not real data).
function run(over: Partial<RRLive> = {}): RRLive {
  return {
    trainNumber: '12004',
    trainName: 'Test Shatabdi',
    startDate: '2026-12-20',
    lastUpdatedAt: '2026-12-20T08:53:20+05:30',
    status: 'running',
    isLive: true,
    trackingMode: 'real-time',
    delayMinutes: 2,
    currentLocation: { stationCode: 'TDL', status: 'departed', delayMinutes: 2 },
    exceptions: [],
    route: [
      { sequence: 1, stationCode: 'NDLS', isHalt: true, scheduledDeparture: '2026-12-20T06:10:00+05:30', actualDeparture: '2026-12-20T06:13:41+05:30', delayDeparture: 4, provenance: 'observed' },
      { sequence: 2, stationCode: 'XYZ', isHalt: false, scheduledDeparture: '2026-12-20T07:00:00+05:30' },
      { sequence: 37, stationCode: 'TDL', isHalt: true, scheduledArrival: '2026-12-20T08:45:00+05:30', scheduledDeparture: '2026-12-20T08:47:00+05:30', actualArrival: '2026-12-20T08:43:00+05:30', actualDeparture: '2026-12-20T08:49:00+05:30', delayArrival: -2, delayDeparture: 2, provenance: 'observed' },
      { sequence: 67, stationCode: 'CNB', isHalt: true, scheduledArrival: '2026-12-20T11:23:00+05:30', scheduledDeparture: '2026-12-20T11:28:00+05:30', actualArrival: '2026-12-20T11:31:00+05:30', actualDeparture: '2026-12-20T11:36:00+05:30', delayArrival: 8, delayDeparture: 8, provenance: 'predicted' },
      { sequence: 80, stationCode: 'LJN', isHalt: true, scheduledArrival: '2026-12-20T12:40:00+05:30' },
    ],
    ...over,
  };
}

describe('railRadarToObservation', () => {
  it('uses the real-time GPS report, not RailRadar forecasts', () => {
    const r = railRadarToObservation(run(), 'cnb', 'arrival');
    expect(r.observation).toEqual({ delayMin: 2, observedAt: Date.parse('2026-12-20T08:53:20+05:30') });
    expect(r.reportKind).toBe('gps');
    expect(r.reportStation).toBe('TDL');
    expect(r.providerForecast?.delayMin).toBe(8); // shown, never fed to the engine
    expect(r.stations.map((s) => s.station)).toEqual(['NDLS', 'TDL', 'CNB']); // halts up to the transfer only
    expect(r.readable.scheduledAtTransfer).toContain('11:23');
    expect(r.scheduledAt).toBe(Date.parse('2026-12-20T11:23:00+05:30'));
  });

  it('falls back to the last observed station when tracking is simulated', () => {
    const r = railRadarToObservation(run({ trackingMode: 'simulated' }), 'CNB', 'arrival');
    expect(r.observation).toEqual({ delayMin: 2, observedAt: Date.parse('2026-12-20T08:49:00+05:30') });
    expect(r.reportKind).toBe('station');
  });

  it('returns no report before the train has any observed times', () => {
    const base = run({ trackingMode: 'none', status: 'not-started', lastUpdatedAt: null });
    base.route = base.route.map((s) => ({ ...s, provenance: s.provenance === 'observed' ? 'predicted' : s.provenance }));
    const r = railRadarToObservation(base, 'CNB', 'departure');
    expect(r.observation).toEqual({});
    expect(r.reportKind).toBe('none');
  });

  it('sets actual from an observed time at the transfer station', () => {
    const base = run();
    base.route[3] = { ...base.route[3], provenance: 'observed' };
    expect(railRadarToObservation(base, 'CNB', 'arrival').observation.actual).toBe(Date.parse('2026-12-20T11:31:00+05:30'));
    expect(railRadarToObservation(base, 'CNB', 'departure').observation.actual).toBe(Date.parse('2026-12-20T11:36:00+05:30'));
  });

  it('rejects a station that is not on the route', () => {
    expect(() => railRadarToObservation(run(), 'BSB', 'arrival')).toThrow(/not on train/);
  });
});

describe('disruptionFor', () => {
  it('cancelled run', () => {
    expect(disruptionFor(run({ status: 'cancelled' }), 'CNB', 'arrival').disruption).toBe('CANCELLED');
    expect(disruptionFor(run({ exceptions: [{ type: 'CANCELLED', message: 'x' }] }), 'CNB', 'arrival').disruption).toBe('CANCELLED');
  });

  it('partial cancellation that ends before the transfer station', () => {
    const e = { type: 'PARTIALLY_CANCELLED' as const, message: 'ends at TDL', partiallyCancelled: { changeType: 'DESTINATION' as const, newStation: { code: 'TDL' } } };
    expect(disruptionFor(run({ exceptions: [e] }), 'CNB', 'arrival').disruption).toBe('TERMINATED_SHORT');
  });

  it('partial cancellation that ends after the transfer station does not matter', () => {
    const e = { type: 'PARTIALLY_CANCELLED' as const, message: 'ends at LJN', partiallyCancelled: { changeType: 'DESTINATION' as const, newStation: { code: 'LJN' } } };
    expect(disruptionFor(run({ exceptions: [e] }), 'CNB', 'arrival').disruption).toBeUndefined();
  });

  it('new destination at the transfer station: feeder still arrives, onward train cannot leave', () => {
    const e = { type: 'PARTIALLY_CANCELLED' as const, message: 'ends at CNB', partiallyCancelled: { changeType: 'DESTINATION' as const, newStation: { code: 'CNB' } } };
    expect(disruptionFor(run({ exceptions: [e] }), 'CNB', 'arrival').disruption).toBeUndefined();
    expect(disruptionFor(run({ exceptions: [e] }), 'CNB', 'departure').disruption).toBe('TERMINATED_SHORT');
  });

  it('diversion that skips the transfer station', () => {
    const e = { type: 'DIVERTED' as const, message: 'diverted', diverted: { cancelledStationCodes: ['CNB'] } };
    expect(disruptionFor(run({ exceptions: [e] }), 'CNB', 'arrival').disruption).toBe('SKIPS_STATION');
  });
});

describe('fetchRailRadarLive', () => {
  it('sends the key as a header and reads the quota headers', async () => {
    let seen: { url: string; key: string | null } | undefined;
    const fake = (async (url: string, init?: RequestInit) => {
      seen = { url, key: new Headers(init?.headers).get('x-api-key') };
      return new Response(JSON.stringify({ success: true, data: run() }), {
        status: 200,
        headers: { 'x-ratelimit-remaining-month': '498', 'x-ratelimit-remaining-min': '29' },
      });
    }) as typeof fetch;
    const r = await fetchRailRadarLive('12004', 'k', fake);
    expect(seen).toEqual({ url: 'https://api.railradar.in/v1/trains/12004/live', key: 'k' });
    expect(r.quota).toEqual({ monthRemaining: 498, minuteRemaining: 29 });
  });

  it('throws with the status on an API error', async () => {
    const fake = (async () => new Response(JSON.stringify({ success: false, error: 'API Key is required' }), { status: 401 })) as typeof fetch;
    await expect(fetchRailRadarLive('12004', '', fake)).rejects.toMatchObject({ status: 401 });
  });
});
