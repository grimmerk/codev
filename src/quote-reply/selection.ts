/**
 * What is selected in a conversation, as a quote (docs/quote-reply-design.md).
 *
 * The text of a message has `data-quote-text`; its name and time have not, so
 * that a selection over two messages quotes what was said and not "Claude
 * 14:03". Other rows (a tool call, a question) are quoted as selected.
 */
import { cleanQuote } from './quote-draft';

const SAID = '[data-quote-text]';
const ITEM = '[data-conv-item]';

const selectionIn = (root: HTMLElement): Selection | null => {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  return sel.getRangeAt(0).intersectsNode(root) ? sel : null;
};

/** Is text selected in the conversation? It must not scroll away then. */
export const textSelectedIn = (root: HTMLElement): boolean => !!selectionIn(root);

/**
 * The part of the selection the button stands at: its last line. Null when
 * nothing in the conversation is selected.
 */
export const selectionEnd = (root: HTMLElement): DOMRect | null => {
  const sel = selectionIn(root);
  if (!sel || !sel.toString().trim()) return null;
  const range = sel.getRangeAt(0);
  if (!Array.from(root.querySelectorAll(ITEM)).some((item) => range.intersectsNode(item))) return null;
  // A triple click ends at the start of the next block: a box without a width.
  const boxes = Array.from(range.getClientRects()).filter((b) => b.width > 1);
  return boxes[boxes.length - 1] ?? null;
};

/** `range` as far as it is inside `node`. */
const within = (range: Range, node: Element): Range => {
  const part = document.createRange();
  part.selectNodeContents(node);
  if (node.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
  if (node.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
  return part;
};

/** The selected words, ready to go between the quotation marks; '' when there are none. */
export const selectedQuote = (root: HTMLElement): string => {
  const sel = selectionIn(root);
  if (!sel) return '';
  const range = sel.getRangeAt(0).cloneRange();
  const parts = Array.from(root.querySelectorAll(SAID), (said) => (range.intersectsNode(said) ? within(range, said) : null)).filter(
    (part): part is Range => !!part && !part.collapsed,
  );
  if (!parts.length) {
    return root.contains(range.commonAncestorContainer) ? cleanQuote(sel.toString()) : '';
  }
  // Only a selection knows its text as it is shown (a range joins two
  // paragraphs without a space), so each part is selected in turn.
  const quote = parts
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
  return quote;
};
