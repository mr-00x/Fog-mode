export interface VirtualClockAnchor {
  simStart: number;
  createdAt: number;
  simSpeed: number;
}

/** Compute simulated epoch ms from real wall-clock epoch ms. */
export function virtualNow(trip: VirtualClockAnchor, realNow: number): number {
  return trip.simStart + Math.max(0, realNow - trip.createdAt) * trip.simSpeed;
}
