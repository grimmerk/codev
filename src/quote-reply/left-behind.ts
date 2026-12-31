/**
 * Text still selected in the side panel when the window comes back from
 * another app. It was selected to be copied, so it stays selected; but the
 * letter typed next begins a search, as it does in the rest of the window. A
 * search for "queue" must not quote it into a reply. Only a press in the
 * conversation after the return makes `q` and `t` its keys again.
 */
const PANEL = '[data-session-panel]';
/** On the way down. As an object: Node, where the tests run, does not take a listener away by `true`. */
const DOWN = { capture: true };

let left = false;

/** Called once, with the window's other listeners. */
export const watchLeftBehind = (keys: {
  /** A dialog, a menu or the palette has them. */
  taken: () => boolean;
  toSearch: () => void;
}): (() => void) => {
  const onBlur = () => {
    left = true;
  };
  const onDown = (e: Event) => {
    if ((e.target as Element | null)?.closest?.(PANEL)) left = false;
  };
  // On its way down: the conversation lets no key out, and the box that has
  // the focus when it arrives gets the letter.
  const onKey = (e: KeyboardEvent) => {
    if (!left || !/^\S$/.test(e.key) || e.metaKey || e.ctrlKey || e.altKey)
      return;
    if (
      (e.target as Element | null)?.closest?.(
        'input, textarea, select, [contenteditable]',
      )
    )
      return;
    const selection = window.getSelection();
    if (
      !selection?.toString() ||
      !isLeftBehind(selection.anchorNode?.parentElement) ||
      keys.taken()
    )
      return;
    selection.removeAllRanges();
    keys.toSearch();
  };
  window.addEventListener('blur', onBlur);
  document.addEventListener('pointerdown', onDown, DOWN);
  window.addEventListener('keydown', onKey, DOWN);
  return () => {
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('pointerdown', onDown, DOWN);
    window.removeEventListener('keydown', onKey, DOWN);
  };
};

/** Is what is selected in this element from before the window was left? */
export const isLeftBehind = (el: Element | null | undefined): boolean =>
  left && !!el?.closest(PANEL);
