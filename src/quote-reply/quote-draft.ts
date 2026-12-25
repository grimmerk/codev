/**
 * Quoting a session back to itself: how a quote is written into the reply
 * draft (docs/quote-reply-design.md).
 *
 * One quote is `"the words" ` and the answer behind it. From the second on it
 * is a numbered list, without blank lines, and the first one gets its number
 * then:
 *
 *   1. "Shall I open the PR now?" yes
 *   2. "the old flag stays for a week" two weeks, please
 *
 * Pure: text in, text out. Putting it into the box is `replaceText`
 * (reply-box.ts).
 */
import { isLong, Span, Written } from '../written-text';

/** Tabs between the cells of a table, as a selection gives them. */
export interface QuoteShape {
  /** The text comes from table cells: a tab stands between two of them. */
  cells?: boolean;
}

/**
 * Selected text as it goes between the quotation marks: no blank lines, no
 * spaces at the ends of lines, and no indentation that all lines share. What
 * is left of it stays, for code. Pure.
 */
export const cleanQuote = (raw: string, shape: QuoteShape = {}): string => {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    // A tab at the start of a line is indentation, also beside a table.
    .map((line) => (shape.cells ? line.replace(/(?<=[^\t])\t+/g, ' | ') : line).trimEnd())
    .filter(Boolean);
  const shared = Math.min(...lines.map((line) => line.length - line.trimStart().length));
  return lines
    .map((line) => line.slice(shared))
    .join('\n')
    .trimStart();
};

/** The start of an item that is a quote; one of another session names it first (send-to/send-to.ts). */
const QUOTED = /^(?:\d{1,3}[.)、]\s?)?(?:From (?:the "[^"\n]*" session|session [0-9a-f]+): )?"/;

/** `1. `, `2) `, `3、`: in Chinese often without a space. Not `1.5 GB`. */
const ITEM = /^(\d{1,3})([.)、])(?!\d)(\s?)/;

/**
 * The draft, as long as it is, with each quote on one line: a quoted list
 * has numbers at the start of its lines, which are not the draft's own.
 */
const withoutQuotedLines = (draft: string): string =>
  draft.replace(new RegExp(`${QUOTED.source}[^"]*"`, 'gm'), (quote) => quote.replace(/\n/g, ' '));

/** The last number of the draft's own list and what stands behind it; null without a list. */
const lastItem = (draft: string): { number: number; mark: string } | null => {
  let last: { number: number; mark: string } | null = null;
  for (const line of draft.split('\n')) {
    const m = ITEM.exec(line);
    if (m && (!last || Number(m[1]) > last.number)) last = { number: Number(m[1]), mark: m[2] + m[3] };
  }
  return last;
};

/**
 * The draft with `item` (`"the words" `) as its next one, and where the cursor
 * goes: behind it, where the answer is typed. Pure.
 */
export const addItem = (draft: string, item: string): { text: string; caret: number } => {
  // The space behind a quote that has no answer yet is where the answer goes.
  const before = draft.trimEnd() + (/" $/.test(draft) ? ' ' : '');
  const own = withoutQuotedLines(before);
  const last = lastItem(own);
  let text = item;
  if (last) text = `${before}\n${last.number + 1}${last.mark}${text}`;
  // One thing so far, a quote or a line of the person's own: item 1.
  else if (before && (!own.includes('\n') || QUOTED.test(own))) text = `1. ${before}\n2. ${text}`;
  else if (before) text = `${before}\n1. ${text}`;
  return { text, caret: text.length };
};

/** The same for a quote of the session itself. Pure. */
export const addQuote = (draft: string, quote: string): { text: string; caret: number } => addItem(draft, `"${quote}" `);

/** Several quotes at once; the cursor goes behind the first of them. Pure. */
export const addQuotes = (draft: string, quotes: readonly string[]): { text: string; caret: number } => {
  const { text: one, caret } = addQuote(draft, quotes[0]);
  const text = quotes.slice(1).reduce((so, quote) => addQuote(so, quote).text, one);
  // The first gets its "1. " with the second.
  return { text, caret: caret + (text.startsWith(one.trimEnd()) ? 0 : 3) };
};

/**
 * What is known about a draft (written-text.ts) after quotes were added to it
 * and it became `text`: its foreign parts stay foreign, three letters further
 * on when the first item got its "1. " (at `from`). `foreign` is a quote that
 * others wrote. Pure.
 */
export const withQuotes = (was: Written, text: string, from = 0, foreign?: string): Written => {
  const kept = was.text.trimEnd().length;
  const moved = text.startsWith(was.text.slice(0, kept)) ? 0 : 3;
  const spans = was.foreign.map(([a, b]): Span => {
    const end = Math.min(b, kept);
    return [a >= from ? a + moved : a, end > from ? end + moved : end];
  });
  const at = foreign && isLong(foreign) ? text.lastIndexOf(`"${foreign}"`) + 1 : 0;
  if (at > 0) spans.push([at, at + foreign!.length]);
  return { text, foreign: spans.filter(([a, b]) => b > a) };
};

/**
 * Tab in a list: the end of the next item (`step` 1) or of the one before
 * (-1), where its answer is typed; null when there is none. Pure.
 */
export const nextAnswer = (draft: string, caret: number, step: 1 | -1): number | null => {
  const lines = withoutQuotedLines(draft).split('\n');
  const ends: number[] = [];
  let at = 0;
  for (const line of lines) {
    if (ITEM.test(line) && at > 0) ends.push(at - 1);
    at += line.length + 1;
  }
  ends.push(draft.length);
  if (!lines.some((line) => ITEM.test(line))) return null;
  const there = step === 1 ? ends.filter((e) => e > caret) : ends.filter((e) => e < caret).reverse();
  return there[0] ?? null;
};

/**
 * A draft that begins with a reply still on its way: that reply with its line
 * end, and what was written behind it, on a line of its own or not. Pure.
 */
export const behindSent = (draft: string, onWay = ''): { sent: string; rest: string } => {
  if (!onWay || !draft.startsWith(onWay)) return { sent: '', rest: draft };
  return { sent: `${onWay}\n`, rest: draft.slice(onWay.length).replace(/^\n/, '') };
};

/** Does the draft hold a quote? Its box then grows with the text. Pure. */
export const isQuoting = (draft: string): boolean => new RegExp(QUOTED.source, 'm').test(draft);

/**
 * The one replacement that turns `before` into `after`: what the box gets as a
 * single edit, so that one ⌘Z takes it back. Pure.
 */
export const editBetween = (before: string, after: string): { start: number; end: number; insert: string } => {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  // Not between the two halves of a character.
  if (/[\ud800-\udbff]/.test(after[start - 1] ?? '')) start--;
  return { start, end: before.length, insert: after.slice(start) };
};
