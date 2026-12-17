import { liveProvider } from './live';
import { simProvider } from './sim';
import type { TrainProvider } from './types';

export * from './types';
export * from './sim';
export * from './live';

export function getProvider(): TrainProvider {
  return process.env.TRAIN_PROVIDER === 'live' ? liveProvider : simProvider;
}
