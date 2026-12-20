/**
 * The home directory, fetched once from main at load and cached for
 * synchronous path shortening.
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */

let _homeDir = '';
let _homePrefix = '';
// Fetch home dir async on load, cache for sync access
window.electronAPI?.getHomeDir?.().then((dir: string) => {
  _homeDir = dir || '';
  _homePrefix = _homeDir ? _homeDir + '/' : '';
});
export const getHomeDir = (): string => _homeDir;

/** Replace /Users/<user>/ with ~/ for display */
export const shortenPath = (p: string): string => {
  const home = getHomeDir();
  if (!home) return p;
  if (p === home) return '~';
  const prefix = _homePrefix;
  return p?.startsWith(prefix) ? '~/' + p.slice(prefix.length) : p;
};
