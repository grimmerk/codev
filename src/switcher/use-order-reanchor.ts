/**
 * Keeps the picked row on its session when the rows change places by
 * themselves: another session gets a prompt or ends a turn, and goes to the
 * top. Without this the selection stays at its place in the list, and ↩, `r`
 * or ⌘O act on the session that has slid into it.
 *
 * Only a row that somebody picked (the arrows, a click with the side panel):
 * a selection nobody made means a place, "the first one", and stays there.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type { ListViewSession } from '../session-list-view';

interface Picked {
  sessionId: string;
  account: string;
  pid: number | undefined;
}
const picked = (s: ListViewSession): Picked => ({ sessionId: s.sessionId, account: s.accountLabel ?? '', pid: s.__live?.pid });

/** Where this session is now; -1 when it is gone, or when two rows could be it. Pure. */
export const rowOf = (rows: readonly ListViewSession[], p: Picked): number => {
  const same = rows.flatMap((s, i) => (s.sessionId === p.sessionId ? [i] : []));
  if (same.length < 2) return same[0] ?? -1;
  // Two accounts, or two processes, with one session id.
  const exact = same.filter((i) => (rows[i].accountLabel ?? '') === p.account && rows[i].__live?.pid === p.pid);
  return exact.length === 1 ? exact[0] : -1;
};

export const useOrderReanchor = (ctx: {
  rows: readonly ListViewSession[];
  selectedIndex: number;
  setSelectedIndex: Dispatch<SetStateAction<number>>;
  /** The index somebody picked, or -1 (useRowSelection). */
  pickedIndexRef: MutableRefObject<number>;
  /** The search and the scope: with another one the selection begins anew. */
  scope: string;
  suppressHoverSelection: () => void;
  /** The selected row was taken off the list on purpose: the one that takes its place counts as picked. */
  stepOnRef?: MutableRefObject<boolean>;
}): void => {
  const { rows, selectedIndex, setSelectedIndex, pickedIndexRef, scope, suppressHoverSelection, stepOnRef } = ctx;
  const last = useRef<{ index: number; scope: string; row: Picked | null }>({ index: -1, scope, row: null });
  const isPicked = selectedIndex >= 0 && pickedIndexRef.current === selectedIndex;
  // Read only while a row is picked: the list can be long.
  const order = isPicked ? rows.map((s) => `${s.sessionId} ${s.accountLabel ?? ''} ${s.__live?.pid ?? ''}`).join('|') : '';
  // Layout: no frame with the mark on the row that slid into the place.
  useLayoutEffect(() => {
    if (last.current.scope !== scope) {
      // The search or the scope chose this row, not a key, also when it has the same number as before.
      pickedIndexRef.current = -1;
      return;
    }
    if (!isPicked || last.current.index !== selectedIndex || !last.current.row) return;
    const next = rowOf(rows, last.current.row);
    if (next < 0) {
      // It left the list: another session has its place, and nobody picked that one.
      if (!stepOnRef?.current || !rows[selectedIndex]) pickedIndexRef.current = -1;
      return;
    }
    if (next === selectedIndex) return;
    // Rows move under a pointer that stands still: that is no choice either.
    suppressHoverSelection();
    pickedIndexRef.current = next;
    setSelectedIndex(next);
  }, [order, scope]);
  // After the effect above: it still sees the row as it was before this render.
  useEffect(() => {
    last.current = { index: selectedIndex, scope, row: rows[selectedIndex] ? picked(rows[selectedIndex]) : null };
  });
};
