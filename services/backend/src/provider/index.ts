import { liveProvider } from './live';
import { simProvider } from './sim';
import type { TrainProvider } from './types';

export * from './types';
export * from './sim';
export * from './live';
export * from './railcore';
export * from './railcoreBoard';

export function getProvider(): TrainProvider {
  const mode = process.env.FOG_PROVIDER ?? process.env.TRAIN_PROVIDER ?? 'sim';
  return mode === 'live' ? liveProvider : simProvider;
}
