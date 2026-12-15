// When the mouse may select a Sessions row (docs/ui-overhaul-2026-12.md,
// "Row density").
//
// In compact mode every keyboard move opens one row and closes another, so
// the list reflows under a pointer that did not move. Chromium then fires
// mouseenter (and may re-hit-test with a mousemove at the same point) on the
// row that slid under the cursor; selecting it would move the selection off
// the row the keyboard chose, and Enter would open another session. Scrolling
// the selected row into view does the same. So the mouse selects a row only
// when the pointer itself travelled: at least HOVER_TRAVEL_PX from the
// anchor, the point where the selection last changed (by keyboard or by
// hover). The threshold keeps a hand resting on the mouse — a pixel of
// jitter inside the row under it — from taking the selection back from the
// keyboard. An unknown anchor (the window was just shown, the pointer may
// have moved anywhere meanwhile) is not a move; the first mousemove sets it.

export type PointerPoint = { x: number; y: number };

export const HOVER_TRAVEL_PX = 3;

export const pointerMoved = (anchor: PointerPoint | null, now: PointerPoint): boolean => {
  if (anchor === null) return false;
  const dx = now.x - anchor.x;
  const dy = now.y - anchor.y;
  return dx * dx + dy * dy >= HOVER_TRAVEL_PX * HOVER_TRAVEL_PX;
};

/** Does this mouse event over a row select it? */
export const hoverSelects = (opts: {
  /** A layout change is in flight (marks, folds, window show). */
  suppressed: boolean;
  alreadySelected: boolean;
  anchor: PointerPoint | null;
  now: PointerPoint;
}): boolean => !opts.suppressed && !opts.alreadySelected && pointerMoved(opts.anchor, opts.now);
