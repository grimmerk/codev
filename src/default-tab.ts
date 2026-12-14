/**
 * Settings → General → Default Tab: the tab the switcher opens on.
 *
 * Sessions when nothing is stored — a fresh install, or a user who never
 * picked one. It used to be Projects; the Sessions tab is where the app is
 * used most now. A stored choice, Projects included, is kept as it is.
 *
 * One rule for every reader (main's `readDefaultTab`, the settings IPC, the
 * Settings popup, the renderer's first paint), so they cannot disagree.
 */
export type DefaultTab = 'projects' | 'sessions' | 'terminal';

export const FALLBACK_DEFAULT_TAB: DefaultTab = 'sessions';

/** A stored value as a tab; anything unknown or missing is the fallback. */
export const normalizeDefaultTab = (stored: unknown): DefaultTab =>
  stored === 'projects' || stored === 'sessions' || stored === 'terminal'
    ? stored
    : FALLBACK_DEFAULT_TAB;
