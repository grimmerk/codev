/**
 * What is selected in a conversation, as a quote (docs/quote-reply-design.md).
 *
 * What somebody said has `data-quote-text`, with who said it (`session` or
 * `user`): the text of a message, a question and its choices. Names, times and
 * tool calls have not, so a selection over several messages quotes only what
 * was said. A selection inside one other row (a tool call, a note) is quoted
 * as it is.
 */
import { cleanQuote } from './quote-draft';

const SAID = '[data-quote-text]';
const BY_SESSION = '[data-quote-text="session"]';
const ROW = '[data-conv-item]';

const rangeIn = (root: HTMLElement): Range | null => {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  return range.intersectsNode(root) ? range : null;
};

/** Is text selected in the conversation? It must not scroll away then. */
export const textSelectedIn = (root: HTMLElement): boolean => !!rangeIn(root);

/** `range` as far as it is inside `node`; null when nothing of it is. */
const within = (range: Range, node: Element): Range | null => {
  if (!range.intersectsNode(node)) return null;
  const part = document.createRange();
  part.selectNodeContents(node);
  if (node.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
  if (node.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
  return part.toString().trim() ? part : null;
};

/** The pieces of the selection that can be quoted, in order. */
const partsIn = (root: HTMLElement): Range[] => {
  const range = rangeIn(root);
  if (!range) return [];
  const clipped = (nodes: Iterable<Element>) => Array.from(nodes, (n) => within(range, n)).filter((p): p is Range => !!p);
  const said = clipped(root.querySelectorAll(SAID));
  if (said.length) return said;
  // A name or a time alone is nothing to quote.
  return clipped(Array.from(root.querySelectorAll(ROW)).filter((row) => !row.querySelector(SAID)));
};

/** Where the button stands: the last line of what can be quoted. Null when there is nothing. */
export const selectionEnd = (root: HTMLElement): DOMRect | null => {
  const parts = partsIn(root);
  if (!parts.length) return null;
  // A triple click ends at the start of the next block: a box without a width.
  const boxes = Array.from(parts[parts.length - 1].getClientRects()).filter((b) => b.width > 1);
  return boxes[boxes.length - 1] ?? null;
};

/**
 * The selected words, ready to go between the quotation marks; null when there
 * are none. More than `max` characters are too long: nobody means to quote
 * that, and putting it into the box would take seconds.
 *
 * `own`: all of it was said by the session itself. The user's own messages are
 * not: they can hold a log or a web page that was pasted there.
 */
export const selectedQuote = (root: HTMLElement, max: number): { text: string; own: boolean } | 'too long' | null => {
  const sel = window.getSelection();
  const parts = partsIn(root);
  if (!sel || !parts.length) return null;
  if (parts.reduce((n, part) => n + part.toString().length, 0) > max) return 'too long';
  const own = parts.every((part) => {
    const at = part.commonAncestorContainer;
    return !!(at instanceof Element ? at : at.parentElement)?.closest(BY_SESSION);
  });
  const range = sel.getRangeAt(0).cloneRange();
  // Only a selection knows its text as it is shown (a range joins two
  // paragraphs without a space), so each part is selected in turn.
  const text = parts
    .map((part) => {
      sel.removeAllRanges();
      sel.addRange(part);
      const at = part.commonAncestorContainer;
      const cells = !!(at instanceof Element ? at : at.parentElement)?.closest('table') || !!part.cloneContents().querySelector('td, th');
      return cleanQuote(sel.toString(), { cells });
    })
    .filter(Boolean)
    .join('\n');
  sel.removeAllRanges();
  sel.addRange(range);
  return text ? { text, own } : null;
};
