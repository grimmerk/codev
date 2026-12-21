/**
 * Titles that more than one live row on screen shares.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-phase2.ts (docs/refactor-split-plan.md,
 * phase 2). The statements inside the function are unchanged; they read
 * what they used to close over from `ctx`, which the component builds from
 * the same render.
 */
import type { ListViewSession } from '../session-list-view';

/** What the check reads from SwitcherApp: this render's rows and titles. */
export interface TitleDupesContext {
  displayedSessions: ListViewSession[];
  customTitles: Record<string, string>;
}

export const liveTitleDupesOf = (ctx: TitleDupesContext) => {
  const { displayedSessions, customTitles } = ctx;

  // Live rows that share a title (typically /branch siblings, issue #142 C0)
  // get a tty tag so they can be told apart on screen; the tty is also what
  // the switch now matches on, so the tag names the thing the click uses.
  const liveTitleDupes = (() => {
    const seen = new Map<string, number>();
    for (const s of displayedSessions) {
      if (!s.isActive) continue;
      const t = customTitles[s.sessionId] || s.__listMember?.title;
      if (t) seen.set(t, (seen.get(t) ?? 0) + 1);
    }
    return new Set([...seen].filter(([, n]) => n > 1).map(([t]) => t));
  })();
  return liveTitleDupes;
};
