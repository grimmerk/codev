/** For the windows: one more use of a feature (feature-use.ts). Does nothing unless the setting is on. */
import type { Feature } from './feature-use';

export const countUse = (name: Feature): void => window.electronAPI?.countUse?.(name);
