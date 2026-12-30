/** Decide mode: "Waiting for you", one card at a time. switcher-ui.tsx calls it once. */
import { ReactNode, useEffect, useRef, useState } from 'react';

import { countUse } from '../count-use';
import { sendsInFlight } from '../reply-drafts';
import type { ReplyResult } from '../session-reply';
import type { ListViewSession } from '../session-list-view';
import { itemKey, WaitingItem } from '../waiting-view/waiting-view';
import { again, back, canGoOn, Card, follow, goTo, mark, next, Queue, reopen, retry, settle, signature, startQueue } from './decide-queue';
import { CardInfo, DecideView, LostReplies, LostReply } from './DecideView';

export interface DecideHost {
  /** The rows of "Waiting for you" as the list shows them; null while it is not open. */
  rows: readonly ListViewSession[] | null;
  /** Everything in it, also what is folded or does not match the search. */
  items: readonly WaitingItem[] | null;
  /** What could not be looked at; with one, the list may miss sessions. */
  warnings: readonly string[];
  /** The row of an item that the list does not show. */
  rowFor: (item: WaitingItem) => ListViewSession;
  /** Nothing has been read yet. */
  loading: boolean;
  error: string | null;
  openList: () => void;
  infoOf: (row: ListViewSession) => CardInfo;
  setAway: (item: WaitingItem, on: boolean) => void;
  openSession: (row: ListViewSession) => void;
  /** The whole conversation (⌘O), where a reply that was refused still stands. */
  openConversation: (row: ListViewSession) => void;
  restoreFocus: () => void;
}

const waits = (row: ListViewSession): WaitingItem => row.__waiting as WaitingItem;
const NOTHING: Queue = { cards: [], at: null, seen: new Set() };
const titleOf = (c: Card) => c.item.session.title || c.item.session.sessionId.slice(0, 8);

export const useDecide = (host: DecideHost): { isOpen: boolean; start: (from?: WaitingItem) => void; layer: ReactNode } => {
  const [open, setOpen] = useState(false);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  /** Replies that were refused when their card was gone. They stay until someone has seen them. */
  const [lost, setLost] = useState<LostReply[]>([]);
  const first = useRef<WaitingItem | undefined>(undefined);
  /** The rows of sessions that left the list, for the card that is still on screen. */
  const rowOf = useRef(new Map<string, ListViewSession>());
  // As they are now, for an answer that arrives later.
  const nowRef = useRef({ open, queue });
  nowRef.current = { open, queue };

  for (const row of host.rows ?? []) rowOf.current.set(itemKey(waits(row)), row);
  const rowOfCard = (card: Card) => rowOf.current.get(itemKey(card.item)) ?? host.rowFor(card.item);
  const isWhole = !host.warnings.length;
  const state = open && host.rows && host.items && !host.loading ? `${isWhole} ${signature(host.items)}` : null;
  useEffect(() => {
    if (state === null || !host.rows || !host.items) return;
    const { rows, items } = host;
    setQueue((q) => (q ? follow(q, items, isWhole) : startQueue(rows.map(waits), items, first.current)));
  }, [state]);

  const act = (change: (q: Queue) => Queue) => setQueue((q) => q && change(q));
  const lose = (card: Card, problem: string, unsure: boolean) =>
    setLost((all) => [...all.filter((l) => l.key !== itemKey(card.item)), { key: itemKey(card.item), item: card.item, title: titleOf(card), problem, unsure }]);

  const close = () => {
    for (const c of nowRef.current.queue?.cards ?? []) if (c.problem) lose(c, c.problem, !!c.unsure);
    setOpen(false);
  };
  // Another tab or another scope: the person went there.
  const listOpen = host.rows !== null;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && wasOpen.current && !listOpen) close();
    wasOpen.current = listOpen;
  }, [open, listOpen]);

  useEffect(() => {
    if (!said) return undefined;
    const timer = setTimeout(() => setSaid(null), 4000);
    return () => clearTimeout(timer);
  }, [said]);

  /** What came of a reply, wherever the person is by now; null: it arrived. `unsure`: it may have, all the same. */
  const answered = (card: Card, problem: string | null, unsure = false) => {
    const now = nowRef.current;
    const isHere = now.open && !!now.queue?.cards.some((c) => c.id === card.id);
    if (problem === null) {
      act((q) => settle(q, card.id, null));
      if (isHere) setSaid(`✓ Sent to “${titleOf(card)}”`);
    } else if (!isHere) lose(card, problem, unsure);
    // On screen, the card itself says it, with what can be done about it.
    else act((q) => (q.at === card.id ? reopen(q, card.id) : settle(q, card.id, problem, unsure)));
  };

  const onSending = (card: Card) => {
    const flight = sendsInFlight.get(card.item.session.sessionId);
    if (!flight) return;
    setLost((all) => all.filter((l) => l.key !== itemKey(card.item)));
    act((q) => {
      if (!canGoOn(card)) return retry(q, card.id);
      const sending = mark(q, card.id, 'sending');
      return q.at === card.id ? next(sending) : sending;
    });
    void flight.done.then((answer) => {
      const result = answer as ReplyResult | null;
      answered(card, result?.ok ? null : (result?.message ?? 'No answer from CodeV.'), !result || !!result.maybeDelivered);
    });
  };

  const dismiss = (key: string) => setLost((all) => all.filter((l) => l.key !== key));
  const show = (l: LostReply) => {
    host.openConversation(rowOf.current.get(itemKey(l.item)) ?? host.rowFor(l.item));
    dismiss(l.key);
  };

  return {
    isOpen: open,
    start: (from) => {
      countUse('decide.open');
      first.current = from;
      setQueue(null);
      setSaid(null);
      wasOpen.current = false; // until the list has come
      host.openList();
      setOpen(true);
    },
    layer: !open ? (
      <LostReplies lost={lost} onShow={show} onDismiss={dismiss} />
    ) : (
      <DecideView
        queue={queue ?? NOTHING}
        loading={!queue && !host.error}
        error={host.error}
        more={host.items?.length ?? 0}
        warning={host.warnings[0] ?? null}
        said={said}
        lost={lost}
        info={(card) => host.infoOf(rowOfCard(card))}
        actions={{
          onSending,
          onHeld: answered,
          onSent: (card) => act((q) => (q.at === card.id ? next(mark(q, card.id, 'sent')) : q)),
          onLater: () => act((q) => next(q.at && q.cards.some((c) => c.id === q.at && c.state === 'open') ? mark(q, q.at, 'later') : q)),
          onBack: () => act(back),
          onPutAway: (card) => {
            if (!card.item.since) return;
            host.setAway(card.item, true);
            act((q) => next(mark(q, card.id, 'away')));
          },
          onOpenSession: (card) => host.openSession(rowOfCard(card)),
          onGoTo: (id) => act((q) => goTo(q, id)),
          onAgain: () => act(again),
          onNext: () => act(next),
          // It stays until someone has seen it, with the cards open or closed.
          onNote: (card, note) => setLost((all) => [...all, { key: `${itemKey(card.item)} note`, item: card.item, title: titleOf(card), problem: note, note: true }]),
          onDismiss: dismiss,
          onLeave: () => {
            close();
            setTimeout(host.restoreFocus, 0);
          },
        }}
      />
    ),
  };
};
