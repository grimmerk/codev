// When the mouse may select a Sessions row (docs/ui-overhaul-2026-12.md,
// "Row density").
//
// In compact mode every keyboard move opens one row and closes another, so
// the list reflows under a pointer that did not move. Chromium then fires
// mouseenter (and may re-hit-test with a mousemove at the same point) on the
// row that slid under the cursor; selecting it would move the selection off
// the row the keyboard chose, and Enter would open another session. Scrolling
// the selected row into view does the same. So the mouse selects a row only
// when the pointer itself moved: the event's point must differ from the last
// point a mousemove reported. An unknown last point (the window was just
// shown, the pointer may have moved anywhere meanwhile) is not a move; the
// next mousemove, a pixel later, is.

export type PointerPoint = { x: number; y: number };

export const pointerMoved = (last: PointerPoint | null, now: PointerPoint): boolean =>
  last !== null && (last.x !== now.x || last.y !== now.y);

/** Does this mouse event over a row select it? */
export const hoverSelects = (opts: {
  /** A layout change is in flight (marks, folds, window show). */
  suppressed: boolean;
  alreadySelected: boolean;
  last: PointerPoint | null;
  now: PointerPoint;
}): boolean => !opts.suppressed && !opts.alreadySelected && pointerMoved(opts.last, opts.now);
