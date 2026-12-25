/**
 * The bar of "Reply to several", under the Sessions list while the mode is on:
 * who gets the text, the text, then the review and the results, one line per
 * session. Everything it shows comes from use-multi-reply.ts.
 */
import { FC, useEffect, useRef } from 'react';

import { COMMAND_NOTE, isCommandText } from '../command-text';
import { isImeKey, quickReplyKey } from '../reply-sender';
import { replyButton } from '../reply-sender-ui';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import { coldNote, DRAFT_NOTE, planSummary, receiverKey, receiverLabel, resultSummary, typesIntoABox } from './multi-reply';
import type { MultiReply } from './use-multi-reply';

const line = { display: 'flex', alignItems: 'baseline', gap: '6px', fontSize: FONT.sm, padding: '1px 0' } as const;
const name = { flexShrink: 0, maxWidth: '40%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: TEXT.primary } as const;
const lines = { maxHeight: '180px', overflowY: 'auto', margin: '4px 0' } as const;

const SEND_GUARD_MS = 500;

export const MultiReplyBar: FC<{ multi: MultiReply; showAccounts: boolean; focusList: () => void; hide: () => void }> = ({
  multi,
  showAccounts,
  focusList,
  hide,
}) => {
  const { receivers, text, phase, outcome } = multi;
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // Sending has a key of its own, ⌘↩, and nothing here ever takes the focus:
  // the review comes back a moment later, when the person may be typing
  // somewhere else, and a focused Send button would take their next Space.
  const reviewedAt = useRef(0);
  useEffect(() => {
    if (phase.name === 'review') reviewedAt.current = Date.now();
  }, [phase.name]);
  /** The second click of a double-click on Review is no answer to the review. */
  const send = () => {
    if (Date.now() - reviewedAt.current >= SEND_GUARD_MS) void multi.send();
  };

  const ticked = phase.name === 'review' ? phase.lines.filter((l) => l.ticked).length : 0;
  const accountOf = (label?: string) =>
    showAccounts && label ? <span style={{ color: HINT_TEXT_COLOR }}>{label}</span> : null;

  const leave = () => {
    // Texts are going out: that goes on, and Esc hides the window as anywhere else.
    if (multi.sending) return hide();
    multi.close();
    focusList();
    return undefined;
  };

  return (
    <div
      data-multi-reply
      role="group"
      aria-label="Reply to several sessions"
      // The window's own handlers would put the focus back into the search box.
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== 'Escape' || e.target === boxRef.current) return;
        e.preventDefault();
        if (phase.name === 'review') {
          multi.backToWriting();
          setTimeout(() => boxRef.current?.focus(), 0);
        } else leave();
      }}
      style={{ margin: '0 15px 8px', padding: '8px 10px', border: `1px solid ${LINE.default}`, borderRadius: RADIUS.control, background: SURFACE.raised, fontSize: FONT.sm, color: TEXT.body }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', maxHeight: '64px', overflowY: 'auto' }}>
        <span>
          {receivers.length
            ? `Reply to ${receivers.length} session${receivers.length === 1 ? '' : 's'}:`
            : 'Reply to several sessions: tick them in the list (⌥X, ↩ or their box), then Tab to write'}
        </span>
        {receivers.map((r) => (
          <span
            key={receiverKey(r)}
            data-receiver={r.sessionId}
            data-tip={`${r.title}\n${r.project}\n${r.sessionId}`}
            style={{ display: 'inline-flex', gap: '4px', alignItems: 'center', maxWidth: '260px', background: SURFACE.field, borderRadius: RADIUS.chip, padding: '1px 6px' }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{receiverLabel(r, receivers)}</span>
            {accountOf(r.accountLabel)}
            <button
              aria-label={`Do not send to ${r.title}`}
              disabled={phase.name === 'sending'}
              onClick={() => multi.toggle(r)}
              style={{ ...replyButton, border: 'none', background: 'none', padding: 0 }}
            >
              ✕
            </button>
          </span>
        ))}
      </div>

      {phase.name === 'review' && (
        <div>
          <div style={{ marginTop: '6px' }}>{planSummary(phase.lines)}</div>
          {coldNote(phase.lines) && <div data-cold-note style={{ marginTop: '3px' }}>{coldNote(phase.lines)}</div>}
          {isCommandText(text) && (
            <div data-command-note style={{ marginTop: '3px', color: STATE.warn.text }}>
              {`${COMMAND_NOTE} It runs in each session that is ticked.`}
            </div>
          )}
          {typesIntoABox(phase.lines) && (
            <div data-draft-note style={{ marginTop: '3px', color: STATE.warn.text }}>{DRAFT_NOTE}</div>
          )}
          <div style={lines}>
            {phase.lines.map((l) => (
              <label key={receiverKey(l.receiver)} style={{ ...line, cursor: l.kind === 'no' ? 'default' : 'pointer' }}>
                <input
                  type="checkbox"
                  checked={l.ticked}
                  disabled={l.kind === 'no'}
                  onChange={() => multi.tick(l.receiver)}
                  style={{ margin: 0, alignSelf: 'center' }}
                />
                <span style={name} data-tip={l.receiver.sessionId}>{receiverLabel(l.receiver, receivers)}</span>
                {accountOf(l.receiver.accountLabel)}
                <span style={{ color: l.kind === 'ready' ? HINT_TEXT_COLOR : l.kind === 'ask' ? STATE.pin.text : STATE.danger.text }}>
                  {l.message}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}

      {outcome && (
        <div>
          <div style={{ marginTop: '6px', display: 'flex', gap: '10px' }}>
            <span>{resultSummary(outcome.results, outcome.total)}</span>
            {phase.name === 'sending' && (
              <button key="stop" onClick={multi.stopSending} style={replyButton}>
                Stop after this one
              </button>
            )}
          </div>
          <div style={lines}>
            {outcome.results.map((r) => (
              <div key={receiverKey(r.receiver)} style={line}>
                <span style={{ color: r.kind === 'sent' ? STATE.live.text : r.kind === 'unsure' || r.kind === 'resuming' ? STATE.pin.text : STATE.danger.text }}>
                  {{ sent: '✓', resuming: '↗', unsure: '?', 'not-sent': '✗' }[r.kind]}
                </span>
                <span style={name} data-tip={r.receiver.sessionId}>{receiverLabel(r.receiver, outcome.results.map((x) => x.receiver))}</span>
                {accountOf(r.receiver.accountLabel)}
                <span style={{ color: HINT_TEXT_COLOR }}>{r.message}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-end', marginTop: '6px' }}>
        <textarea
          ref={boxRef}
          onPaste={(e) => multi.pasting(e.clipboardData.getData('text/plain'))}
          onDrop={(e) => multi.pasting(e.dataTransfer.getData('text/plain'))}
          value={text}
          readOnly={phase.name === 'sending'}
          aria-label="Reply to the ticked sessions"
          rows={Math.min(5, Math.max(1, text.split('\n').length))}
          placeholder="The same text for each of them… (Tab from the search box · ↩ reviews · then ⌘↩ sends · ⇧↩ new line · Esc leaves)"
          onChange={(e) => multi.setText(e.target.value, (e.nativeEvent as InputEvent).inputType)}
          onKeyDown={(e) => {
            if (phase.name === 'review' && e.key === 'Enter' && !isImeKey({ ...e, isComposing: (e.nativeEvent as KeyboardEvent).isComposing })) {
              // ↩ alone does nothing more here: only ⌘↩ sends.
              if (e.shiftKey || e.altKey) return;
              e.preventDefault();
              if (e.metaKey && !e.repeat) send();
              return;
            }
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
              if (phase.name === 'review') multi.backToWriting();
              else leave();
            } else if (action === 'send') {
              e.preventDefault();
              void multi.review();
            }
          }}
          style={{ flex: 1, resize: 'none', background: SURFACE.field, border: `1px solid ${LINE.default}`, borderRadius: RADIUS.control, color: TEXT.primary, padding: '4px 6px', fontSize: FONT.md, fontFamily: 'inherit', outline: 'none' }}
        />
        {/* Each its own element: React must not hand the focus, or a held key, from one to the next. */}
        {phase.name === 'review' && (
          <button key="send" onClick={send} disabled={!ticked} style={{ ...replyButton, padding: '4px 10px', color: TEXT.primary }}>
            {`Send to ${ticked} (⌘↩)`}
          </button>
        )}
        {(phase.name === 'write' || phase.name === 'checking') && (
          <button
            key="review"
            onClick={() => void multi.review()}
            disabled={phase.name === 'checking' || !receivers.length || !text.trim()}
            style={{ ...replyButton, padding: '4px 10px' }}
          >
            {phase.name === 'checking' ? 'Checking…' : 'Review'}
          </button>
        )}
        <button onClick={leave} disabled={phase.name === 'sending'} style={replyButton} aria-label="Leave reply to several">
          ✕
        </button>
      </div>
      <div style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR, marginTop: '3px' }}>
        Each session gets it as your own words, one after another. Nothing is sent before the review.
      </div>
    </div>
  );
};
