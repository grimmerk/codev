/**
 * Decide mode: which card is on screen, and what became of the others
 * (docs/decide-design.md). The cards are the items of "Waiting for you"; the
 * list goes on being read while someone decides, and `follow` keeps up. Pure.
 */
import type { TranscriptItem } from '../cli/transcript-pages';
import { offsetOf } from '../session-panel/panel-view';
import { itemKey, WaitingItem } from '../waiting-view/waiting-view';

/**
 * - `sending`: the reply is on its way, and the next card came already;
 * - `later`: for another round;
 * - `away`: put away in the list, until the session asks something else;
 * - `gone`: the session does not wait for this any more.
 */
export type CardState = 'open' | 'sending' | 'sent' | 'later' | 'away' | 'gone';

export interface Card {
  /** Stays when the session asks something else before it was answered. */
  id: string;
  item: WaitingItem;
  state: CardState;
  /** Why its reply was not sent. */
  problem?: string;
}

export interface Queue {
  cards: Card[];
  /** The card on screen; null: none is left, or none came yet. */
  at: string | null;
}

/** One question of one session: a newer one of the same session is another. */
const askOf = (i: WaitingItem): string => `${itemKey(i)} ${i.kind} ${i.since}`;

/** A usage limit asks for nothing but time. */
export const isDecision = (i: WaitingItem): boolean => !i.putAway && i.kind !== 'usage-limit';

/** Changes when `follow` has something to do. */
export const signature = (items: readonly WaitingItem[]): string => items.filter(isDecision).map(askOf).join('\n');

export const cardAt = (q: Queue): Card | null => q.cards.find((c) => c.id === q.at) ?? null;

/** From `first` on, or from the top. */
export const startQueue = (items: readonly WaitingItem[], first?: WaitingItem): Queue => {
  const cards = items.filter(isDecision).map((item, n): Card => ({ id: `card-${n}`, item, state: 'open' }));
  const at = (first && cards.find((c) => askOf(c.item) === askOf(first))) ?? cards[0];
  return { cards, at: at?.id ?? null };
};

/** The next open card after the one on screen, then those before it; null when none is left. */
export const next = (q: Queue): Queue => {
  const i = q.cards.findIndex((c) => c.id === q.at);
  const open = [...q.cards.slice(i + 1), ...q.cards.slice(0, Math.max(0, i))].find((c) => c.state === 'open');
  return { ...q, at: open?.id ?? null };
};

/** The card before this one, whatever became of it. */
export const back = (q: Queue): Queue => {
  const i = q.at === null ? q.cards.length : q.cards.findIndex((c) => c.id === q.at);
  const before = q.cards.slice(0, i).reverse().find((c) => c.state !== 'gone');
  return before ? { ...q, at: before.id } : q;
};

export const goTo = (q: Queue, id: string): Queue => ({ ...q, at: id });

const change = (q: Queue, id: string, to: (c: Card) => Card): Queue => ({ ...q, cards: q.cards.map((c) => (c.id === id ? to(c) : c)) });

export const mark = (q: Queue, id: string, state: CardState): Queue => change(q, id, ({ item }) => ({ id, item, state }));

/** What came of a reply. One that did not arrive opens its card again, wherever the person is by now. */
export const settle = (q: Queue, id: string, problem: string | null): Queue =>
  change(q, id, (c) => (problem === null ? { id, item: c.item, state: 'sent' } : c.state === 'sending' ? { ...c, state: 'open', problem } : c));

/** Another round through what was left for later. */
export const again = (q: Queue): Queue => {
  const cards = q.cards.map((c): Card => (c.state === 'later' ? { ...c, state: 'open' } : c));
  return next({ cards, at: null });
};

/** The list was read again. */
export const follow = (q: Queue, items: readonly WaitingItem[]): Queue => {
  const asks = new Map(items.filter(isDecision).map((i) => [itemKey(i), i]));
  const waits = (c: Card) => c.state === 'open' || c.state === 'later' || c.state === 'gone';
  const cards = q.cards.map((c): Card => {
    const item = asks.get(itemKey(c.item));
    // Read a moment before the reply arrived, it is still in the list.
    if (item && askOf(item) === askOf(c.item)) asks.delete(itemKey(item));
    if (!waits(c)) return c;
    if (!item) return { ...c, state: 'gone' };
    asks.delete(itemKey(item));
    return { ...c, item, state: c.state === 'gone' || askOf(item) !== askOf(c.item) ? 'open' : c.state };
  });
  // New ones come last: nothing moves under the person's hands.
  for (const item of asks.values()) cards.push({ id: `card-${cards.length}`, item, state: 'open' });
  const all = { ...q, cards };
  return q.cards.length ? all : next(all);
};

/** `3 of 7`, without those that went away by themselves. */
export const position = (q: Queue): { n: number; of: number } => {
  const counted = q.cards.filter((c) => c.state !== 'gone' || c.id === q.at);
  return { n: counted.findIndex((c) => c.id === q.at) + 1, of: counted.length };
};

export const count = (q: Queue, state: CardState): number => q.cards.filter((c) => c.state === state).length;

/**
 * The next card can come while the reply is still on its way: it is typed
 * into a terminal, or handed to a background session, and nothing is asked.
 * A session that does not run is asked about first, and so is one whose reply
 * came back.
 */
export const canGoOn = (c: Card): boolean => c.item.session.live !== false && !c.problem;

/** Nothing the session does: what Claude Code notes beside a finished turn. */
const isNote = (i: TranscriptItem): boolean => i.kind === 'turn' || (i.kind === 'note' && (!i.label || i.label === 'Recap'));

/**
 * Why an answer may come too late: the person wrote to the session after it
 * asked, somewhere else, or it went on by itself while the card was open.
 */
export const wentOn = (
  items: readonly TranscriptItem[],
  /** When it asked, epoch ms (0: unknown), and the end of the transcript when the card opened. */
  asked: { since: number; end: number | null },
): string | null => {
  if (items.some((i) => i.kind === 'user' && asked.since > 0 && Date.parse(i.timestamp) > asked.since)) return 'You have written to it since it asked this.';
  const later = asked.end === null ? [] : items.filter((i) => offsetOf(i.id) >= asked.end! && !isNote(i));
  if (later.some((i) => i.kind === 'user')) return 'You have written to it since this card opened.';
  return later.length ? 'It has gone on since this card opened.' : null;
};
