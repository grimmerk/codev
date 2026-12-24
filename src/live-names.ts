/**
 * A `/rename` while the Sessions tab is on screen.
 *
 * Titles come from the transcripts and are read when the list is refreshed,
 * which takes a focus of the window. A window that stays visible beside the
 * terminal kept the old name until then. Claude Code also writes the name in
 * the session's registration (`sessions/<pid>.json`), a file of a few hundred
 * bytes, so while the tab is on screen those are read every few seconds.
 *
 * Pure (no Electron, no React), so it runs under vitest.
 */
export const LIVE_NAMES_INTERVAL_MS = 3000;

/**
 * The name per session id, '' when nobody chose one. Two processes can hold
 * one session (a resumed copy), and a process that died leaves its file: the
 * newest process wins, by a time that does not change while it runs.
 */
export const registeredNames = (
  registrations: readonly { sessionId: string; name: string; nameDerived?: true; startedAt: number }[],
): Record<string, string> => {
  const newest = new Map<string, { name: string; startedAt: number }>();
  for (const r of registrations) {
    const had = newest.get(r.sessionId);
    if (had && had.startedAt >= r.startedAt) continue;
    newest.set(r.sessionId, { name: r.nameDerived ? '' : r.name, startedAt: r.startedAt });
  }
  return Object.fromEntries([...newest].map(([id, r]) => [id, r.name]));
};

/**
 * The names that changed between two reads. Only a change counts: a file that
 * merely differs from the transcript's title may be the stale one of the two.
 * Null when nothing did.
 */
export const changedNames = (
  before: Record<string, string> | null,
  now: Record<string, string>,
): Record<string, string> | null => {
  if (!before) return null;
  const changed = Object.entries(now).filter(([id, name]) => name && id in before && before[id] !== name);
  return changed.length ? Object.fromEntries(changed) : null;
};
