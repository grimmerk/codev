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
 * Per session id: its name, '' when nobody chose one, and which process says
 * so. With Claude Code's own word on what the session does (`busy`, `idle`,
 * `waiting`, …) and since when, where that can be relied on: for the room.
 */
export type SessionNames = Record<string, { name: string; startedAt: number; status?: string; statusAt?: number }>;

/**
 * Two processes can hold one session (a resumed copy), and a process that
 * died leaves its file: the newest process speaks.
 */
export const registeredNames = (
  registrations: readonly { sessionId: string; name: string; nameDerived?: true; startedAt: number; status?: string; statusUpdatedAt?: number }[],
): SessionNames => {
  const names: SessionNames = {};
  for (const r of registrations) {
    if (names[r.sessionId]?.startedAt >= r.startedAt) continue;
    names[r.sessionId] = {
      name: r.nameDerived ? '' : r.name,
      startedAt: r.startedAt,
      ...(r.status && r.statusUpdatedAt ? { status: r.status, statusAt: r.statusUpdatedAt } : {}),
    };
  }
  return names;
};

/**
 * The names that changed between two reads. Only a change counts, and only
 * by the same process: a name that merely differs from the transcript's
 * title, or an older process that speaks again, may be the stale one of the
 * two. Null when nothing did.
 */
export const changedNames = (before: SessionNames | null, now: SessionNames): Record<string, string> | null => {
  if (!before) return null;
  const changed = Object.entries(now).filter(
    ([id, n]) => n.name && before[id]?.startedAt === n.startedAt && before[id].name !== n.name,
  );
  return changed.length ? Object.fromEntries(changed.map(([id, n]) => [id, n.name])) : null;
};
