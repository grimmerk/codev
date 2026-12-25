/**
 * The state of "Reply to several" (multi-reply.ts). It lives in the Sessions
 * tab, not in the bar, so a window that hides while texts are on their way
 * still shows every result afterwards.
 */
import { useRef, useState } from 'react';

import { countUse } from '../count-use';
import type { ReplyResult, ReplyTarget } from '../session-reply';
import { writtenText } from '../written-text';
import { leftAfter, planLine, PlanLine, Receiver, ResultLine, sameReceiver, sendToAll } from './multi-reply';

export type MultiReplyPhase =
  | { name: 'write' }
  | { name: 'checking' }
  | { name: 'review'; lines: PlanLine[] }
  | { name: 'sending' };

/** What came of the last send. It stays on screen until the next review. */
export interface MultiReplyOutcome {
  results: ResultLine[];
  total: number;
}

export interface MultiReplyApi {
  preview: (target: ReplyTarget, text: string) => Promise<ReplyResult>;
  deliver: (target: ReplyTarget, text: string) => Promise<ReplyResult>;
}

const holds = (list: readonly Receiver[], r: Receiver): boolean => list.some((x) => sameReceiver(x, r));

const targetOf = (r: Receiver): ReplyTarget => ({
  sessionId: r.sessionId,
  project: r.project,
  accountLabel: r.accountLabel,
});

/** The box's name in written-text.ts: its text belongs to no session. */
const MULTI_REPLY_BOX = 'reply-to-several';

export const useMultiReply = (api: MultiReplyApi) => {
  const [active, setActive] = useState(false);
  const [receivers, setReceivers] = useState<Receiver[]>([]);
  const [text, setTextState] = useState('');
  const [phase, setPhase] = useState<MultiReplyPhase>({ name: 'write' });
  const [outcome, setOutcome] = useState<MultiReplyOutcome | null>(null);
  // Which review or send is the current one: an answer for an older one is dropped.
  const run = useRef(0);
  const stop = useRef(false);
  /** Somebody may not have got the text as it is now: it stays, also when a later try reaches the rest. */
  const unsettled = useRef(false);

  /** The review was for this text and these sessions; any change ends it. */
  const backToWriting = () => {
    run.current += 1;
    setPhase({ name: 'write' });
  };
  const sending = phase.name === 'sending';

  const start = (r?: Receiver) => {
    setActive(true);
    if (r && !holds(receivers, r)) toggle(r);
  };
  const toggle = (r: Receiver) => {
    // Who gets the text cannot change while it is going out.
    if (sending) return;
    setReceivers((list) =>
      holds(list, r) ? list.filter((x) => !sameReceiver(x, r)) : [...list, r],
    );
    backToWriting();
  };
  /** Leaves; the text stays for the next time, the receivers do not. */
  const close = () => {
    if (sending) return;
    setActive(false);
    setReceivers([]);
    setOutcome(null);
    backToWriting();
  };
  const setText = (t: string, inputType?: string) => {
    if (sending) return;
    setTextState(t);
    writtenText.note(MULTI_REPLY_BOX, t, inputType);
    unsettled.current = false;
    if (phase.name !== 'write') backToWriting();
  };

  const review = async () => {
    if (sending || !receivers.length || !text.trim()) return;
    const mine = ++run.current;
    setPhase({ name: 'checking' });
    setOutcome(null);
    const lines = await Promise.all(
      receivers.map((r) =>
        api
          .preview(targetOf(r), text)
          .catch((): ReplyResult => ({ ok: false, via: 'error', message: 'CodeV could not check this session.' }))
          .then((answer) => planLine(r, answer)),
      ),
    );
    if (run.current === mine) setPhase({ name: 'review', lines });
  };
  const tick = (receiver: Receiver) =>
    setPhase((p) =>
      p.name === 'review'
        ? {
            ...p,
            lines: p.lines.map((l) =>
              sameReceiver(l.receiver, receiver) && l.kind !== 'no' ? { ...l, ticked: !l.ticked } : l,
            ),
          }
        : p,
    );

  const send = async () => {
    if (phase.name !== 'review') return;
    const { lines } = phase;
    const total = lines.filter((l) => l.ticked).length;
    if (!total) return;
    run.current += 1;
    stop.current = false;
    const results: ResultLine[] = [];
    const foreign = writtenText.foreignIn(MULTI_REPLY_BOX, text);
    setPhase({ name: 'sending' });
    setOutcome({ results: [], total });
    await sendToAll(
      lines,
      (r, extra) => api.deliver({ ...targetOf(r), ...extra, foreign }, text),
      (line) => {
        results.push(line);
        setOutcome({ results: [...results], total });
      },
      () => stop.current,
    );
    if (results.some((r) => r.kind === 'sent' || r.kind === 'resuming')) countUse('reply.several');
    setReceivers(leftAfter(receivers, results));
    // Everybody has it. In every other case it may be needed again.
    if (results.some((r) => r.kind === 'unsure' || r.kind === 'resuming')) unsettled.current = true;
    if (!unsettled.current && results.length === receivers.length && results.every((r) => r.kind === 'sent')) {
      setTextState('');
      writtenText.sent(MULTI_REPLY_BOX, '');
    }
    setPhase({ name: 'write' });
  };

  return {
    active,
    receivers,
    text,
    phase,
    outcome,
    has: (r: Receiver) => holds(receivers, r),
    /** Texts are going out: it cannot be left or changed. */
    sending,
    start,
    toggle,
    close,
    setText,
    /** A paste or a drop is about to change the box (written-text.ts). */
    pasting: (coming: string) => writtenText.pasting(MULTI_REPLY_BOX, coming),
    review,
    tick,
    send,
    /** Finish the session in hand, then no further one. */
    stopSending: () => {
      stop.current = true;
    },
    backToWriting: () => {
      if (!sending) backToWriting();
    },
  };
};

export type MultiReply = ReturnType<typeof useMultiReply>;
