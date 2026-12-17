/**
 * Which session a terminal tab belongs to, by its title: the tab title
 * carries the session's `/rename` title, so pick the session whose title the
 * tab title contains. Used by `⌃⌘I` (`foreground-session.ts`) when the tab
 * has no tty to match on.
 *
 * Written for detection's same-directory cross-reference (removed once every
 * live session got its own row from its registration, #149), as one rule for
 * every terminal in place of four copies of a loop that took the FIRST title
 * the tab contained, from every transcript in the directory. Two defects
 * followed:
 * a title that is a substring of another (`Fix` inside `Fix backend`) could
 * claim the tab, and a session with no row in the list (absent from history)
 * could claim it. So: only the queued candidates, and the LONGEST matching
 * title, which is the most specific one.
 */
export const pickSessionByTabTitle = (
  tabTitle: string,
  candidateIds: readonly string[],
  titles: ReadonlyMap<string, string>,
  isTaken: (sessionId: string) => boolean,
): string | undefined => {
  let best: { id: string; length: number } | undefined;
  for (const id of candidateIds) {
    const title = titles.get(id);
    if (!title || isTaken(id) || !tabTitle.includes(title)) continue;
    if (!best || title.length > best.length) best = { id, length: title.length };
  }
  return best?.id;
};
