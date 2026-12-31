/**
 * Decide mode: which card is on screen, and what became of the others
 * (docs/decide-design.md). The cards are the items of "Waiting for you"; the
 * list goes on being read while someone decides, and `follow` keeps up. Pure.
 */
import type { TranscriptItem } from '../cli/transcript-pages';
import { offsetOf } from '../session-panel/panel-view';
import { itemKey, WaitingItem } from '../waiting-view/waiting-view';

/** Why a card takes no typed reply. */
export const AT_PROMPT = 'It waits at a prompt: answer that in its terminal';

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
  /** Why its reply was not sent; over with the next try. */
  problem?: string;
  /** It may have arrived all the same. */
  unsure?: boolean;
  /** A reply came back once: the next one is waited for. */
  cameBack?: true;
}

export interface Queue {
  cards: Card[];
  /** The card on screen; null: none is left, or none came yet. */
  at: string | null;
  /** Every question the list has had: only one that is not in here is new. */
  seen: ReadonlySet<string>;
}

/** One question of one session: a newer one of the same session is another. */
const askOf = (i: WaitingItem): string => `${itemKey(i)} ${i.kind} ${i.since}`;

/** A usage limit asks for nothing but time. */
export const isDecision = (i: WaitingItem): boolean => !i.putAway && i.kind !== 'usage-limit';

/** An answer can arrive when its round is long over: no card of another round has its id. */
let serial = 0;
const cardFor = (item: WaitingItem): Card => ({ id: `card-${++serial}`, item, state: 'open' });

/** Changes when `follow` has something to do. */
export const signature = (items: readonly WaitingItem[]): string => items.filter(isDecision).map(askOf).join('\n');

export const cardAt = (q: Queue): Card | null => q.cards.find((c) => c.id === q.at) ?? null;

/** Those the list shows, from `first` on or from the top; `all` are also the folded ones, and what a search hides. */
export const startQueue = (shown: readonly WaitingItem[], all: readonly WaitingItem[] = shown, first?: WaitingItem): Queue => {
  const cards = shown.filter(isDecision).map(cardFor);
  const at = (first && cards.find((c) => askOf(c.item) === askOf(first))) ?? cards[0];
  return { cards, at: at?.id ?? null, seen: new Set(all.map(askOf)) };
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

/** Waits for an answer still, as far as the queue knows. */
const isPending = (c: Card): boolean => c.state === 'open' || c.state === 'later' || c.state === 'gone';

/**
 * What came of a reply. One that did not arrive opens its card again, wherever
 * the person is by now; when the session has asked something else meanwhile,
 * the card of that question has it, since both have one reply box.
 */
export const settle = (q: Queue, id: string, problem: string | null, unsure = false): Queue => {
  if (problem === null) return mark(q, id, 'sent');
  const card = q.cards.find((c) => c.id === id);
  const newer = card && q.cards.find((c) => c.id !== id && isPending(c) && c.state !== 'gone' && itemKey(c.item) === itemKey(card.item));
  if (newer) return change(mark(q, id, 'gone'), newer.id, (c) => ({ ...c, state: 'open', problem, unsure, cameBack: true }));
  return change(q, id, (c) => ({ ...c, state: 'open', problem, unsure, cameBack: true }));
};

/** Its reply is sent once more. */
export const retry = (q: Queue, id: string): Queue => change(q, id, ({ problem: _, unsure: __, ...c }) => c);

/** Its reply was refused while it was on screen, which says why itself. */
export const reopen = (q: Queue, id: string): Queue => change(q, id, (c) => (c.state === 'sending' ? { ...c, state: 'open' } : c));

/** Another round through what was left for later. */
export const again = (q: Queue): Queue => {
  const cards = q.cards.map((c): Card => (c.state === 'later' ? { ...c, state: 'open' } : c));
  return next({ ...q, cards, at: null });
};

/**
 * The list was read again: all of it, folded or not. `isWhole`: every account
 * answered; else nobody knows whether a session that is missing still waits.
 */
export const follow = (q: Queue, all: readonly WaitingItem[], isWhole = true): Queue => {
  const asks = new Map(all.filter(isDecision).map((i) => [itemKey(i), i]));
  // From the last to the first: of two cards of one session the later has its newest question.
  const cards = [...q.cards].reverse().map((c): Card => {
    const item = asks.get(itemKey(c.item));
    // Read a moment before the reply arrived, it is still in the list.
    if (item && askOf(item) === askOf(c.item)) asks.delete(itemKey(item));
    if (!isPending(c)) return c;
    if (!item) return isWhole ? { ...c, state: 'gone' } : c;
    asks.delete(itemKey(item));
    return { ...c, item, state: c.state === 'gone' || askOf(item) !== askOf(c.item) ? 'open' : c.state };
  });
  cards.reverse();
  // New ones come last: nothing moves under the person's hands. What was
  // folded or did not match the search at the start is not new.
  for (const item of asks.values()) if (!q.seen.has(askOf(item))) cards.push(cardFor(item));
  const after = { cards, at: q.at, seen: new Set([...q.seen, ...all.map(askOf)]) };
  return q.cards.length ? after : next(after);
};

/** `3 of 7`, without those that went away by themselves. */
export const position = (q: Queue): { n: number; of: number } => {
  const counted = q.cards.filter((c) => c.state !== 'gone' || c.id === q.at);
  return { n: counted.findIndex((c) => c.id === q.at) + 1, of: counted.length };
};

export const count = (q: Queue, state: CardState): number => q.cards.filter((c) => c.state === state).length;

/**
 * The other account that has a session with the same id, when its card is
 * before this one and not done with. Drafts and replies on their way are kept
 * by session id, so only one of the two at a time can be answered from its card.
 */
export const twinOf = (q: Queue, card: Card): string | null => {
  const { sessionId, account } = card.item.session;
  const first = q.cards.find((c) => c.item.session.sessionId === sessionId && c.state !== 'gone' && c.state !== 'sent');
  return first && first.item.session.account !== account ? first.item.session.account : null;
};

/**
 * The next card can come while the reply is still on its way: it is typed
 * into a terminal, or handed to a background session, and nothing is asked.
 * A session that does not run is asked about first, and so is one whose reply
 * came back.
 */
export const canGoOn = (c: Card): boolean => c.item.session.live !== false && !c.cameBack;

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
