/**
 * The Sessions side panel: the selected session beside the list
 * (docs/session-panel-design.md).
 *
 * This file is the frame: the divider, the header with what the row knows,
 * and when to read a transcript. The conversation and the reply box are the
 * ⌘O view itself (`SessionConversation` with `panel`), so there is one
 * renderer and one way to send. Showing a session only reads it.
 */
import { FC, useEffect, useRef, useState } from 'react';

import { holderOf, keyboardGoal } from '../answer-question/keyboard';
import { engineAfter, ReplyEngine } from '../cli/reply-engine';
import type { TurnState } from '../cli/session-turn';
import { countUse } from '../count-use';
import type { PullMark } from '../pull-state/pull-mark';
import { PullMarkText } from '../pull-state/PullMarkText';
import { ConversationPanelHost, ConversationTarget, SessionConversation } from '../session-conversation-ui';
import type { IdentityTarget } from '../session-identity-ui';
import type { SendToSource } from '../send-to/send-to';
import type { ReplyResult } from '../session-reply';
import { buttonStyle, chipStyle, ChipVariant, FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import { EngineLine } from './EngineLine';
import { DIVIDER_WIDTH, MIN_PANEL_WIDTH } from './panel-layout';
import { createSettler, Settler } from './panel-selection';
import type { SessionPanelState, Undelivered } from './use-session-panel';

/** What the row already knows, shown at once: nothing here is read for the panel. */
export interface PanelInfo {
  title: string;
  projectName: string;
  accountLabel?: string;
  branch?: string;
  pr?: { prNumber: number; prUrl: string };
  /** Its state on GitHub, when that is on and known (src/pull-state). */
  prMark?: PullMark | null;
  /** The dot's status: working, needs-attention, idle, or '' when unknown. */
  status: string;
  running: boolean;
  background: boolean;
  lastPrompt?: string;
}

const stateChip = (info: PanelInfo, turn: TurnState['state']): { label: string; variant: ChipVariant; color?: string } => {
  if (!info.running) return { label: 'not running', variant: 'neutral' };
  // Claude Code's own word first. The dot goes by a hook, which can miss an
  // event, and calls a turn of more than ten minutes idle.
  const status = turn === 'running' ? 'working' : turn === 'waiting' ? 'needs-attention' : turn === 'none' && info.status === 'working' ? 'idle' : info.status;
  if (status === 'needs-attention') return { label: 'waiting for you', variant: 'neutral', color: STATE.attention.text };
  if (status === 'working') return { label: 'working', variant: 'neutral', color: STATE.working.text };
  return { label: 'idle', variant: 'live' };
};

export const SessionPanel: FC<{
  width: number;
  onWidth: (px: number | null, done: boolean) => void;
  target: IdentityTarget | null;
  info: PanelInfo | null;
  /** The session left the list; it stays here until the selection moves. */
  held: boolean;
  /** ⌘O shows the same session over the window: only one of them may be typed in. */
  covered: boolean;
  replyRequest: number;
  onReplyFocused: () => void;
  onEngaged: () => void;
  focusList: () => void;
  onOpenFull: (target: IdentityTarget) => void;
  onOpenSession: () => void;
  onHide: () => void;
  onShowSession: (sessionId: string) => void;
  onSendTo: (text: string, source: SendToSource) => void;
  undelivered: Undelivered[];
  setUndelivered: SessionPanelState<unknown>['setUndelivered'];
  scrollerRef: ConversationPanelHost['scrollerRef'];
  placeRef: ConversationPanelHost['placeRef'];
}> = (props) => {
  const { target, info, width, undelivered, setUndelivered } = props;
  const id = target?.sessionId ?? null;
  // Two accounts can have a session with one id (in "Waiting for you"): that is
  // another conversation. A label that comes or goes on one row is not.
  const shownRef = useRef<{ id: string | null; account?: string; turn: number }>({ id: null, turn: 0 });
  const account = target?.accountLabel;
  const was = shownRef.current;
  const isSame = was.id === id && (!was.account || !account || was.account === account);
  if (!isSame || (account && !was.account)) shownRef.current = { id, account, turn: isSame ? was.turn : was.turn + 1 };
  const shownKey = id === null ? null : `${id}#${shownRef.current.turn}`;

  // The session whose transcript is read: behind `id` while rows fly past.
  const [settled, setSettled] = useState<string | null>(null);
  const settlerRef = useRef<Settler | null>(null);
  if (!settlerRef.current) {
    settlerRef.current = createSettler(setSettled, {
      now: () => performance.now(),
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (t) => window.clearTimeout(t),
    });
  }
  useEffect(() => () => settlerRef.current?.dispose(), []);
  useEffect(() => settlerRef.current?.select(shownKey), [shownKey]);
  useEffect(() => {
    if (props.replyRequest) settlerRef.current?.flush();
  }, [props.replyRequest, shownKey]);

  // Read, not only passed on the way down the list, or left behind a hidden
  // window or ⌘O.
  useEffect(() => {
    if (!settled || props.covered) return;
    const timer = window.setTimeout(() => !document.hidden && countUse('panel.session'), 3000);
    return () => window.clearTimeout(timer);
  }, [settled, props.covered]);

  const [engine, setEngine] = useState<{ id: string; of: ReplyEngine } | null>(null);
  const [turn, setTurn] = useState<{ id: string; state: TurnState['state'] } | null>(null);
  const keep = (to: ConversationTarget, message: string, unsure: boolean, note?: true) =>
    setUndelivered((list) => [
      ...list.filter((u) => u.sessionId !== to.sessionId || u.note !== note),
      { sessionId: to.sessionId, title: to.title || to.project.split('/').pop() || to.sessionId.slice(0, 8), message, unsure, ...(note ? { note } : {}) },
    ]);
  const onAnsweredAway: ConversationPanelHost['onAnsweredAway'] = (to, result: ReplyResult | null) => {
    if (!result?.ok) keep(to, result?.message ?? 'the request failed', result?.via === 'background-unconfirmed');
  };
  const dismiss = (sessionId: string) =>
    setUndelivered((list) => (list.some((u) => u.sessionId === sessionId) ? list.filter((u) => u.sessionId !== sessionId) : list));

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const bar = e.currentTarget;
    const from = { x: e.clientX, width };
    let last = width;
    bar.setPointerCapture(e.pointerId);
    const onMove = (m: PointerEvent) => {
      last = Math.max(MIN_PANEL_WIDTH, from.width + from.x - m.clientX);
      props.onWidth(last, false);
    };
    const onUp = () => {
      bar.removeEventListener('pointermove', onMove);
      if (last !== from.width) props.onWidth(last, true);
    };
    bar.addEventListener('pointermove', onMove);
    bar.addEventListener('lostpointercapture', onUp, { once: true });
  };

  const chip = info && stateChip(info, turn?.id === shownKey ? turn.state : 'unknown');
  const small = { ...buttonStyle('quiet'), padding: '0 5px' };
  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the side panel"
        title="Drag to resize · double-click for the default width"
        onPointerDown={startDrag}
        onDoubleClick={() => props.onWidth(null, true)}
        style={{ width: `${DIVIDER_WIDTH}px`, flexShrink: 0, cursor: 'col-resize', borderLeft: `1px solid ${LINE.subtle}`, boxSizing: 'border-box', touchAction: 'none' }}
      />
      <section
        data-session-panel
        aria-label={info ? `Conversation of ${info.title}` : 'Side panel'}
        // The document's click handler would take the focus back to the
        // search box, and with it any text selected here.
        onClick={(e) => {
          e.nativeEvent.stopPropagation();
          const t = e.target as HTMLElement;
          if (t.closest('textarea, input') || window.getSelection()?.toString()) return;
          // A button here must not leave ↑↓ dead — unless it moved the
          // focus itself (into the reply box), or it is an open question's.
          setTimeout(() => {
            const a = document.activeElement as HTMLElement | null;
            const holder = a?.closest('textarea, input, [role="dialog"], [data-ask-card], [data-messages]') ? holderOf(a) : 'nowhere';
            if (keyboardGoal('panel', holder, { what: 'panel clicked' }) === 'sessions') props.focusList();
          }, 0);
        }}
        style={{ width: `${width}px`, flexShrink: 0, minHeight: 0, display: 'flex', flexDirection: 'column', background: SURFACE.base, color: TEXT.primary }}
      >
        {undelivered.map((u) => (
          <div key={`${u.sessionId}${u.note ? ' note' : ''}`} role="alert" style={{ display: 'flex', gap: '6px', alignItems: 'center', padding: '4px 10px', fontSize: FONT.sm, color: STATE.warn.text, borderBottom: `1px solid ${LINE.subtle}` }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              {u.unsure ? 'Your reply to' : 'Not sent to'} “{u.title}”: {u.message}
            </span>
            {u.sessionId !== id && (
              <button style={buttonStyle('secondary')} onClick={() => props.onShowSession(u.sessionId)}>
                Show
              </button>
            )}
            <button style={small} aria-label="Dismiss" onClick={() => dismiss(u.sessionId)}>✕</button>
          </div>
        ))}
        {!target || !info || !chip ? (
          <div style={{ margin: 'auto', padding: '0 24px', textAlign: 'center', color: HINT_TEXT_COLOR, fontSize: FONT.md, lineHeight: 1.7 }}>
            {info && !target ? 'This one is not a Claude Code session: CodeV does not show its conversation yet, ↩ opens it' : '↑ ↓ or click a session to read it here'}
            <br />
            r replies · ⌥↑ ⌥↓ scroll · ↩ or double-click opens it
            <br />
            ⇧⌘P hides this panel and brings it back
          </div>
        ) : (
          <>
            <header style={{ padding: '6px 10px', borderBottom: `1px solid ${LINE.subtle}` }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span title={info.title} style={{ flex: 1, minWidth: 0, fontSize: FONT.heading, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {info.title}
                </span>
                <button style={small} title="Open the session (↩)" onClick={props.onOpenSession}>Open ↩</button>
                <button style={small} title="The whole conversation, with Find (⌘O)" onClick={() => props.onOpenFull(target)}>⌘O</button>
                <button style={small} title="Hide the side panel (⇧⌘P)" aria-label="Hide the side panel" onClick={props.onHide}>
                  <span style={{ color: HINT_TEXT_COLOR, marginRight: '4px' }}>⇧⌘P</span>✕
                </button>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 6px', marginTop: '3px', fontSize: FONT.sm, color: TEXT.secondary }}>
                <span style={{ ...chipStyle(chip.variant), ...(chip.color ? { color: chip.color, borderColor: chip.color } : {}) }}>
                  {chip.label}
                </span>
                {info.background && <span style={chipStyle()}>background</span>}
                {info.accountLabel && <span style={chipStyle('lineage')}>{info.accountLabel}</span>}
                {info.pr && (
                  <button
                    title={info.prMark ? `${info.pr.prUrl}\n${info.prMark.tip}` : info.pr.prUrl}
                    onClick={() => window.electronAPI.openExternal(info.pr!.prUrl)}
                    style={{ ...chipStyle('list'), background: 'transparent', cursor: 'pointer', fontFamily: 'inherit' }}
                  >
                    PR #{info.pr.prNumber}
                    <PullMarkText mark={info.prMark ?? null} />
                  </button>
                )}
                <span title={target.project} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {info.projectName}
                  {info.branch ? ` [${info.branch}]` : ''}
                </span>
                {engine?.id === shownKey && engine && <EngineLine engine={engine.of} />}
              </div>
              {props.held && (
                <div style={{ marginTop: '3px', fontSize: FONT.sm, color: HINT_TEXT_COLOR }}>
                  No longer in this list. ↓ goes on to the next one.
                </div>
              )}
            </header>
            {settled === shownKey && !props.covered ? (
              <SessionConversation
                key={shownKey}
                target={{
                  sessionId: target.sessionId,
                  project: target.project,
                  accountLabel: target.accountLabel,
                  title: info.title,
                  expired: target.expired,
                  background: target.background,
                }}
                onClose={props.focusList}
                // By its title only: `info.title` can be a first prompt or a folder.
                onSendTo={(text, source) => props.onSendTo(text, { ...source, title: target.fallbackTitle ?? '' })}
                panel={{
                  working: info.status === 'working',
                  lastPrompt: info.lastPrompt,
                  replyRequest: props.replyRequest,
                  onReplyFocused: props.onReplyFocused,
                  onEngaged: props.onEngaged,
                  onLeave: props.focusList,
                  onEngine: (news, fresh) =>
                    setEngine((was) => {
                      const of = engineAfter(!fresh && was?.id === shownKey ? was.of : null, news);
                      if (!of) return null;
                      return was?.id === shownKey && was.of === of ? was : { id: shownKey, of };
                    }),
                  onTurn: (state) => setTurn({ id: shownKey, state }),
                  onAnsweredAway,
                  onNoteAway: (to, note) => keep(to, note, true, true),
                  onReplyEdited: () => dismiss(target.sessionId),
                  scrollerRef: props.scrollerRef,
                  placeRef: props.placeRef,
                }}
              />
            ) : (
              <div style={{ flex: 1 }} />
            )}
          </>
        )}
      </section>
    </>
  );
};

/** The button in the chip row; only there while the setting is on. */
export const SessionPanelButton: FC<{
  visible: boolean;
  tooNarrow: boolean;
  onToggle: () => void;
}> = ({ visible, tooNarrow, onToggle }) => (
  <span
    role="button"
    tabIndex={0}
    aria-pressed={visible}
    aria-label="Side panel"
    data-tip={
      tooNarrow
        ? 'The window is too narrow for the side panel — make it wider'
        : visible
          ? 'Hide the side panel (⇧⌘P)'
          : 'Show the selected session beside the list (⇧⌘P)'
    }
    onMouseDown={(e) => e.preventDefault()}
    onClick={onToggle}
    onKeyDown={(e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      onToggle();
    }}
    style={{
      ...chipStyle(visible ? 'accent' : 'neutral'),
      borderRadius: RADIUS.chip,
      cursor: 'pointer',
      opacity: tooNarrow ? 0.5 : 1,
    }}
  >
    ◨
  </span>
);
