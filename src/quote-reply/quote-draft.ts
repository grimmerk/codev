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

/** Tabs between the cells of a table, as a selection gives them. */
export interface QuoteShape {
  /** The text comes from table cells: a tab stands between two of them. */
  cells?: boolean;
}

/**
 * Selected text as it goes between the quotation marks: no blank lines and no
 * spaces at the ends of lines. Indentation stays, for code. Pure.
 */
export const cleanQuote = (raw: string, shape: QuoteShape = {}): string =>
  raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\t/g, shape.cells ? ' | ' : '\t')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .join('\n')
    .trim();

const ITEM = /^(\d+)([.)、])\s/;

/**
 * The draft, as long as it is, with each quote of several lines on one line:
 * a quoted list has numbers at the start of its lines, which are not the
 * draft's own.
 */
const withoutQuotedLines = (draft: string, quotes: readonly string[]): string =>
  quotes.filter((q) => q.includes('\n')).reduce((text, q) => text.split(q).join(q.replace(/\n/g, ' ')), draft);

/** The last number of the draft's own list and the mark behind it; null without a list. */
const lastItem = (draft: string): { number: number; mark: string } | null => {
  let last: { number: number; mark: string } | null = null;
  for (const line of draft.split('\n')) {
    const m = ITEM.exec(line);
    if (m && (!last || Number(m[1]) > last.number)) last = { number: Number(m[1]), mark: m[2] };
  }
  return last;
};

/**
 * The draft with `quote` as its next item, and where the cursor goes: behind
 * it, where the answer is typed. `quotes` are the ones added before, so that
 * a number inside one of them is not taken for the draft's. Pure.
 */
export const addQuote = (
  draft: string,
  quote: string,
  quotes: readonly string[] = [],
): { text: string; caret: number } => {
  // The space behind a quote that has no answer yet is where the answer goes.
  const before = draft.trimEnd() + (/" $/.test(draft) ? ' ' : '');
  const own = withoutQuotedLines(before, quotes);
  const last = lastItem(own);
  let text = `"${quote}" `;
  if (last) text = `${before}\n${last.number + 1}${last.mark} ${text}`;
  // One thing so far, a quote or a line of the person's own: item 1.
  else if (before && (!own.includes('\n') || own.startsWith('"'))) text = `1. ${before}\n2. ${text}`;
  else if (before) text = `${before}\n1. ${text}`;
  return { text, caret: text.length };
};

/** Several quotes at once; the cursor goes behind the first of them. Pure. */
export const addQuotes = (
  draft: string,
  quotes: readonly string[],
  before: readonly string[] = [],
): { text: string; caret: number } => {
  let text = draft;
  quotes.forEach((quote, i) => (text = addQuote(text, quote, [...before, ...quotes.slice(0, i)]).text));
  const first = `"${quotes[0]}" `;
  return { text, caret: text.indexOf(first, draft.trimEnd().length) + first.length };
};

/**
 * Tab in a list: the end of the next item (`step` 1) or of the one before
 * (-1), where its answer is typed; null when there is none. Pure.
 */
export const nextAnswer = (draft: string, caret: number, step: 1 | -1, quotes: readonly string[] = []): number | null => {
  const lines = withoutQuotedLines(draft, quotes).split('\n');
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

/** Does the draft hold a quote? Its box then grows with the text. Pure. */
export const isQuoting = (draft: string): boolean => /^(?:\d+[.)、]\s)?"/m.test(draft);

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
