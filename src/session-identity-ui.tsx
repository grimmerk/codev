/**
 * Sessions tab: everything about ONE session's identity — the right-click
 * copy menu, ⌘⇧C, and the detail view.
 *
 * `switcher-ui.tsx` only calls `useSessionIdentityUi` and places what it
 * returns; all state lives here. The values come from the main process
 * (`getSessionIdentity`), which uses the same resolver as `codev session`.
 *
 * The detail view is ONE component (`SessionDetail`) in TWO hosts, kept so
 * the owner can try both and delete one:
 *   - HOST B `SessionDetailOverlay` — a modal over the list (⌘I)
 *   - HOST C `SessionDetailInline`  — expands under the row (⌘→, ⌘← closes;
 *     ⌘↓ / ⌘↑ do the same)
 * Removing a host = deleting its component, its state and the lines tagged
 * with its name in the hook below.
 *
 * The menu is drawn in the page rather than with a native `Menu.popup`: in
 * menu-bar mode the window hides itself on blur, and a native menu may take
 * focus away from it.
 */
import { isClaudeRow } from './session-list-view';
import { FC, ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import {
  formatReference,
  IDENTITY_FIELDS,
  IdentityFieldKey,
  identityFieldValue,
  SessionIdentity,
} from './cli/session-identity-fields';
import {
  detailRowKey,
  formatDetailLines,
  isCopyAllKey,
  linesLabel,
  markedRows,
  toggleMark,
} from './detail-copy';
import { countUse } from './count-use';
import type { SendToSource } from './send-to/send-to';
import { ConversationHandle, ConversationTarget, SessionConversation } from './session-conversation-ui';
import { isExpiredRow } from './session-expired';
import { truncateMiddle } from './session-search';
import { ACCENT, FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from './ui-tokens';

/** What the row knows about its session — enough to ask main for the rest. */
export interface IdentityTarget {
  sessionId: string;
  project: string;
  accountLabel?: string;
  /** The title the row shows (a saved list may have captured it). */
  fallbackTitle?: string;
  /** The rendered row, not the session: see `sessionRowKey`. */
  rowKey: string;
  /** The row's `expired` marker (#135): the conversation shows no reply box. */
  expired?: boolean;
  /** A full-text search hit: the conversation opens at that message. */
  jumpTo?: ConversationTarget['jumpTo'];
  /**
   * A running background session with no attach viewer: a reply is handed
   * over by a hidden `claude --resume`, not typed (background-reply.ts).
   * Only for the reply box's wording; main decides the route.
   */
  background?: boolean;
}

/**
 * What makes a RENDERED Sessions row unique. One session id can be on screen
 * more than once — a pinned copy and the row itself, or several running
 * processes with the same id (a resumed copy, a /branch parent and child) —
 * so the id alone is not a key. The list's React key and the inline details
 * panel both use this, so they cannot disagree about which row is which.
 */
export const sessionRowKey = (session: any): string =>
  `${session.__pinnedRow ? 'pin:' : ''}${session.__waiting ? `wait:${session.__waiting.session.account}:` : ''}${session.__away ? `away:${session.__away.account}:` : ''}${session.__live ? `live:${session.__live.pid}:` : ''}${session.sessionId}`;

/**
 * Build the target from a Sessions-tab row; null for a row with no session
 * id. `expired` is the tab's set of sessions whose transcript is gone.
 */
export const identityTargetOf = (
  session: any,
  titles: Record<string, string>,
  expired: Record<string, true> = {},
  /**
   * The live join's facts by session id. A history row does not carry
   * `__live` (only synthetic live rows do), so a background session's
   * ordinary row is found here.
   */
  liveBySession: Record<string, { background?: boolean; hasViewer?: boolean }> = {},
): IdentityTarget | null => {
  if (!isClaudeRow(session) || !session.sessionId) return null;
  const live = session.__live ?? liveBySession[session.sessionId];
  return {
    sessionId: session.sessionId,
    project: session.project || '',
    accountLabel: session.accountLabel ?? session.__listMember?.accountLabel,
    fallbackTitle: titles[session.sessionId] || session.__listMember?.title,
    rowKey: sessionRowKey(session),
    expired: isExpiredRow(session, expired),
    background: !!(live?.background && !live?.hasViewer),
  };
};

const PANEL_STYLE = {
  background: SURFACE.panel,
  border: `1px solid ${LINE.default}`,
  borderRadius: RADIUS.window,
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
  outline: 'none',
} as const;
const ACTIVE_BG = SURFACE.cursor;
const FOCUS_RING = `inset 0 0 0 1px ${ACCENT.base}`;
const DIM = HINT_TEXT_COLOR;
const MONO = 'Menlo, Monaco, "Courier New", monospace';

const EMPTY_NOTE: Partial<Record<IdentityFieldKey, string>> = {
  title: 'no title',
  transcriptPath: 'not found',
  resumeCommand: 'not available',
};

// ---------------------------------------------------------------------------
// The detail component — shared by both hosts
// ---------------------------------------------------------------------------

type DetailRow = {
  key: string;
  label: string;
  value: string;
  note?: string;
  /** The `/branch` parent's id, on the "Branched from" row only. */
  sessionId?: string;
};

/** Beside a resume command, and in the banner after it was copied. */
const CODEX_UNSURE_NOTE =
  'git did not say whose repository this is: check which Codex account it uses';

export const detailRows = (identity: SessionIdentity): DetailRow[] => {
  const rows: DetailRow[] = IDENTITY_FIELDS.map(({ key, label }) => ({
    key,
    label,
    value: identityFieldValue(identity, key),
    note:
      key === 'title' && identity.titleKind === 'ai'
        ? 'auto-generated — not a /rename name'
        : key === 'title' && identity.titleKind === 'unknown'
          ? 'captured earlier — may be auto-generated'
          : key === 'transcriptPath' && identity.transcriptOutsideProjectSlug
            ? "not under this project's own directory"
            : key === 'resumeCommand' && identity.codexUnsure
              ? CODEX_UNSURE_NOTE
              : undefined,
  }));
  // Account sits after the id: it is shown and copyable, but is not one of
  // the menu's copy actions.
  rows.splice(2, 0, {
    key: 'account',
    label: 'Account',
    value: identity.account,
  });
  // #142 C1: the session this one was copied from by /branch, after the
  // title it shares with it. Only when there is one — most sessions are not
  // copies, and an empty line would read as missing data.
  if (identity.branchedFrom) {
    const { sessionId, title } = identity.branchedFrom;
    rows.splice(1, 0, {
      key: 'branchedFrom',
      label: 'Branched from',
      value: formatReference(title, sessionId),
      note: title ? undefined : 'no title',
      sessionId,
    });
  }
  return rows;
};

const SessionDetail: FC<{
  identity: SessionIdentity;
  onCopy: (label: string, value: string) => void;
  /** Highlighted row (the overlay drives this; inline leaves it unset). */
  activeIndex?: number;
  /** A row was hovered or took keyboard focus. */
  onActiveIndex?: (i: number) => void;
  /**
   * "Branched from" selects the parent in the list instead of copying, when
   * the host can do that (#142 C1).
   */
  onShowSession?: (sessionId: string) => void;
  /**
   * Multi-line copy (overlay only): the marked rows' keys. Set → Space marks
   * the focused row and Enter copies the marked ones (detail-copy.ts).
   */
  marked?: ReadonlySet<string>;
  onToggleMark?: (row: DetailRow) => void;
  onCopyMarked?: () => void;
  /** Rows to flash "copied" on after a multi-line copy. */
  flashKeys?: ReadonlySet<string>;
}> = ({ identity, onCopy, activeIndex, onActiveIndex, onShowSession, marked, onToggleMark, onCopyMarked, flashKeys }) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const marking = !!marked && !!onToggleMark && !!onCopyMarked;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // Where the pointer last was, to tell a real move from a scroll under it.
  const pointer = useRef({ x: -1, y: -1 });
  return (
    <div>
      {detailRows(identity).map((row, i) => {
        const empty = !row.value;
        const selects = !!(row.sessionId && onShowSession);
        const activate = () => {
          if (empty) return;
          if (selects) {
            onShowSession!(row.sessionId!);
            return;
          }
          onCopy(row.label, row.value);
          setCopiedKey(row.key);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopiedKey(null), 1200);
        };
        return (
          <div
            key={row.key}
            role="button"
            aria-disabled={empty}
            aria-pressed={marking ? marked!.has(row.key) : undefined}
            // A real focus target, so the button role is honest: Enter and
            // Space copy. A row with nothing to copy is skipped.
            tabIndex={empty ? -1 : 0}
            data-detail-row={i}
            // Focus must be visible. The overlay shows it as the active-row
            // highlight (onActiveIndex); the inline host has no highlight, so
            // there the row gets a ring — set on focus and cleared on blur,
            // as terminal-tab.tsx does. Only the keyboard can focus a row
            // (a click does not move focus), so this never shows on a click.
            onFocus={(e) => {
              if (onActiveIndex) onActiveIndex(i);
              else e.currentTarget.style.boxShadow = FOCUS_RING;
            }}
            onBlur={(e) => { e.currentTarget.style.boxShadow = 'none'; }}
            onKeyDown={(e) => {
              const action = detailRowKey(e, marking, marked?.size ?? 0);
              if (action.kind === 'none') return;
              e.preventDefault();
              e.stopPropagation();
              if (action.kind === 'toggleMark') onToggleMark!(row);
              else if (action.kind === 'copyMarked') onCopyMarked!();
              else if (action.kind === 'activate') activate();
            }}
            data-tip={
              empty
                ? undefined
                : selects
                  ? 'Made from this session by /branch — click to select it in the list'
                  : `Click to copy the ${row.label.toLowerCase()}`
            }
            // A click copies without moving focus: inline, it stays in the
            // search box; in the overlay, on the row the keyboard is on.
            onMouseDown={(e) => e.preventDefault()}
            // Overlay only (it passes onActiveIndex): the pointer moves keyboard
            // focus, so the highlighted row IS the focused one and Enter
            // copies what is highlighted. Real movement only — a row that
            // scrolls under a resting pointer must not take focus back from
            // the arrow keys. Inline, hovering never touches focus.
            onMouseMove={(e) => {
              if (!onActiveIndex) return;
              // Recorded on every row, empty ones included: otherwise a
              // pointer that crosses an empty row and comes back to the same
              // spot would look like it had not moved.
              const { clientX: x, clientY: y } = e;
              const moved = pointer.current.x !== x || pointer.current.y !== y;
              pointer.current = { x, y };
              if (empty) return;
              if (moved && document.activeElement !== e.currentTarget) {
                e.currentTarget.focus({ preventScroll: true });
              }
            }}
            onClick={(e) => {
              e.stopPropagation();
              activate();
            }}
            style={{
              display: 'flex',
              gap: '10px',
              padding: '3px 8px',
              borderRadius: RADIUS.control,
              cursor: empty ? 'default' : 'pointer',
              backgroundColor: i === activeIndex ? ACTIVE_BG : 'transparent',
              outline: 'none',
            }}
          >
            {marking && (
              <span
                aria-label={marked!.has(row.key) ? 'marked' : undefined}
                style={{ width: '12px', flexShrink: 0, color: STATE.live.text, fontSize: FONT.sm, paddingTop: '1px' }}
              >
                {marked!.has(row.key) ? '✓' : ''}
              </span>
            )}
            <span style={{ width: '104px', flexShrink: 0, color: i === activeIndex ? TEXT.secondary : DIM, fontSize: FONT.sm, paddingTop: '1px' }}>
              {row.label}
            </span>
            <span
              style={{
                flex: 1,
                minWidth: 0,
                color: empty ? DIM : TEXT.primary,
                fontSize: FONT.sm,
                fontFamily:
                  row.key === 'title' || row.key === 'account' || row.key === 'branchedFrom'
                    ? undefined
                    : MONO,
                wordBreak: 'break-all',
                whiteSpace: 'pre-wrap',
              }}
            >
              {empty ? `(${EMPTY_NOTE[row.key as IdentityFieldKey] ?? 'none'})` : row.value}
              {row.note && <span style={{ color: STATE.warn.text, fontFamily: 'inherit' }}>{`  — ${row.note}`}</span>}
            </span>
            <span style={{ width: '46px', flexShrink: 0, textAlign: 'right', color: STATE.live.text, fontSize: FONT.xs }}>
              {copiedKey === row.key || flashKeys?.has(row.key) ? 'copied' : ''}
            </span>
          </div>
        );
      })}
    </div>
  );
};

// --- HOST C: inline, under the row -----------------------------------------

const SessionDetailInline: FC<{
  identity: SessionIdentity;
  onCopy: (label: string, value: string) => void;
  onShowSession?: (sessionId: string) => void;
}> = ({ identity, onCopy, onShowSession }) => {
  // A row near the bottom of the list would open its panel below the fold.
  const panelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    panelRef.current?.scrollIntoView({ block: 'nearest' });
  }, [identity.sessionId]);
  return (
  <div
    ref={panelRef}
    style={{
      margin: '0 4px 4px 27px',
      padding: '4px 0',
      borderLeft: '2px solid #3a6d7a',
      backgroundColor: 'rgba(255, 255, 255, 0.03)',
      borderRadius: '0 4px 4px 0',
    }}
  >
    <SessionDetail identity={identity} onCopy={onCopy} onShowSession={onShowSession} />
    <div style={{ color: HINT_TEXT_COLOR, fontSize: FONT.xs, padding: '2px 8px 0' }}>
      click a line to copy · ⌘← or Esc closes · ⌘I for keyboard access · ⌘O conversation
    </div>
  </div>
  );
};

// --- HOST B: overlay --------------------------------------------------------

const SessionDetailOverlay: FC<{
  identity: SessionIdentity;
  onCopy: (label: string, value: string) => void;
  onClose: () => void;
  /** ⌘O: the conversation of the same session (the row menu offers it too). */
  onOpenConversation: () => void;
  onShowSession?: (sessionId: string) => void;
}> = ({ identity, onCopy, onClose, onOpenConversation, onShowSession }) => {
  const rows = detailRows(identity);
  const [active, setActive] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // Multi-line copy: Space marks, Enter copies the marked rows, ⌘A copies all.
  const [marked, setMarked] = useState<ReadonlySet<string>>(() => new Set());
  const [flash, setFlash] = useState<ReadonlySet<string>>(() => new Set());
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);
  // Marks belong to the session they were made on.
  useEffect(() => { setMarked(new Set()); }, [identity.sessionId]);
  const copyLines = (picked: DetailRow[]) => {
    if (picked.length === 0) return;
    onCopy(linesLabel(picked.length), formatDetailLines(picked));
    // Copied: the marks have done their job, so the next Enter copies the
    // focused line again rather than repeating this block.
    setMarked(new Set());
    setFlash(new Set(picked.map((r) => r.key)));
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(new Set()), 1200);
  };
  // Keyboard focus sits on a ROW (the rows are the buttons); the highlight
  // follows it through the rows' onFocus.
  const focusRow = (i: number) =>
    dialogRef.current
      ?.querySelector<HTMLElement>(`[data-detail-row="${i}"]`)
      ?.focus();
  /** The next row that has something to copy, wrapping around. */
  const step = (delta: number) => {
    for (let n = 1; n <= rows.length; n++) {
      const next = (active + delta * n + rows.length * n) % rows.length;
      if (rows[next].value) {
        focusRow(next);
        return;
      }
    }
  };
  // On open: the first row that can be copied, else the dialog itself.
  useEffect(() => {
    const first = rows.findIndex((r) => r.value);
    if (first >= 0) focusRow(first);
    else dialogRef.current?.focus();
    // Once per opened session — not on every highlight change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity.sessionId]);
  return (
    <div
      data-settings-panel
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.45)',
        zIndex: 1000,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Session details"
        tabIndex={-1}
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Tab') {
            // Keep focus inside the dialog: Tab walks the rows like ↑↓.
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape' || (e.metaKey && (e.key === 'i' || e.key === 'I'))) {
            e.preventDefault();
            onClose();
          } else if (e.metaKey && !e.shiftKey && (e.key === 'o' || e.key === 'O')) {
            e.preventDefault();
            onOpenConversation();
          } else if (isCopyAllKey(e)) {
            // ⌘A would select the page's text; here it copies every line.
            e.preventDefault();
            copyLines(rows.filter((r) => r.value));
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            step(1);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            step(-1);
          }
          // Enter / Space are handled by the focused row itself (Space
          // marks it, Enter copies the marked rows or the focused one).
        }}
        style={{
          ...PANEL_STYLE,
          marginTop: '90px',
          width: 'min(640px, calc(100vw - 40px))',
          padding: '8px',
          // Long paths wrap; in a short window the rows must scroll inside
          // the dialog instead of running off the bottom. Moving focus with
          // the keyboard scrolls the focused row into view.
          maxHeight: 'calc(100vh - 110px)',
          overflowY: 'auto',
          overflowX: 'hidden',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ fontSize: FONT.sm, color: DIM, padding: '2px 8px 6px' }}>
          Session details — click a line to copy (↑↓ or Tab · Space marks · Enter copies marked or this line · ⌘A copies all · ⌘O conversation · Esc)
        </div>
        <SessionDetail
          identity={identity}
          // A single line copied by click or Enter: the marks are not what
          // was copied, so they go too — the next Enter must not copy them.
          onCopy={(label, value) => {
            setMarked(new Set());
            onCopy(label, value);
          }}
          activeIndex={active}
          onActiveIndex={setActive}
          onShowSession={onShowSession}
          marked={marked}
          onToggleMark={(row) => setMarked((m) => toggleMark(m, row))}
          onCopyMarked={() => copyLines(markedRows(rows, marked))}
          flashKeys={flash}
        />
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// The right-click menu
// ---------------------------------------------------------------------------

export type MenuItem =
  | { kind: 'action'; label: string; preview?: string; hint?: string; key?: string; disabled?: boolean; run: () => void }
  | { kind: 'separator' };

const MENU_WIDTH = 360;
// Only one menu is ever open, so a fixed prefix is unique.
const menuItemId = (i: number): string => `codev-session-menu-item-${i}`;

const SessionContextMenu: FC<{
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}> = ({ x, y, items, onClose }) => {
  const actionable = items
    .map((item, i) => (item.kind === 'action' && !item.disabled ? i : -1))
    .filter((i) => i >= 0);
  const [active, setActive] = useState(actionable[0] ?? -1);
  const move = (delta: number) => {
    if (actionable.length === 0) return;
    const at = actionable.indexOf(active);
    setActive(actionable[(at + delta + actionable.length) % actionable.length]);
  };
  // A menu left open while the window hides would still be there on return.
  useEffect(() => {
    window.addEventListener('blur', onClose);
    return () => window.removeEventListener('blur', onClose);
  }, [onClose]);
  const height = items.reduce((h, it) => h + (it.kind === 'separator' ? 9 : 26), 12);
  const left = Math.max(4, Math.min(x, window.innerWidth - MENU_WIDTH - 8));
  const top = Math.max(4, Math.min(y, window.innerHeight - height - 8));
  return (
    <div
      data-settings-panel
      // The backdrop: any click or right-click outside the menu closes it.
      onClick={onClose}
      onContextMenu={(e) => { e.preventDefault(); onClose(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 1100 }}
    >
      <div
        role="menu"
        aria-label="Session actions"
        // Focus stays on the menu; this tells assistive tech which item the
        // arrow keys are on.
        aria-activedescendant={active >= 0 ? menuItemId(active) : undefined}
        tabIndex={0}
        ref={(el) => el?.focus()}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            move(1);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            move(-1);
          } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            const item = items[active];
            if (item?.kind === 'action' && !item.disabled) item.run();
          }
        }}
        style={{ ...PANEL_STYLE, position: 'fixed', left, top, width: MENU_WIDTH, padding: '6px' }}
      >
        {items.map((item, i) =>
          item.kind === 'separator' ? (
            <div key={i} role="separator" style={{ borderTop: `1px solid ${LINE.default}`, margin: '4px 2px' }} />
          ) : (
            <div
              key={i}
              id={menuItemId(i)}
              role="menuitem"
              aria-disabled={item.disabled}
              onMouseEnter={() => { if (!item.disabled) setActive(i); }}
              onClick={() => { if (!item.disabled) item.run(); }}
              style={{
                display: 'flex',
                alignItems: 'baseline',
                gap: '10px',
                padding: '4px 8px',
                borderRadius: RADIUS.control,
                cursor: item.disabled ? 'default' : 'pointer',
                backgroundColor: i === active ? ACTIVE_BG : 'transparent',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ color: item.disabled ? TEXT.disabled : TEXT.primary, fontSize: FONT.md, flexShrink: 0 }}>
                {item.label}
              </span>
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  textAlign: 'right',
                  color: item.disabled ? TEXT.disabled : i === active ? TEXT.secondary : DIM,
                  fontSize: FONT.xs,
                  fontFamily: item.hint ? undefined : MONO,
                }}
              >
                {item.hint ?? item.preview ?? ''}
              </span>
              {item.key && (
                <span style={{ color: item.disabled ? TEXT.disabled : i === active ? TEXT.secondary : DIM, fontSize: FONT.xs, flexShrink: 0 }}>
                  {item.key}
                </span>
              )}
            </div>
          ),
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// The hook switcher-ui.tsx uses
// ---------------------------------------------------------------------------

export const useSessionIdentityUi = (opts: {
  /** Short confirmation line (the app's banner). */
  notify: (message: string, stays?: boolean) => void;
  /** Give keyboard focus back to the search box. */
  restoreFocus: () => void;
  /**
   * Session actions the host adds below the copy items (pin groups, item 18).
   * The menu closes before an item runs, WITHOUT restoring focus — an action
   * may open a dialog of its own, so each one hands focus back itself.
   */
  extraItems?: (target: IdentityTarget) => MenuItem[];
  /**
   * Select a session's row in the list (the "Branched from" line, #142 C1).
   * False when it is not in the list; the host says why.
   */
  showSession?: (sessionId: string) => boolean;
  /** Go on with the open conversation in the side panel (⇧⌘P). */
  onToPanel?: () => void;
  /** ⇧⌘O: the selected session's terminal, live in the Term tab (src/rex-live). Absent while that is off. */
  onTerminalHere?: () => void;
  /** Selected text of the conversation, for the reply of another session (send-to/). */
  onSendTo?: (text: string, source: SendToSource) => void;
  /** The target on the row its session has in the list now, or null (switcher/shown-row.ts). */
  onShownRow?: (target: IdentityTarget) => IdentityTarget | null;
}) => {
  const {
    notify,
    restoreFocus,
    extraItems,
    showSession,
    onToPanel,
    onTerminalHere,
    onSendTo,
    onShownRow,
  } = opts;
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    target: IdentityTarget;
    identity: SessionIdentity;
  } | null>(null);
  // The row's target too: ⌘O in the overlay opens that session's conversation.
  const [overlay, setOverlay] = useState<{ identity: SessionIdentity; target: IdentityTarget } | null>(null); // HOST B
  const [inline, setInline] = useState<{ rowKey: string; identity: SessionIdentity } | null>(null); // HOST C
  // The conversation view (session-conversation-ui.tsx): a full-window layer.
  const [conversation, setConversation] = useState<ConversationTarget | null>(null);
  const conversationRef = useRef<ConversationHandle | null>(null);
  const inlineRef = useRef(inline);
  inlineRef.current = inline;
  // The menu and the overlay take their own keys while they hold focus. They
  // can lose it without closing — the window is hidden and shown again, and
  // the app puts focus back in the search box — so the search box's handler
  // has to know they are open (see handleKey).
  const layerOpenRef = useRef({ menu: false, overlay: false, conversation: false });
  layerOpenRef.current = { menu: !!menu, overlay: !!overlay, conversation: !!conversation };
  // HOST C: is the expanded row actually on screen in THIS render? `inlineFor`
  // sets it while the rows are built. A panel whose row is gone — filtered
  // out by a search, folded, dropped by a refresh, another tab — must not
  // keep taking Esc and ⌘↑, so the keys check this and the effect below
  // drops the state. Derived from what was rendered, not a second copy of it.
  const inlineShownRef = useRef(false);
  inlineShownRef.current = false;
  useEffect(() => {
    if (inline && !inlineShownRef.current) setInline(null);
  });

  const fetchIdentity = useCallback(
    async (
      target: IdentityTarget,
      noCommand?: boolean,
    ): Promise<SessionIdentity | null> => {
      try {
        const identity = await window.electronAPI.getSessionIdentity(
          target.sessionId,
          target.project,
          target.accountLabel,
          target.fallbackTitle,
          noCommand,
        );
        if (!identity) notify('Could not read this session’s details');
        return identity;
      } catch {
        notify('Could not read this session’s details');
        return null;
      }
    },
    [notify],
  );

  // Main asks git on the way, which takes its own time: an answer can come
  // after that of a later question. Only the last one asked for is shown, or
  // copied, or a menu would turn into another session's under the pointer.
  const askedRef = useRef({ view: 0, copy: 0 });
  const fetchLast = useCallback(
    async (use: 'view' | 'copy', target: IdentityTarget) => {
      const mine = ++askedRef.current[use];
      // What is copied by this way is the reference: no command, so no git.
      const identity = await fetchIdentity(target, use === 'copy');
      return mine === askedRef.current[use] ? identity : null;
    },
    [fetchIdentity],
  );

  // Whoever has gone on, by a key, a press or to another window, does not
  // want a menu that comes late: it would lie over what is there by then.
  useEffect(() => {
    const goneOn = (e: Event) => {
      // On the way down `blur` is heard of every element, too.
      if (e.type === 'blur' && e.target !== window) return;
      // A key still held from the one that asked, or a modifier alone.
      const { repeat, key } = e as KeyboardEvent;
      if (repeat || /^(Meta|Control|Alt|Shift)$/.test(key)) return;
      askedRef.current.view++;
    };
    const events = ['keydown', 'pointerdown', 'blur'];
    events.forEach((e) => window.addEventListener(e, goneOn, true));
    return () =>
      events.forEach((e) => window.removeEventListener(e, goneOn, true));
  }, []);

  const copy = useCallback(
    (label: string, value: string, note?: string) => {
      if (!value) return;
      askedRef.current.copy++;
      window.electronAPI
        .copyText(value)
        .then((ok) =>
          // A multi-line copy (⌘I marks / ⌘A) shows its lines joined on one line.
          notify(
            ok
              ? `Copied ${label.toLowerCase()}: ${truncateMiddle(value.replace(/\n/g, ' · '), 90)}${note ? ` — ${note}` : ''}`
              : `Could not copy the ${label.toLowerCase()}`,
          ),
        )
        .catch(() => notify(`Could not copy the ${label.toLowerCase()}`));
    },
    [notify],
  );

  const closeMenu = useCallback(() => {
    setMenu(null);
    restoreFocus();
  }, [restoreFocus]);

  const closeOverlay = useCallback(() => { // HOST B
    setOverlay(null);
    restoreFocus();
  }, [restoreFocus]);

  const openOverlay = useCallback( // HOST B
    async (target: IdentityTarget) => {
      const identity = await fetchLast('view', target);
      if (identity) setOverlay({ identity, target });
    },
    [fetchLast],
  );

  const closeConversation = useCallback(() => {
    setConversation(null);
    restoreFocus();
  }, [restoreFocus]);

  const openConversation = useCallback((target: IdentityTarget) => {
    setMenu(null);
    setOverlay(null);
    countUse(target.jumpTo ? 'conversation.hit' : 'conversation.open');
    setConversation({
      sessionId: target.sessionId,
      project: target.project,
      accountLabel: target.accountLabel,
      title: target.fallbackTitle,
      expired: target.expired,
      jumpTo: target.jumpTo,
      background: target.background,
    });
  }, []);

  // HOST C: under the row that session has in the list now.
  const showInline = useCallback(
    (target: IdentityTarget, identity: SessionIdentity) => {
      const shown = onShownRow ? onShownRow(target) : target;
      if (shown) setInline({ rowKey: shown.rowKey, identity });
      // No row to stand under (an animal of the thin row, in a search that leaves it out).
      else setOverlay({ identity, target });
    },
    [],
  );

  const openInline = useCallback( // HOST C
    async (target: IdentityTarget) => {
      const identity = await fetchLast('view', target);
      if (identity) showInline(target, identity);
    },
    [fetchLast, showInline],
  );

  /** Row `onContextMenu`. */
  const openMenu = useCallback(
    async (e: { preventDefault: () => void; clientX: number; clientY: number }, target: IdentityTarget | null) => {
      e.preventDefault();
      if (!target) return;
      const { clientX: x, clientY: y } = e;
      const identity = await fetchLast('view', target);
      if (identity) setMenu({ x, y, target, identity });
    },
    [fetchLast],
  );

  /**
   * ⌘O / ⌘I / ⇧⌘C by name — the keys below and the command palette
   * (commands.ts) both come here, so the two cannot drift.
   */
  const runAction = useCallback(
    (action: 'conversation' | 'details' | 'copyReference', target: IdentityTarget | null) => {
      if (!target) {
        notify('Select a session first (↑↓ or hover)');
        return;
      }
      if (action === 'copyReference') {
        fetchLast('copy', target).then((identity) => {
          if (identity) copy('Reference', identity.reference);
        });
      } else if (action === 'details') {
        openOverlay(target); // HOST B
      } else {
        openConversation(target);
      }
    },
    [copy, fetchLast, notify, openConversation, openOverlay],
  );

  /** A menu, overlay or conversation is open (the palette's ⌘K stays out). */
  const hasOpenLayer = useCallback(
    () =>
      layerOpenRef.current.menu ||
      layerOpenRef.current.overlay ||
      layerOpenRef.current.conversation,
    [],
  );

  /**
   * Search-box `onKeyDown`, called before the box's own handling. Returns true
   * when the key was one of ours. `target` is the keyboard-selected row, or
   * null when no row is explicitly selected.
   *   ⌘⇧C  copy the reference (title + full id)
   *   ⌘I   details overlay (HOST B)
   *   ⌘O   the conversation, with a reply box (session-conversation-ui.tsx)
   *   ⌘→   details under the row (HOST C); ⌘← / Esc closes. ⌘↓ / ⌘↑ are
   *        the same keys under their first name (⌘↓ on the open row closes)
   */
  const handleKey = useCallback(
    (
      e: {
        key: string;
        metaKey: boolean;
        shiftKey: boolean;
        ctrlKey: boolean;
        altKey: boolean;
        preventDefault: () => void;
        /** The element the key went to — the search box, for ⌘→'s caret rule. */
        target?: unknown;
      },
      target: IdentityTarget | null,
    ): boolean => {
      // A menu or overlay that is open but no longer focused: Esc reaching
      // the search box closes it (topmost first) instead of falling through
      // to the app's own Esc, which would hide the window with the layer
      // still open behind it.
      if (e.key === 'Escape' && !e.metaKey) {
        if (layerOpenRef.current.menu) {
          e.preventDefault();
          closeMenu();
          return true;
        }
        if (layerOpenRef.current.overlay) { // HOST B
          e.preventDefault();
          closeOverlay();
          return true;
        }
        if (layerOpenRef.current.conversation) {
          e.preventDefault();
          closeConversation();
          return true;
        }
      }
      // Any other key while a layer is open belongs to the layer, not to the
      // list hidden under it: the window was shown again, or a click left
      // focus outside the layer, and the key landed in the search box. Not
      // ours — the host moves focus back into the layer (QA: ⌘O here opened
      // the hidden list's selected row, ⌘D in the host unpinned it).
      if (
        layerOpenRef.current.menu ||
        layerOpenRef.current.overlay ||
        layerOpenRef.current.conversation
      ) {
        return false;
      }
      // HOST C: an open inline panel takes Esc, ⌘← and ⌘↑ before anything else.
      if (inlineRef.current && inlineShownRef.current) {
        const plainCmd = e.metaKey && !e.shiftKey && !e.ctrlKey && !e.altKey;
        const closing =
          (e.key === 'Escape' && !e.metaKey) ||
          (plainCmd && (e.key === 'ArrowLeft' || e.key === 'ArrowUp'));
        if (closing) {
          e.preventDefault();
          setInline(null);
          return true;
        }
      }
      if (!e.metaKey || e.ctrlKey || e.altKey) return false;
      const key = e.key.toLowerCase();
      // ⌘→ is also "caret to the end" in the search box: while the caret is
      // not at the end yet (or text is selected), the box keeps the key — so
      // ⌘→ first finishes the caret move, then opens the panel.
      if (!e.shiftKey && e.key === 'ArrowRight') {
        const box = e.target as HTMLInputElement | null;
        if (
          box &&
          typeof box.value === 'string' &&
          typeof box.selectionStart === 'number' &&
          (box.selectionStart !== box.value.length ||
            box.selectionEnd !== box.value.length)
        ) {
          return false;
        }
        // No row to open: an ordinary caret key.
        if (!target) return false;
      }
      if (e.shiftKey && key === 'o' && onTerminalHere) {
        e.preventDefault();
        onTerminalHere();
        return true;
      }
      const ours =
        (e.shiftKey && key === 'c') ||
        (!e.shiftKey && key === 'i') ||
        (!e.shiftKey && key === 'o') ||
        (!e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowRight'));
      if (!ours) return false;
      e.preventDefault();
      if (!target) {
        notify('Select a session first (↑↓ or hover)');
        return true;
      }
      if (e.shiftKey && key === 'c') {
        runAction('copyReference', target);
      } else if (key === 'i') {
        runAction('details', target); // HOST B
      } else if (key === 'o') {
        runAction('conversation', target);
      } else if (inlineRef.current?.rowKey === target.rowKey) {
        // HOST C: ⌘↓ again on the open row closes it; ⌘→ on an open row
        // leaves it open, as → does on an expanded Finder folder.
        if (e.key === 'ArrowDown') setInline(null);
      } else {
        openInline(target); // HOST C
      }
      return true;
    },
    [closeConversation, closeMenu, closeOverlay, notify, onTerminalHere, openInline, runAction],
  );

  /** HOST C: place right after a row; renders only under the expanded one. */
  const inlineFor = (target: IdentityTarget | null): ReactNode => {
    if (!target || !inline || inline.rowKey !== target.rowKey) return null;
    inlineShownRef.current = true;
    return (
      <SessionDetailInline
        identity={inline.identity}
        onCopy={copy}
        onShowSession={showSession ? (id) => { showSession(id); } : undefined}
      />
    );
  };

  const menuItems = (): MenuItem[] => {
    if (!menu) return [];
    const { identity, target } = menu;
    const items: MenuItem[] = IDENTITY_FIELDS.map(({ key, label }) => {
      const value = identityFieldValue(identity, key);
      return {
        kind: 'action' as const,
        label: `Copy ${label.toLowerCase()}`,
        preview: value ? truncateMiddle(value, 42) : `(${EMPTY_NOTE[key] ?? 'none'})`,
        // Review P12: the one copy action with a key now shows it, after
        // the preview, like the actions below.
        ...(key === 'reference' ? { key: '⇧⌘C' } : {}),
        disabled: !value,
        run: () => {
          copy(
            label,
            value,
            key === 'resumeCommand' && identity.codexUnsure
              ? CODEX_UNSURE_NOTE
              : undefined,
          );
          closeMenu();
        },
      };
    });
    items.push(
      { kind: 'separator' },
      {
        kind: 'action',
        label: 'Show conversation',
        hint: '⌘O',
        run: () => openConversation(target),
      },
      {
        kind: 'action',
        label: 'Show details', // HOST B
        hint: '⌘I',
        run: () => {
          setMenu(null);
          setOverlay({ identity, target });
        },
      },
      {
        kind: 'action',
        label: 'Show details under the row', // HOST C
        hint: '⌘→',
        run: () => {
          closeMenu();
          showInline(target, identity);
        },
      },
      // ── Future session actions go below this line ──────────────────────
      // "Hide session" (docs/session-finding-plan.md §4.3) belongs here: add
      // a separator and an action item; the menu needs nothing else.
    );
    const extra = extraItems?.(target) ?? [];
    if (extra.length > 0) {
      items.push(
        { kind: 'separator' },
        ...extra.map((item) =>
          item.kind === 'action'
            ? { ...item, run: () => { setMenu(null); item.run(); } }
            : item,
        ),
      );
    }
    return items;
  };

  /** Render once, at the top level of the Sessions tab. */
  const layer: ReactNode = (
    <>
      {menu && (
        <SessionContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={closeMenu} />
      )}
      {overlay && ( // HOST B
        <SessionDetailOverlay
          identity={overlay.identity}
          onCopy={copy}
          onClose={closeOverlay}
          onOpenConversation={() => openConversation(overlay.target)}
          onShowSession={
            showSession
              ? (id) => {
                  // The overlay covers the list: close it first, so the
                  // selected parent is what the user sees.
                  setOverlay(null);
                  showSession(id);
                  restoreFocus();
                }
              : undefined
          }
        />
      )}
      {conversation && (
        <SessionConversation
          // A new session is a new view: no state carries over.
          key={conversation.sessionId}
          target={conversation}
          onClose={closeConversation}
          handleRef={conversationRef}
          onToPanel={onToPanel}
          onSendTo={onSendTo}
          notify={notify}
        />
      )}
    </>
  );

  return { openMenu, handleKey, inlineFor, layer, runAction, hasOpenLayer, conversationOpen: !!conversation, conversationRef };
};
