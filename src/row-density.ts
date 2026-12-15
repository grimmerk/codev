// How many lines a Sessions row takes (docs/ui-overhaul-2026-12.md,
// "Row density").
//
// Comfortable is the old row: the title line, then the prompt and reply
// lines Settings → Sessions → Session Preview asks for. Compact keeps the
// title line only, and opens the preview lines on two kinds of row: the one
// the KEYBOARD selected, and a session waiting for you. A row the mouse
// passes over does not open: moving the pointer selects rows, and a row that
// grew under a still pointer would push the next row under it and reflow the
// list on every move (the reason P7 of the December review was not done).
// A search does not open every row either: a closed row shows its first
// "why it matched" line and a `+N`, the open row shows everything.

export type RowDensity = 'compact' | 'comfortable';

export const ROW_DENSITY_KEY = 'codev.rowDensity';
/** Sent on window when Settings changes the density (detail: RowDensity). */
export const ROW_DENSITY_EVENT = 'codev-row-density';

export const readRowDensity = (storage: Pick<Storage, 'getItem'> | undefined): RowDensity => {
  try {
    return storage?.getItem(ROW_DENSITY_KEY) === 'comfortable' ? 'comfortable' : 'compact';
  } catch {
    return 'compact';
  }
};

/** Does this row show its preview lines (prompt, last reply)? */
export const showsPreviewLines = (opts: {
  density: RowDensity;
  keyboardSelected: boolean;
  waiting: boolean;
}): boolean => opts.density === 'comfortable' || opts.keyboardSelected || opts.waiting;

/**
 * The row the keyboard opened, by session AND position: a pinned session is
 * listed twice (the pinned zone and the timeline), and only the copy the
 * keyboard chose opens. Stored by session so a reorder (a session starting
 * to wait, a pin) cannot hand the open row to another session.
 */
export type ExpandedRow = { sessionId: string; index: number } | null;

/** Which position is open now: the stored copy if it is still there, else
 *  the selected copy of the same session, else its last (timeline) copy. */
export const expandedRowIndex = (
  rows: ReadonlyArray<{ sessionId: string }>,
  expanded: ExpandedRow,
  selectedIndex: number,
): number => {
  if (!expanded) return -1;
  if (rows[expanded.index]?.sessionId === expanded.sessionId) return expanded.index;
  if (rows[selectedIndex]?.sessionId === expanded.sessionId) return selectedIndex;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].sessionId === expanded.sessionId) return i;
  }
  return -1;
};
