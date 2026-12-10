/**
 * Pure helpers: formatting, naming, and small predicates with no React or
 * IPC state.
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */

/** A VS Code or Claude Desktop session: listed from its transcript, never from history.jsonl. */
export const isTranscriptOnlySession = (s: { entrypoint?: string }): boolean =>
  s.entrypoint === 'claude-vscode' || s.entrypoint === 'claude-desktop';

// When a switch was asked for, for main's switch timing log (switch-timing.ts):
// the wall clock, and this process's high-resolution clock as epoch ms so main
// can subtract its own. The stamp itself carries a time and a row count;
// which session it was, main already knows from the call's other arguments.
export const switchStamp = (via: 'enter' | 'click', rows: number) => ({
  wallMs: Date.now(),
  perfEpochMs: performance.timeOrigin + performance.now(),
  via,
  rows,
});

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Enhanced option label formatter - horizontal layout for higher information density */
/** Convert Electron accelerator to macOS symbol string (e.g. "Command+Control+R" → "⌃⌘R") */
export const acceleratorToSymbols = (acc: string): string =>
  acc
    .replace(/Command/g, '⌘')
    .replace(/Control/g, '⌃')
    .replace(/Alt/g, '⌥')
    .replace(/Shift/g, '⇧')
    .replace(/\+/g, '');

/** Format relative time for session display */
// Sessions carry epoch-ms numbers; the old `string` annotation only survived
// because every caller went through an `any` row. `new Date()` takes both.
export const formatRelativeTime = (timestamp: number | string): string => {
  if (!timestamp) return '';
  const diff = Date.now() - new Date(timestamp).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
};

/** `17d` / `2d13h` / `3h05m` / `12m` — how long a process has been up. */
export const formatUptime = (sec: number): string => {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d >= 3) return `${d}d`;
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}m`;
  return `${m}m`;
};

export const formatMb = (kb: number): string => {
  const mb = kb / 1024;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)}GB` : `${Math.round(mb)}MB`;
};

/**
 * Default name for a saved list: today's `MMDD`, the way the user names
 * them, and `MMDD-2`, `MMDD-3`… once that is taken. A name is a label, not
 * an identity (lists are keyed by a generated id), so duplicates are legal —
 * they are just not what a second save in one day usually means.
 */
export const nextListName = (existing: string[]): string => {
  const d = new Date();
  const base = `${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
};
