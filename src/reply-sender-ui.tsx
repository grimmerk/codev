/**
 * Sending a reply from the renderer, shared by the conversation view (⌘O,
 * session-conversation-ui.tsx) and the quick reply under a Sessions row
 * (`r`): one hook, so both ask, confirm and report the same way, and one
 * call into main's `deliverReply` — there is no second send path.
 *
 * `QuickReply` is a self-contained box: it takes a target and nothing from
 * the list around it, so it can move into a side panel later as it is.
 */
import { FC, useCallback, useEffect, useRef, useState } from 'react';

import {
  confirmExtra,
  BACKGROUND_REPLY_HINT,
  isAttachVia,
  keysStayWith,
  offersAttach,
  pendingActionLabel,
  quickReplyKey,
  refusedAwayNote,
  replyStep,
  sendingLabel,
  SLOW_SEND_MS,
  textAfterSent,
  wentAlongNote,
} from './reply-sender';
import { countUse } from './count-use';
import { draftNotes, noteAfterEdit, onDraftAdded, replyDrafts, SendInFlight, sendsInFlight } from './reply-drafts';
import { useReplyFiles } from './reply-images/use-reply-files';
import type { ReplyResult, ReplyTarget } from './session-reply';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from './ui-tokens';
import { writtenText } from './written-text';

export interface ReplySenderTarget {
  sessionId: string;
  project: string;
  accountLabel?: string;
  /** ReplyTarget.exactAccount */
  exactAccount?: boolean;
  /** A background session with no viewer (IdentityTarget.background): wording only. */
  background?: boolean;
}

export interface ReplySender {
  sending: boolean;
  /** Sending has taken long enough to say why (`SLOW_SEND_MS`). */
  slow: boolean;
  /** A refusal the person can answer with one more click (see `replyStep`). */
  pending: ReplyResult | null;
  /** The last answer, shown under the box. */
  outcome: ReplyResult | null;
  /** Said under the answer when a forgotten draft in the session went along with the reply. */
  note: string | null;
  /**
   * Send `text`; resolves with the answer, or null when nothing was sent.
   * On `ok` the caller sets its box to `textAfterSent(box, text)`.
   */
  send: (
    text: string,
    extra?: Pick<ReplyTarget, 'confirmBusy' | 'resumeIfNotRunning'>,
  ) => Promise<ReplyResult | null>;
  /** The pending refusal's button: send again confirmed, or attach the background session. */
  confirmPending: (text: string) => Promise<ReplyResult | null>;
  /** Attach the pending refusal's background session in a new tab (the reply stays in the box). */
  attachPending: () => Promise<void>;
  cancelPending: () => void;
  /** Something about the box did not work: said where a send says it. Null takes it back. */
  failed: (message: string | null) => void;
  /** After a send whose box has gone away: another open box showed the answer. */
  answeredElsewhere: () => boolean;
}

/**
 * The send state of one reply box. The caller owns the text: when `send`
 * resolves with `ok`, it sets its box to `textAfterSent(box, sentText)`. The
 * draft (reply-drafts.ts) gets the same rule here, even when the box has gone
 * away meanwhile — the reply was sent, and what was typed since is kept.
 */
export const useReplySender = (
  target: ReplySenderTarget,
  /** A reply another box had sent arrived: the caller's text loses it (`textAfterSent`). */
  onJoinedDelivered: (sent: string) => void,
  /** The same note for a box that has gone away, or moved on to another reply. */
  onNoteAway?: (note: string) => void,
): ReplySender => {
  const [sending, setSending] = useState(() => sendsInFlight.has(target.sessionId));
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!sending) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), SLOW_SEND_MS);
    return () => clearTimeout(timer);
  }, [sending]);
  const [pending, setPending] = useState<ReplyResult | null>(null);
  const [outcome, setOutcome] = useState<ReplyResult | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** Counts the replies: a note is for the one the box speaks of. */
  const nthRef = useRef(0);
  const onNoteAwayRef = useRef(onNoteAway);
  onNoteAwayRef.current = onNoteAway;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The same box for another session (the quick reply moved rows) starts clean.
  useEffect(() => {
    setPending(null);
    setOutcome(null);
    setNote(null);
    nthRef.current += 1;
  }, [target.sessionId]);
  const sendingRef = useRef(false);
  const elsewhereRef = useRef(false);
  const onDelivered = useRef(onJoinedDelivered);
  onDelivered.current = onJoinedDelivered;
  const show = (result: ReplyResult) => {
    if (replyStep(result).kind === 'pending') setPending(result);
    else {
      setPending(null);
      setOutcome(result);
    }
  };
  // A reply to this session that another box sent and that is still on its way.
  useEffect(() => {
    const flight = sendsInFlight.get(target.sessionId) as SendInFlight<ReplyResult> | undefined;
    if (!flight) return;
    let here = true;
    flight.joined += 1;
    sendingRef.current = true;
    setSending(true);
    void flight.done.then((result) => {
      if (!here) return;
      sendingRef.current = false;
      setSending(false);
      if (result?.ok) onDelivered.current(flight.text);
      show(result ?? { ok: false, via: 'error', message: 'The request failed.' });
    });
    return () => {
      here = false;
      flight.joined -= 1;
      sendingRef.current = false;
      setSending(false);
    };
  }, [target.sessionId]);

  const send: ReplySender['send'] = useCallback(
    async (text, extra = {}) => {
      if (!text.trim() || sendingRef.current || sendsInFlight.has(target.sessionId)) return null;
      sendingRef.current = true;
      let answer: (result: ReplyResult | null) => void;
      const flight: SendInFlight<ReplyResult> = { text, joined: 0, done: new Promise((r) => (answer = r)) };
      sendsInFlight.set(target.sessionId, flight);
      const settle = (result: ReplyResult | null) => {
        sendsInFlight.delete(target.sessionId);
        elsewhereRef.current = flight.joined > 0;
        answer(result);
      };
      setSending(true);
      setOutcome(null);
      setNote(null);
      const sentAt = Date.now();
      const nth = ++nthRef.current;
      try {
        const result = await window.electronAPI.deliverReply(
          { sessionId: target.sessionId, project: target.project, accountLabel: target.accountLabel, exactAccount: target.exactAccount, ...extra, foreign: writtenText.foreignIn(target.sessionId, text) },
          text,
        );
        // Before the alive check: a reply sent after the box closed is still
        // sent. A draft typed while it was on its way is not this reply: kept.
        if (result.ok) {
          const left = textAfterSent(replyDrafts.get(target.sessionId), text);
          replyDrafts.set(target.sessionId, left);
          writtenText.sent(target.sessionId, left);
          if (!left.trim()) draftNotes.clear(target.sessionId);
        }
        settle(result);
        if (alive.current) show(result);
        if (result.ok && result.typed) {
          window.electronAPI
            .replyWentAlong({ sessionId: target.sessionId, project: target.project, accountLabel: target.accountLabel }, text, sentAt)
            .then(
              (extra) => {
                if (!extra) return;
                if (alive.current && nthRef.current === nth) setNote(wentAlongNote(extra));
                else onNoteAwayRef.current?.(wentAlongNote(extra));
              },
              () => undefined, // not known: nothing is said
            );
        }
        return result;
      } catch (err) {
        settle(null);
        if (alive.current) setOutcome({ ok: false, via: 'error', message: String(err) });
        return null;
      } finally {
        sendingRef.current = false;
        if (alive.current) setSending(false);
      }
    },
    [target.sessionId, target.project, target.accountLabel, target.exactAccount],
  );

  /** Attach the background session the pending refusal names; the reply stays in the box. */
  const attachPending: ReplySender['attachPending'] = useCallback(async () => {
    const pid = pending?.pid;
    // After a send that was not confirmed the text may already be there.
    const maybeDelivered = pending?.via === 'background-unconfirmed';
    setPending(null);
    if (!pid) return;
    try {
      const r = await window.electronAPI.attachBackgroundSession(target.sessionId, pid);
      if (alive.current) {
        setOutcome(
          r.ok === true
            ? {
                ok: true,
                via: 'attach',
                message: maybeDelivered
                  ? 'Attaching it in a new tab — check there whether your message arrived before sending it again.'
                  : 'Attaching it in a new tab — type there, or send again once the tab is open.',
              }
            : { ok: false, via: 'error', message: r.message },
        );
      }
    } catch {
      if (alive.current) setOutcome({ ok: false, via: 'error', message: 'Not attached: the request failed.' });
    }
  }, [pending, target.sessionId]);

  const confirmPending: ReplySender['confirmPending'] = useCallback(
    async (text) => {
      if (!pending) return null;
      // A background session (`claude --bg`) the reply cannot go to now:
      // the action is to attach it in a new tab.
      if (isAttachVia(pending.via)) {
        await attachPending();
        return null;
      }
      // The confirmation names the state it was shown for; main refuses it
      // for any other state (session-reply.ts).
      return send(text, confirmExtra(pending));
    },
    [pending, send, attachPending],
  );

  const cancelPending = useCallback(() => setPending(null), []);
  const failed = useCallback((message: string | null) => setOutcome(message ? { ok: false, via: 'error', message } : null), []);
  return {
    sending,
    slow,
    pending,
    outcome,
    note,
    send,
    confirmPending,
    attachPending,
    cancelPending,
    failed,
    answeredElsewhere: () => elsewhereRef.current,
  };
};

export const replyButton = {
  background: SURFACE.field,
  border: `1px solid ${LINE.default}`,
  borderRadius: RADIUS.control,
  color: TEXT.body,
  fontSize: FONT.sm,
  padding: '2px 6px',
  cursor: 'pointer',
} as const;

/** The refusal and its second button ("Send anyway", "Resume…", "Attach…"), and Cancel. */
export const ReplyPendingBar: FC<{
  pending: ReplyResult;
  sending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Shown as a second action when the refusal also names a background session (`offersAttach`). */
  onAttach?: () => void;
}> = ({ pending, sending, onConfirm, onCancel, onAttach }) => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      background: STATE.warn.bg,
      border: `1px solid ${STATE.warn.line}`,
      borderRadius: RADIUS.control,
      padding: '6px 8px',
      marginBottom: '6px',
      fontSize: FONT.sm,
    }}
  >
    <span style={{ flex: 1 }}>{pending.message}</span>
    <button onClick={onConfirm} disabled={sending} style={{ ...replyButton, borderColor: STATE.warn.text, color: STATE.pin.text }}>
      {pendingActionLabel(pending.via)}
    </button>
    {onAttach && offersAttach(pending) && (
      <button onClick={onAttach} disabled={sending} style={replyButton}>
        Attach in a new tab
      </button>
    )}
    <button onClick={onCancel} style={replyButton}>
      Cancel
    </button>
  </div>
);

/** ✓ or ✗ and the answer's sentence, and what else went out. */
export const ReplyOutcomeLine: FC<{ outcome: ReplyResult; note?: string | null }> = ({ outcome, note }) => (
  <div style={{ fontSize: FONT.sm, marginBottom: '4px', color: outcome.ok ? STATE.live.text : STATE.danger.text }}>
    {outcome.ok ? '✓ ' : '✗ '}
    {outcome.message}
    {note && (
      <div role="status" style={{ color: STATE.warn.text, wordBreak: 'break-word' }}>
        ⚠ {note}
      </div>
    )}
  </div>
);

/**
 * The quick reply: a one-line box (it grows with ⇧Enter) that sends to
 * `target` without opening the conversation. Enter sends, Esc closes and
 * keeps the text as a draft — the same draft the conversation view (⌘O)
 * shows for that session.
 */
export const QuickReply: FC<{
  target: ReplySenderTarget & { title?: string };
  /** Esc, or the ✕: the host closes the box and puts focus back. */
  onClose: () => void;
  /** The switcher's banner, for something to say after the box was closed; one that `stays` waits to be read. */
  notify?: (message: string, stays?: boolean) => void;
}> = ({ target, onClose, notify }) => {
  const [text, setText] = useState(() => replyDrafts.get(target.sessionId));
  const sender = useReplySender(target, (sent) => setText((cur) => textAfterSent(cur, sent)), (note) =>
    notify?.(`Your reply to “${target.title || 'the session'}”: ${note}`),
  );
  const files = useReplyFiles(target.sessionId, sender.failed);
  useEffect(() => onDraftAdded((id) => id === target.sessionId && setText(replyDrafts.get(id))), [target.sessionId]);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  useEffect(() => {
    setText(replyDrafts.get(target.sessionId));
    setTimeout(() => boxRef.current?.focus(), 0);
  }, [target.sessionId]);

  const afterSend = (sent: string) => (result: ReplyResult | null) => {
    if (result?.ok) countUse('reply.row');
    if (!isOpen.current) {
      // Closed, or opened on another row, before the answer came: a refusal must not be lost.
      const refused = sender.answeredElsewhere() ? null : refusedAwayNote(target.title, result);
      if (refused) notify?.(refused, true);
      return;
    }
    if (result?.ok) setText((cur) => textAfterSent(cur, sent));
    // The answer can take a minute: whoever types elsewhere by then keeps the keys.
    if (keysStayWith(document.activeElement, boxRef.current, '[data-quick-reply]')) return;
    boxRef.current?.focus();
  };

  return (
    <div
      data-quick-reply
      // The list's own click handlers (open the row) must not see clicks here.
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      style={{ margin: '2px 15px 6px 28px', padding: '6px 8px', border: `1px solid ${LINE.default}`, borderRadius: RADIUS.control, background: SURFACE.list }}
    >
      {sender.pending && (
        <ReplyPendingBar
          pending={sender.pending}
          sending={sender.sending || files.saving}
          onConfirm={() => void sender.confirmPending(text).then(afterSend(text))}
          onCancel={sender.cancelPending}
          onAttach={() => void sender.attachPending()}
        />
      )}
      {sender.outcome && <ReplyOutcomeLine outcome={sender.outcome} note={sender.note} />}
      {text.trim() && draftNotes.get(target.sessionId) && (
        <div role="note" style={{ fontSize: FONT.sm, marginBottom: '4px', color: STATE.warn.text }}>⚠ {draftNotes.get(target.sessionId)}</div>
      )}
      <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-end' }}>
        <textarea
          ref={boxRef}
          {...files.box}
          value={text}
          aria-label={`Reply to ${target.title || 'this session'}`}
          rows={Math.min(4, Math.max(1, text.split('\n').length))}
          placeholder={`Reply to ${target.title ? `“${target.title}”` : 'this session'}… (↩ sends · ⇧↩ new line · Esc closes; with a question shown, Esc dismisses it first)`}
          onChange={(e) => {
            setText(e.target.value);
            noteAfterEdit(target.sessionId, text, (e.nativeEvent as InputEvent).inputType);
            writtenText.note(target.sessionId, e.target.value, (e.nativeEvent as InputEvent).inputType, (e.nativeEvent as InputEvent).data);
            replyDrafts.set(target.sessionId, e.target.value);
            // A confirmation was for the text as it was.
            if (sender.pending) sender.cancelPending();
          }}
          onKeyDown={(e) => {
            // Every key here is the box's: none may reach the list or the
            // window's own keys (Tab switches tabs, ⌘D pins, …).
            e.stopPropagation();
            const action = quickReplyKey({
              key: e.key,
              metaKey: e.metaKey,
              ctrlKey: e.ctrlKey,
              altKey: e.altKey,
              shiftKey: e.shiftKey,
              isComposing: (e.nativeEvent as KeyboardEvent).isComposing,
              keyCode: e.keyCode,
            });
            if (action === 'close') {
              e.preventDefault();
              // Like the conversation view: Esc first dismisses a question.
              if (sender.pending) sender.cancelPending();
              else onClose();
            } else if (action === 'send') {
              e.preventDefault();
              if (e.repeat || files.saving) return;
              void sender.send(text).then(afterSend(text));
            }
          }}
          style={{
            flex: 1,
            resize: 'none',
            background: SURFACE.field,
            border: `1px solid ${LINE.default}`,
            borderRadius: RADIUS.control,
            color: TEXT.primary,
            padding: '4px 6px',
            fontSize: FONT.md,
            fontFamily: 'inherit',
            outline: 'none',
          }}
        />
        <button
          onClick={() => void sender.send(text).then(afterSend(text))}
          disabled={sender.sending || files.saving || !text.trim()}
          style={{ ...replyButton, padding: '4px 10px' }}
        >
          {sender.sending ? sendingLabel(sender.slow && !!target.background) : 'Send'}
        </button>
        <button onClick={onClose} style={replyButton} aria-label="Close the quick reply">
          ✕
        </button>
      </div>
      <div style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR, marginTop: '3px' }}>
        {target.background
          ? BACKGROUND_REPLY_HINT
          : 'Typed into the session’s terminal and submitted, as from ⌘O — anything already typed there is sent with it.'}
      </div>
    </div>
  );
};
