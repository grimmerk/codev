/** Decide mode: "Waiting for you", one card at a time. switcher-ui.tsx calls it once. */
import { ReactNode, useEffect, useRef, useState } from 'react';

import { countUse } from '../count-use';
import { sendsInFlight } from '../reply-drafts';
import type { ReplyResult } from '../session-reply';
import type { ListViewSession } from '../session-list-view';
import { itemKey, WaitingItem } from '../waiting-view/waiting-view';
import { again, back, canGoOn, Card, follow, goTo, mark, next, Queue, settle, signature, startQueue } from './decide-queue';
import { CardInfo, DecideView } from './DecideView';

export interface DecideHost {
  /** The rows of "Waiting for you" as the list shows them; null while it is not open. */
  rows: readonly ListViewSession[] | null;
  /** Nothing has been read yet. */
  loading: boolean;
  error: string | null;
  openList: () => void;
  infoOf: (row: ListViewSession) => CardInfo;
  setAway: (item: WaitingItem, on: boolean) => void;
  openSession: (row: ListViewSession) => void;
  notify: (message: string) => void;
  restoreFocus: () => void;
}

const waits = (row: ListViewSession): WaitingItem => row.__waiting as WaitingItem;
const NOTHING: Queue = { cards: [], at: null };

export const useDecide = (host: DecideHost): { isOpen: boolean; start: (from?: WaitingItem) => void; layer: ReactNode } => {
  const [open, setOpen] = useState(false);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const first = useRef<WaitingItem | undefined>(undefined);
  /** The rows of sessions that left the list, for the card that is still on screen. */
  const rowOf = useRef(new Map<string, ListViewSession>());
  const openRef = useRef(open);
  openRef.current = open;

  const items = host.rows?.map(waits) ?? null;
  for (const row of host.rows ?? []) rowOf.current.set(itemKey(waits(row)), row);
  const state = open && items && !host.loading ? signature(items) : null;
  useEffect(() => {
    if (state === null || !items) return;
    setQueue((q) => (q ? follow(q, items) : startQueue(items, first.current)));
  }, [state]);

  // Another tab or another scope: the person went there.
  const listOpen = host.rows !== null;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && wasOpen.current && !listOpen) setOpen(false);
    wasOpen.current = listOpen;
  }, [open, listOpen]);

  useEffect(() => {
    if (!said) return undefined;
    const timer = setTimeout(() => setSaid(null), said.startsWith('✓') ? 4000 : 15_000);
    return () => clearTimeout(timer);
  }, [said]);

  const act = (change: (q: Queue) => Queue) => setQueue((q) => q && change(q));
  const titleOf = (c: Card) => c.item.session.title || c.item.session.sessionId.slice(0, 8);

  const onSending = (card: Card) => {
    const flight = sendsInFlight.get(card.item.session.sessionId);
    if (!flight) return;
    // A refusal of a card that waits for its answer is shown on the card.
    const isAway = canGoOn(card);
    if (isAway) act((q) => next(mark(q, card.id, 'sending')));
    void flight.done.then((answer) => {
      const result = answer as ReplyResult | null;
      const problem = result?.ok ? null : (result?.message ?? 'the request failed');
      if (problem && !isAway) return;
      act((q) => settle(q, card.id, problem));
      if (!problem) setSaid(`✓ Sent to “${titleOf(card)}”`);
      else if (!openRef.current) host.notify(`Not sent to “${titleOf(card)}”: ${problem}`);
    });
  };

  const leave = () => {
    const lost = queue?.cards.find((c) => c.problem);
    if (lost) host.notify(`Not sent to “${titleOf(lost)}”: ${lost.problem}. Your text is kept.`);
    setOpen(false);
    setTimeout(host.restoreFocus, 0);
  };

  return {
    isOpen: open,
    start: (from) => {
      countUse('decide.open');
      first.current = from;
      setQueue(null);
      setSaid(null);
      host.openList();
      setOpen(true);
    },
    layer: open && (
      <DecideView
        queue={queue ?? NOTHING}
        loading={!queue && !host.error}
        error={host.error}
        said={said}
        info={(card) => host.infoOf(rowOf.current.get(itemKey(card.item))!)}
        actions={{
          onSending,
          onSent: (card) => act((q) => (q.at === card.id ? next(mark(q, card.id, 'sent')) : q)),
          onLater: () => act((q) => next(q.at && q.cards.some((c) => c.id === q.at && c.state === 'open') ? mark(q, q.at, 'later') : q)),
          onBack: () => act(back),
          onPutAway: (card) => {
            if (!card.item.since) return;
            host.setAway(card.item, true);
            act((q) => next(mark(q, card.id, 'away')));
          },
          onOpenSession: (card) => host.openSession(rowOf.current.get(itemKey(card.item))!),
          onGoTo: (id) => act((q) => goTo(q, id)),
          onAgain: () => act(again),
          onNext: () => act(next),
          onNote: (card, note) => (openRef.current ? setSaid : host.notify)(`Your reply to “${titleOf(card)}”: ${note}`),
          onLeave: leave,
        }}
      />
    ),
  };
};
