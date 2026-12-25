/**
 * What a session has asked since the user last wrote to it, one entry per
 * question: the list above the reply box (docs/quote-reply-design.md).
 *
 * Whether words ask something is decided by `findAsk` (asks-user.ts) alone.
 * This module only finds the pieces to ask it about, because the last message
 * of a turn often holds several questions:
 *
 *   Waiting for your decision:        ← asks: each item (or table row) is an entry
 *   1. the old flag: keep or remove
 *   2. the file name
 *
 *   1. Shall I open the PR now?       ← a list with the question in it: each
 *   2. The tests are green.             item that asks is an entry
 *   3. Can I delete the old folder?
 *
 *   Which one shall I start with?     ← one entry, with its options
 *   - the parser
 *   - the importer
 *
 * Anything else is one entry, as in `codev session waiting`. When in doubt a
 * list is not taken apart. Pure.
 */
import { Ask, findAsk } from './asks-user';
import { EarlierText } from './turn-end';

export interface Asked {
  /** The item or sentence on one line, without markup. */
  text: string;
  /** The words that go between the quotation marks: found in the message as they are, but shorter. */
  quote: string;
  /** Choices listed under the question, as they can be quoted. */
  options?: string[];
}

export interface OpenQuestion extends Asked {
  /** When the turn that asked it ended, epoch ms. */
  since: number;
  /** Another session wrote after it was asked, which may have been the answer. */
  maybeAnswered?: true;
}

interface Item {
  first: number;
  last: number;
}

interface List {
  /** The line above it that is not blank; -1 without one. */
  head: number;
  items: Item[];
}

const MARK = /^(\s*)(?:[-*•]|\(?\d+[.)、]|\(?[a-zA-Z][.)])\s+/;
const FENCE = /^\s*(```|~~~)/;

/** The rows of a table that starts right under line `head`, without its header; [] when there is none. */
const rowsUnder = (lines: readonly string[], head: number): Item[] => {
  let at = head + 1;
  while (at < lines.length && !lines[at].trim()) at++;
  if (!/^\s*\|/.test(lines[at] ?? '') || !/^\s*\|[\s:|-]+\|\s*$/.test(lines[at + 1] ?? '')) return [];
  const rows: Item[] = [];
  for (at += 2; /^\s*\|/.test(lines[at] ?? ''); at++) rows.push({ first: at, last: at });
  return rows;
};

/** `| 1 | the old flag | keep it |` as "1 | the old flag | keep it", the way a selection of it is quoted. */
const rowText = (line: string): string =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => plain(cell))
    .filter(Boolean)
    .join(' | ');

/** The lists of a message, outside code. Lines indented below an item are part of it. Pure. */
export const listsIn = (lines: readonly string[]): List[] => {
  const lists: List[] = [];
  let list: (List & { indent: number }) | null = null;
  let head = -1;
  let fenced = false;
  lines.forEach((line, i) => {
    const fence = FENCE.test(line);
    if (fence) fenced = !fenced;
    if (!line.trim()) return;
    const indent = line.length - line.trimStart().length;
    const mark = fence || fenced ? null : MARK.exec(line);
    if (mark && (!list || indent <= list.indent + 1)) {
      if (!list || indent < list.indent - 1) {
        list = { head, items: [], indent };
        lists.push(list);
      }
      list.items.push({ first: i, last: i });
    } else if (list && (mark || fenced || fence || indent > list.indent)) {
      list.items[list.items.length - 1].last = i;
    } else {
      list = null;
    }
    if (!list) head = i;
  });
  return lists.map(({ head: h, items }) => ({ head: h, items }));
};

/** Text as it is read: no emphasis, code marks, link targets, bullets or numbers. "B." stays: people answer with it. */
const plain = (text: string): string =>
  text
    .replace(/^\s*(?:[-*•]|\(?\d+[.)、])\s+/, '')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Longer than most quotes people make; what is cut is still in the message. */
const MAX_QUOTE = 100;

const cut = (text: string, max = MAX_QUOTE): string => {
  const points = Array.from(text);
  if (points.length <= max) return text;
  const head = points.slice(0, max - 1).join('');
  // At a space or a comma when one is near.
  const at = Math.max(...[' ', '，', '、', '；', ','].map((c) => head.lastIndexOf(c)));
  return `${(at > head.length * 0.7 ? head.slice(0, at) : head).trimEnd()}…`;
};

/** Where each sentence of `text` starts; the dot of a choice ("A. …") ends none. */
const sentenceStarts = (text: string): number[] => [0, ...Array.from(text.matchAll(/[。！？!?](?![。！？!?)）」"'])|(?<!^[a-zA-Z])\.(?=\s)/g), (m) => m.index! + 1)];

/** Narrower than this a question ("Shall I?", "要刪嗎？") says nothing alone: the sentence before it goes along. */
const SHORT = 24;

/** A Chinese, Japanese or Korean character is as wide as two letters, and says as much. */
const widthOf = (text: string): number => Array.from(text).reduce((n, c) => n + (c > '\u2e7f' ? 2 : 1), 0);

const withLead = (question: string, text: string): string => {
  const at = text.indexOf(question);
  if (at < 0) return question;
  const end = at + question.length;
  const from = sentenceStarts(text).filter((i) => i <= at);
  let words = '';
  do words = text.slice(from.pop(), end).trim();
  while (from.length && widthOf(words) < SHORT);
  return words;
};

const askedBy = (ask: Ask, text: string): Asked => {
  let words = plain(ask.question);
  // `findAsk` ends no sentence at a full stop: only the last one asks.
  if (ask.form === 'question') words = words.slice(sentenceStarts(words).filter((i) => i < words.length).pop()).trim();
  return { text, quote: cut(withLead(words, text)) };
};

/** An item's first sentence says which one it is. */
const firstSentence = (raw: string): string => {
  const line = plain(raw.trimStart().split('\n')[0]);
  const [, next = line.length] = sentenceStarts(line);
  return cut(line.slice(0, next).trim());
};

const itemText = (lines: readonly string[], item: Item): string => lines.slice(item.first, item.last + 1).join('\n');

/** An item under "waiting for your decision": it asks, whatever its words. */
const askedByHeading = (raw: string): Asked => {
  const ask = findAsk(raw);
  const text = plain(raw);
  return ask?.form === 'question' ? askedBy(ask, text) : { text, quote: firstSentence(raw) };
};

/** `## Decisions for you`, `**Waiting for you**`, `Please decide:`: it says what the list under it is. */
const isHeading = (line: string): boolean => /^\s*#{1,6}\s/.test(line) || /[：:]\**\s*$/.test(line) || /^\s*\*\*[^*]+\*\*\s*$/.test(line);

/**
 * Everything one message asks, in the order it is written; nothing when it
 * asks nothing. `listed`: under a heading of its own ("Waiting for your
 * decision:"), which is the session's list of what is open. Pure.
 */
export const askedIn = (message: string): { asked: Asked[]; listed: boolean } => {
  const ask = findAsk(message);
  if (!ask) return { asked: [], listed: false };
  const lines = message.split('\n');
  const out: { line: number; asked: Asked }[] = [];
  let covered = false;
  let listed = false;
  for (const { head, items } of listsIn(lines)) {
    const inside = ask.line >= items[0].first && ask.line <= items[items.length - 1].last;
    const heading = head >= 0 && isHeading(lines[head]) && findAsk(lines[head])?.form === 'request';
    if (heading) {
      covered ||= inside || ask.line === head;
      listed ||= items.length > 1;
      for (const item of items) out.push({ line: item.first, asked: askedByHeading(itemText(lines, item)) });
    } else if (inside) {
      covered = true;
      for (const item of items) {
        const raw = itemText(lines, item);
        const own = findAsk(raw);
        if (own) out.push({ line: item.first, asked: askedBy(own, plain(raw)) });
      }
      if (!out.length) covered = false;
    } else if (head === ask.line && items.length > 1 && plain(lines[head]).endsWith(plain(ask.question))) {
      covered = true;
      const options = items.map((item) => firstSentence(lines[item.first]));
      out.push({ line: head, asked: { ...askedBy(ask, plain(lines[head])), options } });
    }
  }
  if (!covered && ask.form === 'request' && isHeading(lines[ask.line])) {
    const rows = rowsUnder(lines, ask.line).map((row) => ({ line: row.first, text: rowText(lines[row.first]) }));
    for (const { line, text } of rows) out.push({ line, asked: { text, quote: cut(text) } });
    covered = rows.length > 0;
    listed ||= rows.length > 1;
  }
  if (!covered) out.push({ line: ask.line, asked: askedBy(ask, plain(lines[ask.line])) });
  return { asked: out.sort((a, b) => a.line - b.line).map((o) => o.asked), listed };
};

/** Pairs of neighbouring letters, without spaces and punctuation: works for text without spaces too. */
const pairsOf = (text: string): Set<string> => {
  const letters = Array.from(text.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase());
  return new Set(letters.map((c, i) => c + (letters[i + 1] ?? '')));
};

/** Is it the same question in slightly other words? */
const alike = (a: Set<string>, b: Set<string>): boolean => {
  let shared = 0;
  for (const pair of a) if (b.has(pair)) shared++;
  return (2 * shared) / (a.size + b.size) >= 0.6;
};

/**
 * The questions of several turns, oldest first; `said` is newest first, as
 * the transcript is read. A loop asks the same thing turn after turn:
 *   - one asked again is listed once, where it was asked last;
 *   - the session's own list of what is open replaces everything before it.
 * Pure.
 */
export const openQuestions = (said: readonly EarlierText[]): OpenQuestion[] => {
  const seen: Set<string>[] = [];
  const out: OpenQuestion[] = [];
  for (const { text, at, peerSince } of said) {
    const { asked, listed } = askedIn(text);
    const fresh = asked.filter((q) => {
      const pairs = pairsOf(q.quote);
      if (seen.some((s) => alike(s, pairs))) return false;
      seen.push(pairs);
      return true;
    });
    out.unshift(...fresh.map((q) => ({ ...q, since: at, ...(peerSince ? { maybeAnswered: true as const } : {}) })));
    if (listed) break;
  }
  return out;
};
