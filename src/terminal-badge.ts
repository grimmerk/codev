// The terminal badge on a running session's row (GHOSTTY, ITERM2, VSCODE …).
//
// When every running row on screen is in the same terminal the badge repeats
// one word down the list and tells the reader nothing; it was the noisiest
// thing on the row (docs/ui-ux-review-2026-12.md, F15 / P4). Whether a row is
// running is already shown by its status dot, so hiding the badge loses no
// state — only a word that is the same everywhere.

/** The badge a row would carry: the terminal of a running, non-Desktop session. */
export const terminalBadgeOf = (
  session: { isActive?: boolean; entrypoint?: string },
  terminal: string | undefined,
): string | null =>
  session.isActive && session.entrypoint !== 'claude-desktop' && terminal && terminal !== 'unknown'
    ? terminal
    : null;

/** True when the rows on screen name more than one terminal. */
export const terminalsDiffer = (badges: Iterable<string | null>): boolean => {
  const seen = new Set<string>();
  for (const b of badges) if (b) seen.add(b.toLowerCase());
  return seen.size > 1;
};

/**
 * Whether one row shows its badge: always when the terminals on screen
 * differ, and otherwise only when the search matched the badge itself, so a
 * search for `ghostty` still shows why each row is there.
 */
export const showTerminalBadge = (
  badge: string | null,
  differ: boolean,
  searchWordsLower: readonly string[],
): boolean => {
  if (!badge) return false;
  if (differ) return true;
  const b = badge.toLowerCase();
  return searchWordsLower.some((w) => w && b.includes(w));
};
