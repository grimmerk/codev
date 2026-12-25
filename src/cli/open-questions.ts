/**
 * What a session has asked since the user last wrote to it, one entry per
 * question: the list above the reply box (docs/quote-reply-design.md).
 *
 * Whether words ask something is decided by `findAsk` (asks-user.ts) alone.
 * This module only finds the pieces to ask it about, because the last message
 * of a turn often holds several questions:
 *
 *   Waiting for your decision:        ← asks: each item, table row or
 *   1. the old flag: keep or remove      sub-heading under it is an entry
 *   2. the file name
 *
 *   1. Shall I open the PR now?       ← the list with the question in it, or
 *   2. The tests are green.              one in which every item asks: each
 *   3. Can I delete the old folder?      item that asks is an entry
 *
 *   Which one shall I start with?     ← one entry, with its choices
 *   - the parser
 *   - the importer
 *
 * Anything else is one entry, as in `codev session waiting`. When in doubt a
 * message is not taken apart. Pure.
 */
import { findAsk } from './asks-user';
import { EarlierText } from './turn-end';

export interface Asked {
  /** The item or sentence on one line, as it is displayed. */
  text: string;
  /** The words that go between the quotation marks: the same words, but fewer. */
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

/** More entries than this say nothing to anybody; and work on a hostile text ends. */
const MAX_PER_MESSAGE = 30;
const MAX_ENTRIES = 60;
/** Of a very long message, its end. */
const MAX_MESSAGE_CHARS = 40_000;
/** Of a very long item or line, its beginning. */
const MAX_ITEM_CHARS = 1000;

// ── Text ───────────────────────────────────────────────────────────────────

const BULLET = /^\s*(?:[-*•+]\s+|[(（]?\d{1,2}[.)、）](?!\d)\s*)(?:\[[ xX]\]\s+)?/;

/**
 * Markdown as it is displayed: no emphasis, code marks, link targets, bullets
 * or numbers, and what stands in code untouched. "B." stays: people answer
 * with it.
 */
const plain = (markdown: string): string => {
  const code: string[] = [];
  return markdown
    .slice(0, MAX_ITEM_CHARS)
    .replace(/[\ue000\ue001]/g, '')
    .replace(BULLET, '')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _marks, text) => `\ue000${code.push(text.trim()) - 1}\ue001`)
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=\S)\*(?![\w*])/g, '$1')
    .replace(/(?<![\w_])_(?=[^\s_])([^_\n]+?)(?<=\S)_(?![\w_])/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, '$1')
    .replace(/\ue000(\d+)\ue001/g, (_, i) => code[Number(i)] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
};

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
const sentenceStarts = (text: string): number[] =>
  [0, ...Array.from(text.matchAll(/(?<=\S)[。！？!?](?![。！？!?)）」"'\w=&/.])|(?<!^[a-zA-Z])\.(?=\s)/g), (m) => m.index! + 1)].filter((i) => i < text.length);

const sentences = (text: string): { start: number; end: number }[] => {
  const starts = sentenceStarts(text);
  return starts.map((start, i) => ({ start, end: starts[i + 1] ?? text.length }));
};

/** Pairs of neighbouring letters, without spaces and punctuation: works for text without spaces too. */
const pairsOf = (text: string): Set<string> => {
  const letters = Array.from(text.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase());
  return new Set(letters.map((c, i) => c + (letters[i + 1] ?? '')));
};

/** The part of its pairs that two texts share, 0 to 1. */
const shared = (a: Set<string>, b: Set<string>): number => {
  let both = 0;
  for (const pair of a) if (b.has(pair)) both++;
  return a.size + b.size ? (2 * both) / (a.size + b.size) : 0;
};

/** Narrower than this a question ("Shall I?", "要刪嗎？") says nothing alone: the sentence before it goes along. */
const SHORT = 24;

/** A Chinese, Japanese or Korean character is as wide as two letters, and says as much. */
const widthOf = (text: string): number => Array.from(text).reduce((n, c) => n + (c > '\u2e7f' ? 2 : 1), 0);

/**
 * The sentence of `text` that `question` is: `findAsk` hands its own cleaned
 * copy back, without links, so it is looked up in the text as displayed.
 */
const quoteOf = (question: string, text: string): string => {
  const all = sentences(text);
  // Its last sentence asks; it ends no sentence at a full stop.
  const own = plain(question);
  const asks = pairsOf(own.slice(sentenceStarts(own).pop()));
  let best = 0;
  all.forEach((s, i) => {
    if (shared(pairsOf(text.slice(s.start, s.end)), asks) >= shared(pairsOf(text.slice(all[best].start, all[best].end)), asks)) best = i;
  });
  let from = best;
  const words = () => text.slice(all[from].start, all[best].end).trim();
  while (from > 0 && widthOf(words()) < SHORT) from--;
  return cut(words());
};

const firstSentence = (markdown: string): string => {
  const line = plain(markdown.trimStart().split('\n')[0]);
  const [first] = sentences(line);
  return cut(line.slice(0, first?.end).trim());
};

// ── The shape of a message ─────────────────────────────────────────────────

interface Item {
  first: number;
  last: number;
}

interface List {
  /** The line above it that is not blank; -1 without one. */
  head: number;
  items: Item[];
}

const MARK = /^(\s*)(?:[-*•+]\s+|[(（]?\d{1,2}[.)、）](?!\d)\s*\S|[(（]?[a-zA-Z][.)）]\s+)/;
/** Opens or closes a code block; ```` ```npm test``` ```` on one line does neither. */
const FENCE = /^\s*(```|~~~)(?!.*\1)/;

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** Which lines stand in a code block. */
const codeLines = (lines: readonly string[]): boolean[] => {
  let fenced = false;
  return lines.map((line) => {
    const fence = FENCE.test(line);
    if (fence) fenced = !fenced;
    return fence || fenced;
  });
};

/** The lists of a message, outside code. Lines indented below an item are part of it. Pure. */
export const listsIn = (lines: readonly string[], code = codeLines(lines)): List[] => {
  const lists: List[] = [];
  let list: (List & { indent: number }) | null = null;
  let head = -1;
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const indent = indentOf(line);
    const mark = !code[i] && !isLabel(line) && MARK.test(line);
    if (mark && (!list || indent <= list.indent + 1)) {
      if (!list || indent < list.indent - 1) {
        list = { head, items: [], indent };
        lists.push(list);
      }
      list.items.push({ first: i, last: i });
    } else if (list && (mark || code[i] || indent > list.indent)) {
      list.items[list.items.length - 1].last = i;
    } else {
      list = null;
    }
    if (!list) head = i;
  });
  return lists.map(({ head: h, items }) => ({ head: h, items }));
};

/** The items of a list at every level, each up to the next one. */
const flat = (lines: readonly string[], list: List, code: readonly boolean[]): Item[] => {
  const out: Item[] = [];
  for (let i = list.items[0].first; i <= list.items[list.items.length - 1].last; i++) {
    if (!code[i] && MARK.test(lines[i])) out.push({ first: i, last: i });
    else if (lines[i].trim()) out[out.length - 1].last = i;
  }
  return out;
};

/** The body rows of the tables in lines `from` to `to`. */
const rowsIn = (lines: readonly string[], from: number, to: number): number[] => {
  const rows: number[] = [];
  for (let i = from; i < to; i++) {
    if (!/^\s*\|/.test(lines[i]) || !/^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) continue;
    for (i += 2; i < to && /^\s*\|/.test(lines[i]); i++) rows.push(i);
  }
  return rows;
};

/** `| 1 | the old flag | keep it |` as "1 | the old flag | keep it", the way a selection of it is quoted. */
const rowText = (line: string): string =>
  line
    .slice(0, MAX_ITEM_CHARS)
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => plain(cell.replace(/\\\|/g, '|')))
    .filter(Boolean)
    .join(' | ');

const levelOf = (line: string): number => /^\s*(#{1,6})\s/.exec(line)?.[1].length ?? 0;
/** A line that is only bold text: people write headings that way. */
const isLabel = (line: string): boolean => /^\s*\*\*[^*]+\*\*\s*[：:]?\s*$/.test(line);

/** Is this line a title that asks for a decision: "## Waiting for you", "**等你決定**", "Please decide:"? */
const asksForDecision = (line: string): boolean => {
  if (!levelOf(line) && !isLabel(line) && !/[：:]\**\s*$/.test(line)) return false;
  // Of "I need your ok for the merge. What is in it:" the last words are the title.
  const text = plain(line);
  return findAsk(text.slice(sentenceStarts(text).pop()))?.form === 'request' && !CHOOSE.test(text);
};

/** Asks for one of the things under it, not for a decision on each. */
const CHOOSE = /選(?:哪|一|擇)|哪(?:一|個|些|種)|\b(?:choose|pick|which|select)\b/i;

/** Where the section of the title in line `at` ends. */
const sectionEnd = (lines: readonly string[], at: number, code: readonly boolean[], list: List | undefined): number => {
  const level = levelOf(lines[at]);
  // "Please decide:" is about the list right under it.
  if (!level && !isLabel(lines[at])) return list ? list.items[list.items.length - 1].last + 1 : lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    if (code[i]) continue;
    const here = levelOf(lines[i]);
    // A bold title ends at the next one: what follows is another matter.
    if (level ? here > 0 && here <= level : here > 0 || isLabel(lines[i])) return i;
  }
  return lines.length;
};

// ── The entries ────────────────────────────────────────────────────────────

/**
 * Everything one message asks, in the order it is written; nothing when it
 * asks nothing. `listed`: under a title of its own ("Waiting for your
 * decision"), which is the session's list of what is open. Pure.
 */
export const askedIn = (message: string): { asked: Asked[]; listed: boolean } => {
  const said = message.slice(-MAX_MESSAGE_CHARS).replace(/\r\n?/g, '\n');
  const ask = findAsk(said);
  if (!ask) return { asked: [], listed: false };
  const lines = said.split('\n');
  const code = codeLines(lines);
  const lists = listsIn(lines, code);
  const raw = (item: Item) => lines.slice(item.first, item.last + 1).join('\n').slice(0, MAX_ITEM_CHARS);
  const out = new Map<number, Asked>();
  /** Lines whose questions are in `out`, or are details of one that is. */
  const taken: boolean[] = [];
  const take = (from: number, to: number) => {
    for (let i = from; i < to; i++) taken[i] = true;
  };
  const add = (line: number, asked: Asked) => {
    if (out.size < MAX_PER_MESSAGE && asked.quote) out.set(line, asked);
  };
  /** Under a title that asks: an entry, whatever its words. */
  const waits = (item: Item) => {
    const own = findAsk(raw(item));
    const text = plain(raw(item));
    add(item.first, { text, quote: own?.form === 'question' ? quoteOf(own.question, text) : firstSentence(raw(item)) });
  };
  const choices = (list: List) => {
    const text = plain(lines[list.head]);
    add(list.head, { text, quote: quoteOf(findAsk(text)?.question ?? text, text), options: list.items.slice(0, MAX_PER_MESSAGE).map((i) => firstSentence(lines[i.first])) });
    take(list.head, list.items[list.items.length - 1].last + 1);
  };
  /** Is the question at the end of the line above the list, and the list what one can answer? */
  const isChoice = (list: List): boolean => {
    if (list.head < 0 || list.items.length < 2) return false;
    const text = plain(lines[list.head]);
    const last = findAsk(text.slice(sentenceStarts(text).pop()));
    return !!last && (last.form === 'question' || CHOOSE.test(text));
  };

  let listed = false;
  lines.forEach((line, at) => {
    if (taken[at] || code[at] || !asksForDecision(line)) return;
    const below = lists.filter((l) => l.items[0].first > at);
    const end = sectionEnd(lines, at, code, below.find((l) => l.head === at));
    const inside = below.filter((l) => l.items[0].first < end);
    const before = out.size;
    // Labels under the title, each with its explanation: they are the entries.
    const labels = lines.flatMap((l, i) => (i > at && i < end && !code[i] && (levelOf(l) > 0 || isLabel(l)) ? [i] : []));
    if (labels.length > 1) {
      labels.forEach((i, n) => {
        const text = plain(raw({ first: i, last: (labels[n + 1] ?? end) - 1 }));
        add(i, { text, quote: cut(plain(lines[i])) });
      });
    } else {
      for (const list of inside) if (isChoice(list) && list.head !== at) choices(list); else list.items.forEach(waits);
      for (const row of rowsIn(lines, at + 1, end)) add(row, { text: rowText(lines[row]), quote: cut(rowText(lines[row])) });
    }
    if (out.size === before) return; // a title with a sentence under it: found below, as anything else
    listed ||= out.size - before > 1;
    take(at, end);
  });

  for (const list of lists) {
    const from = list.items[0].first;
    if (taken[from]) continue;
    const holdsTheAsk = ask.line >= from && ask.line <= list.items[list.items.length - 1].last;
    if (!holdsTheAsk && ask.line === list.head && isChoice(list)) {
      choices(list);
      continue;
    }
    const items = flat(lines, list, code).slice(0, MAX_PER_MESSAGE);
    const asking = items.flatMap((item) => {
      const own = findAsk(raw(item));
      return own ? [{ item, own }] : [];
    });
    // Without the message's own question in it, only a list of nothing but questions.
    if (!holdsTheAsk && !(asking.length > 1 && asking.length === items.length && asking.every((a) => a.own.form === 'question'))) continue;
    for (const { item, own } of asking) {
      const text = plain(raw(item));
      add(item.first, { text, quote: quoteOf(own.question, text) });
    }
    if (asking.length) take(from, list.items[list.items.length - 1].last + 1);
  }

  if (!taken[ask.line]) {
    const text = plain(lines[ask.line]);
    // A title alone ("等你決定") says nothing: the line under it goes along.
    const next = lines.slice(ask.line + 1).find((l) => l.trim());
    const whole = widthOf(text) < SHORT && ask.form === 'request' && next ? `${text} ${plain(next)}` : text;
    add(ask.line, whole === text ? { text, quote: quoteOf(ask.question, text) } : { text: whole, quote: firstSentence(next!) });
  }
  return { asked: [...out].sort(([a], [b]) => a - b).map(([, asked]) => asked), listed };
};

/** Words that say how something is asked, not what. */
const FILLER = new Set('a an and are as at be can could do for i in is it me my now of on or please shall should so that the this to want we will would you your'.split(' '));

interface Subject {
  pairs: Set<string>;
  /** `4242` of "#4242", "PR 4242": what the question is about. */
  numbers: string;
  /** Names, numbers and words in Latin letters. */
  words: Set<string>;
}

const subjectOf = (text: string): Subject => ({
  pairs: pairsOf(text),
  numbers: [...new Set(text.match(/(?<=#|\b(?:PR|issue|MR)\s?)\d{2,}/gi) ?? [])].sort().join(),
  words: new Set(
    (text.match(/[a-z0-9][\w./#-]*/gi) ?? [])
      .map((w) => w.replace(/[./-]+$/, ''))
      // A capital letter alone is a name ("folder B", "方案 A"), except for "I".
      .filter((w) => /^[A-HJ-Z]$/.test(w) || !FILLER.has(w.toLowerCase()))
      .map((w) => w.toLowerCase()),
  ),
});

/**
 * Is it the same question in other words? In slightly other ones, but not when
 * each names something the other does not: PR 12 and PR 13, `parser-a` and
 * `parser-b`. In quite other ones when both are about the same pull request or
 * issue and one says little more than the other.
 */
const alike = (a: Subject, b: Subject): boolean => {
  if (a.numbers && a.numbers === b.numbers) {
    const both = [...a.pairs].filter((p) => b.pairs.has(p)).length;
    if (both / Math.min(a.pairs.size, b.pairs.size) >= 0.5) return true;
  }
  const only = (x: Subject, y: Subject) => [...x.words].some((w) => !y.words.has(w));
  return shared(a.pairs, b.pairs) >= 0.6 && !(only(a, b) && only(b, a));
};

/**
 * The questions of several turns, oldest first; `said` is newest first, as
 * the transcript is read. A loop asks the same thing turn after turn:
 *   - one asked again is listed once, where it was asked last;
 *   - the session's own list of what is open replaces everything before it.
 * Pure.
 */
export const openQuestions = (said: readonly EarlierText[]): OpenQuestion[] => {
  const seen: Subject[] = [];
  const out: OpenQuestion[] = [];
  for (const { text, at, peerSince } of said) {
    if (out.length >= MAX_ENTRIES) break;
    const { asked, listed } = askedIn(text);
    // Two questions of one message are two, however alike they look.
    const fresh = asked.map((q) => ({ q, subject: subjectOf(q.quote) })).filter(({ subject }) => !seen.some((s) => alike(s, subject)));
    seen.push(...fresh.map((f) => f.subject));
    out.unshift(...fresh.map(({ q }) => ({ ...q, since: at, ...(peerSince ? { maybeAnswered: true as const } : {}) })));
    if (listed) break;
  }
  return out;
};
