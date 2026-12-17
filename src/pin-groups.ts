/**
 * Pin groups (item 18): the naming rules, in one pure module both processes
 * import — the store (`session-marks.ts`, main) writes names through
 * `cleanGroupName`, and the Sessions tab (`session-list-view.ts`,
 * `switcher-ui.tsx`) and the search language (`session-search.ts`) compare
 * them through `groupKeyOf`. Kept free of `fs` so the renderer can import it.
 *
 * Why a group is a name on each pin and not a store of its own: see the
 * header of `session-marks.ts`.
 */

/** Longest group name kept; a sub-header is one line. */
export const GROUP_NAME_MAX = 60;

/**
 * The group a pin is shown under: its name trimmed, or null when it has none.
 * THE one definition of "same group" — display, rename, delete and search all
 * compare through it, so a hand-edited `" work "` is the group `work`
 * everywhere rather than a look-alike that only some operations find.
 */
export const groupKeyOf = (group: unknown): string | null =>
  typeof group === 'string' ? group.trim() || null : null;

/**
 * Clean a group name the user typed: whitespace runs collapse to one space,
 * capped, trimmed again (a cap landing on a space would otherwise leave one —
 * the session-lists lesson). Empty means "no group".
 */
export const cleanGroupName = (name: unknown): string | null => {
  if (typeof name !== 'string') return null;
  const collapsed = name.replace(/\s+/g, ' ').trim();
  return collapsed.slice(0, GROUP_NAME_MAX).trim() || null;
};

/** Group order in the pinned zone: case-insensitive, ties broken by code unit. */
export const compareGroupNames = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { sensitivity: 'base' }) ||
  (a < b ? -1 : a > b ? 1 : 0);

/** Every group in use among these pins, in zone order. */
export const groupNamesOf = (
  pins: Record<string, { group?: string | null }>,
): string[] => {
  const names = new Set<string>();
  for (const info of Object.values(pins)) {
    const key = groupKeyOf(info.group);
    if (key) names.add(key);
  }
  return [...names].sort(compareGroupNames);
};
