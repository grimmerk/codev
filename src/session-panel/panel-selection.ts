// Which session the side panel shows, and when it is read.
//
// The list's selection is a POSITION. That is fine for a list you glance at,
// but not for a panel you read and type in: a refresh, a finished turn or an
// `is:waiting` filter moves other sessions into that position. So the panel
// follows the person, not the position. It changes session only when the
// selection was moved (↑↓, a click) or the scope was (a search, a chip); when
// the list moved under a picked row, the selection follows the session, and
// when that session left the list the panel keeps it.

export interface ShownSession {
  /** The selection when this was decided. */
  index: number;
  id: string | null;
  /** What decides which rows are listed: the search text and the chips. */
  scope: string;
  /** The session left the list: shown, with no row selected. */
  held: boolean;
  /** Where its row was, for the next ↑ / ↓. */
  heldIndex: number;
}

export const NOTHING_SHOWN: ShownSession = {
  index: -1,
  id: null,
  scope: '',
  held: false,
  heldIndex: -1,
};

/**
 * The next state. `index` in the answer is where the selection should be:
 * when it differs from `now.index`, the caller moves it.
 */
export const followSelection = (
  prev: ShownSession,
  now: {
    index: number;
    scope: string;
    /** The row was chosen (↑↓, a click, typing a reply), not just the top result. */
    picked: boolean;
    ids: readonly (string | null)[];
  },
): ShownSession => {
  const at = now.ids[now.index] ?? null;
  const show = (index: number, id: string | null): ShownSession => ({
    index,
    id,
    scope: now.scope,
    held: false,
    heldIndex: -1,
  });
  if (now.index !== prev.index || !prev.id) return show(now.index, at);
  if (at === prev.id) return show(now.index, at);
  // The same position names another session.
  if (!prev.held && (now.scope !== prev.scope || !now.picked)) return show(now.index, at);
  const moved = nearestIndex(now.ids, prev.id, prev.held ? prev.heldIndex : prev.index);
  if (moved >= 0) return show(moved, prev.id);
  return {
    index: -1,
    id: prev.id,
    scope: now.scope,
    held: true,
    heldIndex: prev.held ? prev.heldIndex : prev.index,
  };
};

/** A session can have two rows (a pinned copy): the one closest to where it was. */
const nearestIndex = (ids: readonly (string | null)[], id: string, from: number): number => {
  let best = -1;
  ids.forEach((x, i) => {
    if (x === id && (best < 0 || Math.abs(i - from) < Math.abs(best - from))) best = i;
  });
  return best;
};

/** ↓ and ↑: from a held session, the row that took its place / the one above it. */
export const stepIndex = (
  shown: ShownSession | null,
  index: number,
  delta: 1 | -1,
  count: number,
): number => {
  if (shown?.held && index < 0) {
    if (count === 0) return -1;
    const to = delta > 0 ? shown.heldIndex : shown.heldIndex - 1;
    return Math.max(0, Math.min(to, count - 1));
  }
  return delta > 0 ? Math.min(index + 1, count - 1) : index <= 0 ? -1 : index - 1;
};

/** A change this long after the last one is a single step: read at once. */
export const SINGLE_STEP_MS = 300;
/** While stepping quickly (a held ↓), read once the steps have stopped this long. */
export const SETTLE_MS = 130;

export interface Settler {
  /** The session now selected (null: none). */
  select: (id: string | null) => void;
  /** Read the selected one now (`r` pressed before it settled). */
  flush: () => void;
  dispose: () => void;
}

/**
 * Turns selections into reads: the first of a run at once, the rest only
 * when they stop. Holding ↓ over 40 rows reads two transcripts, not 40.
 * A selection replaces the one before it, so an older one never settles late.
 */
export const createSettler = (
  onSettle: (id: string | null) => void,
  clock: {
    now: () => number;
    setTimer: (fn: () => void, ms: number) => unknown;
    clearTimer: (t: any) => void;
  },
): Settler => {
  let timer: unknown = null;
  let lastAt = -Infinity;
  let current: string | null = null;
  let settled: string | null = null;
  const cancel = () => {
    if (timer !== null) clock.clearTimer(timer);
    timer = null;
  };
  const settle = () => {
    cancel();
    if (settled === current) return;
    settled = current;
    onSettle(current);
  };
  return {
    select: (id) => {
      if (id === current) return;
      const since = clock.now() - lastAt;
      lastAt = clock.now();
      current = id;
      cancel();
      if (since >= SINGLE_STEP_MS || id === null) settle();
      else timer = clock.setTimer(settle, SETTLE_MS);
    },
    flush: settle,
    dispose: cancel,
  };
};
