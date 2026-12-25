/**
 * Which row is selected, which one is open, where the quick reply stands, and
 * when the mouse may select.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5d). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import {
  hoverSelects,
  PointerPoint,
  selectionByHover,
} from '../hover-selection';
import { selectionAfterReset } from '../reply-sender';
import { IdentityTarget } from '../session-identity-ui';
import type { ListViewSession } from '../session-list-view';

/** What useRowSelection reads from one render of SwitcherApp. */
export interface UseRowSelectionContext {
  sessionSearchRef2: MutableRefObject<string>;
  sessionSearchValue: string;
  ignoreMouseEnterRef: MutableRefObject<boolean>;
}

/**
 * Close the quick reply when the side panel or a conversation shows: both have
 * their own box for the same draft, and the quick one never reads it again.
 * Its reply on the way goes on; a refusal is said in the banner.
 */
export const useQuickReplyGivesWay = (toAnother: boolean, setQuickReply: (target: null) => void): void => {
  useEffect(() => {
    if (toAnother) setQuickReply(null);
  }, [toAnother]);
};

/** What useWaitingReanchor reads from one render of SwitcherApp. */
export interface UseWaitingReanchorContext {
  suppressHoverSelection: (ms?: number) => void;
  displayedSessions: ListViewSession[];
  selectedSessionIndex: number;
  keyboardIndexRef: MutableRefObject<number>;
  setSelectedSessionIndex: Dispatch<SetStateAction<number>>;
  /** Changes when rows may have moved by themselves: who waits, and the rows of "Waiting for you". */
  waitingKey: string;
  /** The selected row was taken off the list on purpose: the one that takes its place counts as picked. */
  stepOnRef?: MutableRefObject<boolean>;
  /** The search as typed: when it changes with the rows, the selection is its own. */
  searchText?: string;
}

/** The effects run in the order they always had: keyboard mark, quick reply, open row, pointer, search cleared. */
export const useRowSelection = (ctx: UseRowSelectionContext) => {
  const { sessionSearchRef2, sessionSearchValue, ignoreMouseEnterRef } = ctx;

  const [selectedSessionIndex, setSelectedSessionIndex] = useState(-1);

  const [expandedIndex, setExpandedIndex] = useState(-1);
  // The index a hover selected, or -1. An index rather than a flag: a flag
  // left set by a hover could swallow the next selection change that was not
  // a hover (one from a timeout, say), and the open row would not follow it.
  const hoverSelectRef = useRef(-1);
  // The index ↑↓ / PageUp / PageDown last selected, or -1 once anything
  // else changed the selection (a hover, a click on a header, a search, a
  // fold): `r` opens the quick reply only on a row the keyboard chose
  // (reply-sender.ts, quickReplyKeyOpens). Set where the keys compute the
  // index, cleared by the effect below — not by each pointer handler, which
  // a new one would forget.
  const keyboardIndexRef = useRef(-1);
  // The list under the selection was replaced (a scope, fold or chip):
  // the best match with text in the box, no row with an empty box
  // (reply-sender.ts, selectionAfterReset).
  const resetSelection = () => setSelectedSessionIndex(selectionAfterReset(sessionSearchRef2.current));
  useEffect(() => {
    if (keyboardIndexRef.current !== selectedSessionIndex) keyboardIndexRef.current = -1;
  }, [selectedSessionIndex]);
  // The quick reply (`r`): a box under one rendered row (by `sessionRowKey`).
  const [quickReply, setQuickReply] = useState<IdentityTarget | null>(null);
  // Is its row on screen in THIS render? Set while the rows are built; a box
  // whose row was filtered out, folded or dropped is closed (effect below).
  const quickReplyShownRef = useRef(false);
  quickReplyShownRef.current = false;
  useEffect(() => {
    if (quickReply && !quickReplyShownRef.current) setQuickReply(null);
  });
  // The pointer (src/hover-selection.ts): where it is now, and where it was
  // when the selection last changed. The mouse selects a row only after the
  // pointer travelled from the anchor, not when a row slid under it.
  const pointerNowRef = useRef<PointerPoint | null>(null);
  const pointerAnchorRef = useRef<PointerPoint | null>(null);
  // Layout, not passive: the open row must move in the same frame as the
  // selection, or the row the selection left stays open for one paint.
  useLayoutEffect(() => {
    const hovered = hoverSelectRef.current;
    hoverSelectRef.current = -1;
    if (selectionByHover(hovered, selectedSessionIndex)) return;
    setExpandedIndex(selectedSessionIndex);
    // A selection the mouse did not make: jitter from here on is not a move.
    pointerAnchorRef.current = pointerNowRef.current;
  }, [selectedSessionIndex]);
  useEffect(() => {
    // Bubble phase on window: runs after React's row handlers for the same
    // event. The first point after the window shows becomes the anchor.
    const onMove = (e: MouseEvent) => {
      pointerNowRef.current = { x: e.clientX, y: e.clientY };
      if (!pointerAnchorRef.current) pointerAnchorRef.current = pointerNowRef.current;
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    return () => window.removeEventListener('mousemove', onMove);
  }, []);
  // Clearing the search closes the open row: the list underneath is a
  // different list, and its first row was not chosen with the keyboard.
  const searchingForExpandRef = useRef(false);
  useEffect(() => {
    const searching = sessionSearchValue.trim().length > 0;
    if (searchingForExpandRef.current && !searching) setExpandedIndex(-1);
    searchingForExpandRef.current = searching;
  }, [sessionSearchValue]);

  const hoverSuppressTokenRef = useRef(0);

  // Pin/hide moves rows under a STATIONARY cursor; Chromium then re-hit-tests
  // and fires mouseenter on whatever row slid under the mouse, teleporting the
  // selection (and overriding the re-anchor below) — the same phenomenon the
  // window-show code suppresses with ignoreMouseEnterRef. Suppress it around
  // every marks-driven layout change too.
  const suppressHoverSelection = (ms = 400) => {
    ignoreMouseEnterRef.current = true;
    const token = ++hoverSuppressTokenRef.current;
    setTimeout(() => {
      if (hoverSuppressTokenRef.current === token) {
        ignoreMouseEnterRef.current = false;
      }
    }, ms);
  };
  // A mouse event over a Sessions row: select it, if the pointer moved.
  const hoverSelectRow = (e: { clientX: number; clientY: number }, index: number) => {
    if (
      !hoverSelects({
        suppressed: ignoreMouseEnterRef.current,
        alreadySelected: index === selectedSessionIndex,
        anchor: pointerAnchorRef.current,
        now: { x: e.clientX, y: e.clientY },
      })
    ) {
      return;
    }
    pointerAnchorRef.current = { x: e.clientX, y: e.clientY };
    hoverSelectRef.current = index;
    keyboardIndexRef.current = -1;
    setSelectedSessionIndex(index);
  };
  return {
    selectedSessionIndex,
    setSelectedSessionIndex,
    expandedIndex,
    keyboardIndexRef,
    resetSelection,
    quickReply,
    setQuickReply,
    quickReplyShownRef,
    pointerNowRef,
    pointerAnchorRef,
    suppressHoverSelection,
    hoverSelectRow,
  };
};

/** Keeps the selection on the same session when a session starts or stops waiting and the rows move. */
export const useWaitingReanchor = (ctx: UseWaitingReanchorContext) => {
  const {
    suppressHoverSelection,
    displayedSessions,
    selectedSessionIndex,
    keyboardIndexRef,
    setSelectedSessionIndex,
    waitingKey,
    stepOnRef,
    searchText = '',
  } = ctx;

  // A session starting or stopping to wait moves rows: in the live scope it
  // reorders them (waiting first), in compact mode it opens or closes a row.
  // Keep the selection on the same SESSION (a position would now name a
  // different one, and Enter / ⌘O / ⌘D would act on it), and ignore the
  // mouseenter Chromium fires on the row that slides under a still pointer.
  const selectedIdRef = useRef<string | null>(null);
  /** In "Waiting for you" and "Since you were away" two accounts can have a session with one id; in the live scope two processes can. */
  const identityOf = (s: ListViewSession | undefined): string | null =>
    s?.__waiting || s?.__away ? `${s.accountLabel ?? ''}/${s.sessionId}` : s?.__liveExtra ? `${s.__live?.pid}/${s.sessionId}` : s?.sessionId ?? null;
  /** The index that id was read at: another one now is a choice, not a move. */
  const selectedAtRef = useRef(-1);
  const firstWaitingKeyRef = useRef(true);
  const searchedRef = useRef(searchText);
  // A LAYOUT effect: it runs before the reordered list is painted. As a
  // passive effect it ran after, and for one frame the selection bar and
  // highlight sat on whichever session had slid into the old index — the
  // flash on the left of the list (measured over CDP: 8 ms on the wrong
  // row). Layout effects all run before passive ones, so the effect below
  // still has not recorded this render's selection when this one reads it.
  useLayoutEffect(() => {
    if (firstWaitingKeyRef.current) {
      firstWaitingKeyRef.current = false;
      return;
    }
    suppressHoverSelection();
    // Typing in the search chose its own row, the best match: what the search
    // left out or put in another order must not take the selection back.
    if (searchedRef.current !== searchText) return;
    const id = selectedIdRef.current;
    const stepOn = !!stepOnRef?.current;
    if (stepOnRef) stepOnRef.current = false;
    if (!id || selectedAtRef.current !== selectedSessionIndex) return;
    let next = -1;
    for (let i = displayedSessions.length - 1; i >= 0; i--) {
      if (identityOf(displayedSessions[i]) === id) {
        next = i;
        break;
      }
    }
    if (next >= 0 && next !== selectedSessionIndex) {
      // The same session, moved: still the row the arrows picked.
      if (keyboardIndexRef.current === selectedSessionIndex) keyboardIndexRef.current = next;
      setSelectedSessionIndex(next);
    }
    // It left the list: another session has its place, and nobody picked that one.
    if (next < 0 && (!stepOn || !displayedSessions[selectedSessionIndex])) keyboardIndexRef.current = -1;
    // Only the waiting set triggers this; the list and index are read as of now.
  }, [waitingKey]);
  // Declared after the effect above, so that effect still sees the id the
  // selection had BEFORE this render's reorder.
  useEffect(() => {
    selectedIdRef.current = identityOf(displayedSessions[selectedSessionIndex]);
    selectedAtRef.current = selectedSessionIndex;
    searchedRef.current = searchText;
    // For the render of the put-away alone: when no row moved, nothing used it.
    if (stepOnRef) stepOnRef.current = false;
  });
};
