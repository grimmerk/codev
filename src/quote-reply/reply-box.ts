/**
 * Puts text into the reply box the way typing does: the change is one step of
 * the box's own undo (⌘Z), and React hears of it through the `input` event.
 * Setting the state instead would empty the undo history.
 */
import { CSSProperties } from 'react';

import { addQuote, editBetween } from './quote-draft';

/** Longer than this nothing is quoted: the box takes seconds for a whole conversation. */
export const MAX_QUOTE_CHARS = 4000;

export const replaceText = (box: HTMLTextAreaElement, text: string, caret: number): void => {
  const { start, end, insert } = editBetween(box.value, text);
  box.focus();
  box.setSelectionRange(start, end);
  // Deprecated and without a successor: nothing else writes to the undo history.
  if (!document.execCommand('insertText', false, insert)) {
    box.setRangeText(insert, start, end);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }
  box.setSelectionRange(caret, caret);
  // Once the box has its new height: a cursor at the end is in sight.
  setTimeout(() => {
    if (box.selectionEnd === box.value.length) box.scrollTop = box.scrollHeight;
  }, 0);
};

/**
 * The next quote at the end of the draft, the cursor behind it. `onWay` is a
 * reply that is being sent and still stands in the box: the quote begins a
 * new one under it.
 */
export const addQuoteToBox = (box: HTMLTextAreaElement, quote: string, onWay = ''): void => {
  const sent = onWay && box.value.startsWith(onWay) ? `${onWay}\n` : '';
  const { text, caret } = addQuote(box.value.slice(sent.length), quote);
  replaceText(box, sent + text, sent.length + caret);
};

/**
 * Undoing a quote that gave the first one its number selects the whole
 * draft, as it was selected for the edit: the next letter would replace it.
 */
export const afterUndo = (box: HTMLTextAreaElement, inputType: string | undefined): void => {
  if (inputType !== 'historyUndo') return;
  const settle = () => {
    const end = box.value.length;
    if (end > 0 && box.selectionStart === 0 && box.selectionEnd === end) box.setSelectionRange(end, end);
  };
  settle();
  setTimeout(settle, 0);
};

/** The box while it holds quotes: as high as its text, wrapped lines too, up to a part of the window. */
export const QUOTING_BOX = { fieldSizing: 'content', boxSizing: 'border-box', minHeight: '46px', maxHeight: '40vh' } as CSSProperties;
