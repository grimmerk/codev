/**
 * Puts text into the reply box the way typing does: the change is one step of
 * the box's own undo (⌘Z), and React hears of it through the `input` event.
 * Setting the state instead would empty the undo history.
 */
import { CSSProperties } from 'react';

import { addQuotes, editBetween, nextAnswer } from './quote-draft';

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

/** Quotes of several lines put in before; the newest 100. */
const added: string[] = [];

/** The next quotes at the end of the draft, as one step of undo; the cursor behind the first of them. */
export const addQuotesToBox = (box: HTMLTextAreaElement, quotes: readonly string[]): void => {
  const { text, caret } = addQuotes(box.value, quotes, added);
  added.push(...quotes.filter((q) => q.includes('\n')));
  added.splice(0, added.length - 100);
  replaceText(box, text, caret);
};

/** Tab and ⇧Tab from answer to answer; false when there is no other, and the key does what it always does. */
export const goToAnswer = (box: HTMLTextAreaElement, step: 1 | -1): boolean => {
  const at = nextAnswer(box.value, step === 1 ? box.selectionEnd : box.selectionStart, step, added);
  if (at === null) return false;
  box.setSelectionRange(at, at);
  return true;
};

/** The box while it holds quotes: as high as its text, wrapped lines too, up to a part of the window. */
export const QUOTING_BOX = { fieldSizing: 'content', boxSizing: 'border-box', minHeight: '46px', maxHeight: '40vh' } as CSSProperties;
