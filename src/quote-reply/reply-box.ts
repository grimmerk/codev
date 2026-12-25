/**
 * Puts text into the reply box the way typing does: the change is one step of
 * the box's own undo (⌘Z), and React hears of it through the `input` event.
 * Setting the state instead would empty the undo history.
 */
import { CSSProperties } from 'react';

import { edited, writtenText } from '../written-text';
import { addQuotes, behindSent, editBetween, nextAnswer, withQuotes } from './quote-draft';

/** Longer than this nothing is quoted: the box takes seconds for a whole conversation. */
export const MAX_QUOTE_CHARS = 4000;

/** `text` in place of what is selected in the box, which has the keys. */
const typeInto = (box: HTMLTextAreaElement, text: string): void => {
  // Deprecated and without a successor: nothing else writes to the undo history.
  if (document.activeElement === box && document.execCommand('insertText', false, text)) return;
  box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end');
  box.dispatchEvent(new Event('input', { bubbles: true }));
};

/**
 * Words at the cursor, as one step of undo that touches nothing beside them.
 * Something that arrives a moment later must not take the keys from where they
 * are now: then the box only gets the words, and its undo ends there.
 */
export const insertAtCursor = (box: HTMLTextAreaElement, words: string): void => {
  typeInto(box, words);
  // On with the next word, behind the space that was there already.
  if (!words.endsWith(' ')) box.setSelectionRange(box.selectionEnd + 1, box.selectionEnd + 1);
};

export const replaceText = (box: HTMLTextAreaElement, text: string, caret: number): void => {
  const { start, end, insert } = editBetween(box.value, text);
  box.focus();
  box.setSelectionRange(start, end);
  typeInto(box, insert);
  box.setSelectionRange(caret, caret);
  // Once the box has its new height: a cursor at the end is in sight.
  setTimeout(() => {
    if (box.selectionEnd === box.value.length) box.scrollTop = box.scrollHeight;
  }, 0);
};

/**
 * The next quotes at the end of the draft, as one step of undo; the cursor
 * behind the first of them. `onWay` is a reply that is being sent and still
 * stands in the box: the quotes begin a new one under it. `box` is its name in
 * written-text.ts, and `own` says that the session itself wrote the words.
 */
export const addQuotesToBox = (
  textarea: HTMLTextAreaElement,
  quotes: readonly string[],
  { box, own, onWay }: { box: string; own: boolean; onWay?: string },
): void => {
  const { sent, rest } = behindSent(textarea.value, onWay);
  const { text, caret } = addQuotes(rest, quotes);
  // Before the box changes: an insertion of this size would count as a paste.
  const written = writtenText.get(box);
  if (written.text === textarea.value) {
    writtenText.set(box, withQuotes(edited(written, sent + rest), sent + text, sent.length, own ? undefined : quotes[0]));
  }
  replaceText(textarea, sent + text, sent.length + caret);
};

/** The keys go to the box, behind the draft it opened with; where the cursor was put since then, it stays. */
export const focusAtEnd = (box: HTMLTextAreaElement | null): void => {
  if (!box) return;
  box.focus();
  if (box.selectionStart !== 0 || box.selectionEnd !== 0 || !box.value) return;
  box.setSelectionRange(box.value.length, box.value.length);
  box.scrollTop = box.scrollHeight;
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

/** Tab and ⇧Tab from answer to answer; false when there is no other, and the key does what it always does. */
export const goToAnswer = (box: HTMLTextAreaElement, step: 1 | -1): boolean => {
  const at = nextAnswer(box.value, step === 1 ? box.selectionEnd : box.selectionStart, step);
  if (at === null) return false;
  box.setSelectionRange(at, at);
  return true;
};

/** The box while it holds quotes: as high as its text, wrapped lines too, up to a part of the window. */
export const QUOTING_BOX = { fieldSizing: 'content', boxSizing: 'border-box', minHeight: '46px', maxHeight: '40vh' } as CSSProperties;
