/**
 * Decide mode on screen: one session that waits, as a card that fills the
 * window (docs/decide-design.md). The conversation, the open questions and the
 * reply box are the ⌘O view itself (`SessionConversation`), so there is one
 * renderer, one rule for what a question is and one way to send.
 */
import { CSSProperties, FC, ReactNode, useEffect, useRef } from 'react';

import { ConversationPanelHost, ConversationTarget, SessionConversation } from '../session-conversation-ui';
import { formatRelativeTime } from '../switcher/format';
import { buttonStyle, chipStyle, FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import { kindLabel } from '../waiting-view/waiting-view';
import { Card, cardAt, CardState, count, position, Queue } from './decide-queue';

/** What the session's row knows. */
export interface CardInfo {
  target: ConversationTarget;
  title: string;
  projectName: string;
  accountLabel?: string;
  branch?: string;
  pr?: { prNumber: number; prUrl: string };
  working: boolean;
  lastPrompt?: string;
}

export interface DecideActions {
  /** The reply of this card is on its way. */
  onSending: (card: Card) => void;
  /** It arrived while its card was on screen. */
  onSent: (card: Card) => void;
  onLater: () => void;
  onBack: () => void;
  onPutAway: (card: Card) => void;
  onOpenSession: (card: Card) => void;
  onGoTo: (id: string) => void;
  onAgain: () => void;
  onNext: () => void;
  /** Something to know about a reply that arrived: a forgotten draft went along. */
  onNote: (card: Card, note: string) => void;
  onLeave: () => void;
}

const DOT: Record<CardState, string> = {
  open: LINE.strong,
  sending: STATE.working.text,
  sent: STATE.live.text,
  later: STATE.warn.text,
  away: TEXT.hint,
  gone: SURFACE.control,
};

const titleOf = (c: Card): string => c.item.session.title || c.item.session.projectPath.split('/').pop() || c.item.session.sessionId.slice(0, 8);

/** Nobody has read a card that came this short a time ago. */
const READ_FIRST_MS = 600;

/** The reply box keeps the focus. */
const Key: FC<{ onClick: () => void; children: ReactNode; keys: string; title: string; disabled?: boolean }> = ({ onClick, children, keys, title, disabled }) => (
  <button
    type="button"
    disabled={disabled}
    title={`${title} (${keys})`}
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    style={{ ...buttonStyle('quiet'), padding: '0 5px', opacity: disabled ? 0.5 : 1, whiteSpace: 'nowrap' }}
  >
    {children} <span style={{ color: HINT_TEXT_COLOR }}>{keys}</span>
  </button>
);

const line: CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

const End: FC<{ queue: Queue; loading: boolean; error: string | null; actions: DecideActions }> = ({ queue, loading, error, actions }) => {
  const n = (state: CardState) => count(queue, state);
  const main = useRef<HTMLButtonElement>(null);
  const fresh = n('open');
  const later = n('later');
  useEffect(() => main.current?.focus(), [fresh > 0, later > 0, loading]);
  const done = [
    n('sent') > 0 && `${n('sent')} answered`,
    n('sending') > 0 && `${n('sending')} still on its way`,
    n('away') > 0 && `${n('away')} put away`,
    n('gone') > 0 && `${n('gone')} answered elsewhere`,
    later > 0 && `${later} left for later`,
  ].filter(Boolean);
  const primary = { ...buttonStyle('primary'), fontSize: FONT.md, padding: '5px 14px' };
  const secondary = { ...buttonStyle('secondary'), fontSize: FONT.md, padding: '5px 14px' };
  return (
    <div data-decide-end style={{ margin: 'auto', textAlign: 'center', padding: '0 24px', lineHeight: 1.8 }}>
      <div style={{ fontSize: FONT.display, fontWeight: 600 }}>
        {loading ? 'Looking at every running session…' : fresh ? plural(fresh, 'more session asks something', 'more sessions ask something') : queue.cards.length ? 'That was all' : 'No session is waiting for you'}
      </div>
      {done.length > 0 && <div style={{ color: TEXT.secondary, fontSize: FONT.md }}>{done.join(' · ')}</div>}
      {error && <div style={{ color: STATE.danger.text, fontSize: FONT.md }}>{`Could not look: ${error}`}</div>}
      <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '10px' }}>
        {fresh > 0 && <button ref={main} type="button" style={primary} onClick={actions.onNext}>Go on ↩</button>}
        {!fresh && later > 0 && <button ref={main} type="button" style={primary} onClick={actions.onAgain}>{`Look at ${later === 1 ? 'it' : `the ${later}`} again ↩`}</button>}
        <button ref={fresh || later ? undefined : main} type="button" style={fresh || later ? secondary : primary} onClick={actions.onLeave}>{fresh || later ? 'Done Esc' : 'Done ↩'}</button>
      </div>
    </div>
  );
};

export const DecideView: FC<{
  queue: Queue;
  loading: boolean;
  error: string | null;
  info: (card: Card) => CardInfo;
  /** What was just sent, for a moment. */
  said: string | null;
  actions: DecideActions;
}> = ({ queue, loading, error, info, said, actions }) => {
  const card = cardAt(queue);
  // A ↩ that was meant for the last card must not send the draft of this one,
  // nor press its button.
  const visit = useRef({ at: null as string | null, n: 0, touched: false, since: 0 });
  if (visit.current.at !== queue.at) visit.current = { at: queue.at, n: visit.current.n + 1, touched: false, since: Date.now() };
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const placeRef = useRef<ConversationPanelHost['placeRef']['current']>(null);
  const openRef = useRef<HTMLButtonElement>(null);

  const isPrompt = card?.item.kind === 'prompt';
  useEffect(() => {
    if (isPrompt) openRef.current?.focus();
  }, [queue.at, isPrompt]);

  const onKeyDownCapture = (e: React.KeyboardEvent) => {
    if (!e.repeat && !['Enter', 'Shift', 'Meta', 'Control', 'Alt', 'CapsLock', 'Fn'].includes(e.key)) visit.current.touched = true;
    if (e.key === 'Enter' && !visit.current.touched && Date.now() - visit.current.since < READ_FIRST_MS) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const act =
      e.key === ']' || e.code === 'BracketRight' ? actions.onLater
      : e.key === '[' || e.code === 'BracketLeft' ? actions.onBack
      : e.key.toLowerCase() === 'd' && card ? () => actions.onPutAway(card)
      : null;
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) act();
  };

  const { n, of } = position(queue);
  const facts = card && info(card);
  const since = card?.item.since ? Date.parse(card.item.since) : 0;
  const isOver = card?.state === 'gone';
  const sending = queue.cards.filter((c) => c.state === 'sending');
  const returned = queue.cards.filter((c) => c.problem && c.id !== queue.at);
  const canQuote = card?.item.kind === 'question' || card?.item.kind === 'unsure';
  return (
    <div
      data-settings-panel
      data-decide
      role="dialog"
      aria-modal
      aria-label="Answer one at a time"
      onKeyDownCapture={onKeyDownCapture}
      onPointerDownCapture={() => (visit.current.touched = true)}
      // Words can come without a key: dictation, the emoji picker, a menu.
      onInputCapture={() => (visit.current.touched = true)}
      onKeyDown={(e) => {
        // The window's own keys stay out, as in ⌘O.
        e.stopPropagation();
        if (e.key !== 'Escape') return;
        e.preventDefault();
        actions.onLeave();
      }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: SURFACE.base, color: TEXT.primary, display: 'flex', flexDirection: 'column' }}
    >
      <header style={{ padding: '7px 10px 6px', borderBottom: `1px solid ${LINE.subtle}`, background: SURFACE.panel }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: FONT.sm }}>
          <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{card ? `${n} of ${of}` : 'One at a time'}</span>
          <span aria-hidden style={{ display: 'flex', gap: '3px', overflow: 'hidden' }}>
            {queue.cards.filter((c) => c.state !== 'gone' || c.id === queue.at).slice(0, 40).map((c) => (
              <span
                key={c.id}
                title={`${titleOf(c)}: ${c.state}`}
                style={{ width: '7px', height: '7px', flexShrink: 0, borderRadius: RADIUS.round, background: DOT[c.state], outline: c.id === queue.at ? `1px solid ${TEXT.primary}` : 'none', outlineOffset: '1px', margin: '2px 1px' }}
              />
            ))}
          </span>
          <span role="status" style={{ ...line, flex: 1, minWidth: 0, color: sending.length ? STATE.working.text : STATE.live.text }}>
            {sending.length ? `Sending to “${titleOf(sending[sending.length - 1])}”…` : said}
          </span>
          {card && (
            <>
              <Key keys="⌘[" title="The card before this one" onClick={actions.onBack}>Back</Key>
              <Key keys="⌘]" title="Leave it for later and go on" onClick={actions.onLater}>{isOver ? 'Next' : 'Later'}</Key>
              <Key keys="⌘D" title="Put it away until it asks something else" disabled={!card.item.since} onClick={() => actions.onPutAway(card)}>Put away</Key>
            </>
          )}
          <Key keys="Esc" title="Leave; what you wrote is kept" onClick={actions.onLeave}>✕</Key>
        </div>
        {card && facts && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '5px' }}>
              <span title={facts.title} style={{ ...line, minWidth: 0, fontSize: FONT.lg, fontWeight: 600 }}>{facts.title}</span>
              {facts.accountLabel && <span style={chipStyle('lineage')}>{facts.accountLabel}</span>}
              {facts.pr && (
                <button type="button" title={facts.pr.prUrl} onMouseDown={(e) => e.preventDefault()} onClick={() => window.electronAPI.openExternal(facts.pr!.prUrl)} style={{ ...chipStyle('list'), background: 'transparent', cursor: 'pointer', fontFamily: 'inherit' }}>
                  PR #{facts.pr.prNumber}
                </button>
              )}
              <span title={facts.target.project} style={{ ...line, flex: 1, minWidth: 0, fontSize: FONT.sm, color: TEXT.secondary }}>
                {facts.projectName}
                {facts.branch ? ` [${facts.branch}]` : ''}
              </span>
              <span style={{ whiteSpace: 'nowrap', fontSize: FONT.sm, color: isOver ? TEXT.secondary : STATE.attention.text }}>
                {isOver ? 'no longer waiting' : kindLabel(card.item)}
                {since ? <span style={{ color: TEXT.secondary }}>{` · ${formatRelativeTime(since)}`}</span> : null}
              </span>
              {!isPrompt && (
                <button type="button" title="Go to the session itself" onMouseDown={(e) => e.preventDefault()} onClick={() => actions.onOpenSession(card)} style={{ ...buttonStyle('quiet'), padding: '0 5px' }}>
                  Open
                </button>
              )}
            </div>
            {facts.lastPrompt && (
              <div title={facts.lastPrompt} style={{ ...line, marginTop: '3px', fontSize: FONT.sm, color: TEXT.secondary }}>
                <span style={{ color: HINT_TEXT_COLOR }}>You last wrote: </span>
                {facts.lastPrompt}
              </div>
            )}
          </>
        )}
      </header>

      {returned.map((c) => (
        <div key={c.id} role="alert" style={{ display: 'flex', gap: '8px', alignItems: 'center', padding: '4px 10px', fontSize: FONT.sm, color: STATE.warn.text, borderBottom: `1px solid ${LINE.subtle}` }}>
          <span style={{ flex: 1, minWidth: 0 }}>{`Not sent to “${titleOf(c)}”: ${c.problem}`}</span>
          <button type="button" style={buttonStyle('secondary')} onMouseDown={(e) => e.preventDefault()} onClick={() => actions.onGoTo(c.id)}>Go back</button>
        </div>
      ))}
      {card?.problem && (
        <div role="alert" style={{ padding: '4px 10px', fontSize: FONT.sm, color: STATE.warn.text, borderBottom: `1px solid ${LINE.subtle}` }}>
          {`Your reply was not sent: ${card.problem}`}
        </div>
      )}
      {isOver && (
        <div role="status" style={{ padding: '4px 10px', fontSize: FONT.sm, color: STATE.warn.text, borderBottom: `1px solid ${LINE.subtle}` }}>
          This session is not waiting any more: it was answered somewhere else, or it went on by itself. ⌘] goes on.
        </div>
      )}
      {card && (isPrompt || card.item.kind === 'error') && !isOver && (
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', padding: '7px 10px', borderBottom: `1px solid ${LINE.subtle}`, background: STATE.warn.bg }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: FONT.md, wordBreak: 'break-word', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
            <span style={{ color: STATE.warn.text }}>{isPrompt ? 'At a prompt in its terminal: ' : 'Stopped by an error: '}</span>
            {card.item.text}
          </span>
          {isPrompt && (
            <button ref={openRef} type="button" style={buttonStyle('primary')} onClick={() => actions.onOpenSession(card)}>Open the session ↩</button>
          )}
        </div>
      )}

      {card && facts ? (
        <SessionConversation
          key={`${card.id} ${visit.current.n}`}
          target={facts.target}
          onClose={actions.onLeave}
          panel={{
            working: facts.working,
            lastPrompt: facts.lastPrompt,
            replyRequest: isPrompt ? 0 : visit.current.n,
            onReplyFocused: () => undefined,
            onEngaged: () => undefined,
            onLeave: () => actions.onSent(card),
            onModel: () => undefined,
            onTurn: () => undefined,
            onAnsweredAway: () => undefined, // `onSending` follows the reply itself
            onNoteAway: (_to, note) => actions.onNote(card, note),
            onReplyEdited: () => undefined,
            scrollerRef,
            placeRef,
            deciding: {
              question: canQuote ? { text: card.item.text, quote: card.item.text, since: since || 1 } : null,
              since,
              over: isOver ? 'It is not waiting for this any more.' : null,
              closed: isPrompt && !isOver ? 'It waits at a prompt: answer that in its terminal' : undefined,
              isTouched: () => visit.current.touched,
              onSending: () => actions.onSending(card),
            },
          }}
        />
      ) : (
        <End queue={queue} loading={loading} error={error} actions={actions} />
      )}
    </div>
  );
};
