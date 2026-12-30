/**
 * The Sessions search box: typing, every key of the list, and the two chips
 * inside its right end.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type {
  Dispatch,
  MutableRefObject,
  RefObject,
  SetStateAction,
} from 'react';
import { interpretSearchBox } from '../commands';
import { isTickKey } from '../list-checklist';
import type { Checklist } from '../list-checklist';
import { tickAction } from '../multi-reply/multi-reply';
import { isImeKey, quickReplyKeyOpens, rowKeyActs, selectionAfterReset } from '../reply-sender';
import { collapsedGroupAbove, groupAtRow } from '../row-groups';
import type { RowGroup } from '../row-groups';
import { isExpiredRow } from '../session-expired';
import { identityTargetOf } from '../session-identity-ui';
import type {
  IdentityTarget,
  useSessionIdentityUi,
} from '../session-identity-ui';
import { isClaudeRow } from '../session-list-view';
import type { ListViewSession, LiveRowInfo } from '../session-list-view';
import type { SessionListMember } from '../session-lists';
import type { SessionPanelState } from '../session-panel/use-session-panel';
import { FONT, LINE, RADIUS, SURFACE } from '../ui-tokens';
import type { WaitingItem } from '../waiting-view/waiting-view';
import { hideApp } from './electron-actions';
import {
  LISTS_CHIP_STYLE,
  RESERVED_CHIP_HIDDEN,
  SCOPE_CHIP_ACTIVE_STYLE,
  SCOPE_CHIP_STYLE,
  THEME,
} from './styles';

/** Built once per render of SwitcherApp. */
export interface SearchBoxContext {
  sessionSearchRef: RefObject<HTMLInputElement>;
  sessionSearchValue: string;
  openPalette: (query: string) => void;
  setSessionSearchText: (val: string) => void;
  identityUi: ReturnType<typeof useSessionIdentityUi>;
  withSearchJump: <T extends { sessionId: string }>(t: T | null) => T | null;
  displayedSessions: ListViewSession[];
  selectedSessionIndex: number;
  customTitles: Record<string, string>;
  expiredSessions: Record<string, true>;
  liveBySession: Record<string, LiveRowInfo>;
  layerOwnsKeyboard: () => boolean;
  focusOpenLayer: () => void;
  keyboardIndexRef: MutableRefObject<number>;
  setQuickReply: Dispatch<SetStateAction<IdentityTarget | null>>;
  /** Opens a reply box for the row: under it, or the side panel's. */
  replyHere: (target: IdentityTarget) => void;
  /** The side panel's row, which may have left the list (`held`), and where ↑ ↓ go. */
  sessionPanel: Pick<SessionPanelState<ListViewSession>, 'row' | 'held' | 'step'>;
  checklist: Checklist<SessionListMember> | null;
  toggleMemberTick: (id: string) => void;
  /** Set while "Reply to several" is on (src/multi-reply). */
  multiReply?: { toggle: (session: ListViewSession) => void; /** Absent while texts go out: Esc then hides the window as usual. */ leave?: () => void };
  /** ⌥X outside a saved list: begin "Reply to several" with this row. */
  startMultiReply: (session: ListViewSession) => void;
  quickReply: IdentityTarget | null;
  setSessionSearchValue: Dispatch<SetStateAction<string>>;
  sessionSearchRef2: MutableRefObject<string>;
  setSelectedSessionIndex: Dispatch<SetStateAction<number>>;
  scheduleDeepSearch: (query: string) => void;
  setSessions: Dispatch<SetStateAction<ListViewSession[]>>;
  allSessions: ListViewSession[];
  projectGroups: RowGroup[];
  setProjectCollapsed: (key: string, collapsed: boolean) => void;
  openSessionRowModified: (s: any, via: 'enter' | 'click') => void;
  openSessionRow: (s: any) => void;
  openGroupPicker: (session: {
    sessionId: string;
    project?: string;
    accountLabel?: string;
    __liveOrphan?: boolean;
    __listMember?: { accountLabel?: string } | undefined;
  }) => void;
  toggleHide: (session: any) => void;
  togglePin: (session: any) => void;
  searchBoxPadRight: number;
  sortByMatch: boolean;
  sortByMatchRef: MutableRefObject<boolean>;
  setSortByMatch: Dispatch<SetStateAction<boolean>>;
  isSearchingSessions: boolean;
  openSaveListPrompt: () => void;
  liveOnlyActive: boolean;
  pinnedOnlyActive: boolean;
  listViewActive: boolean;
  /** "Waiting for you" is open (src/waiting-view). */
  waiting?: { setAway: (item: WaitingItem, on: boolean) => void; decide: (from: WaitingItem) => void; leave: () => void };
  /** Set while the room is open (src/session-room). */
  leaveRoom?: () => void;
}

/** Everything SessionSearchBox reads, in one object. */
export interface SessionSearchBoxProps {
  searchBoxContext: SearchBoxContext;
}

/** The input keeps the focus while the Sessions tab is on screen. */
export const SessionSearchBox = (props: SessionSearchBoxProps) => {
  const { searchBoxContext } = props;
  const {
    sessionSearchRef,
    sessionSearchValue,
    openPalette,
    setSessionSearchText,
    identityUi,
    withSearchJump,
    displayedSessions,
    selectedSessionIndex,
    customTitles,
    expiredSessions,
    liveBySession,
    layerOwnsKeyboard,
    focusOpenLayer,
    keyboardIndexRef,
    setQuickReply,
    replyHere,
    sessionPanel,
    checklist,
    toggleMemberTick,
    multiReply,
    startMultiReply,
    quickReply,
    setSessionSearchValue,
    sessionSearchRef2,
    setSelectedSessionIndex,
    scheduleDeepSearch,
    setSessions,
    allSessions,
    projectGroups,
    setProjectCollapsed,
    openSessionRowModified,
    openSessionRow,
    openGroupPicker,
    toggleHide,
    togglePin,
    searchBoxPadRight,
    sortByMatch,
    sortByMatchRef,
    setSortByMatch,
    isSearchingSessions,
    openSaveListPrompt,
    liveOnlyActive,
    pinnedOnlyActive,
    listViewActive,
    waiting,
    leaveRoom,
  } = searchBoxContext;

  return (
    // Takes what the chips leave; under 140px they go on a second line instead.
    <div style={{ position: 'relative', flex: '1 1 140px', minWidth: 0, display: 'flex' }}>
      <input
        ref={sessionSearchRef}
        value={sessionSearchValue}
      onChange={(e) => {
        // `>` first = command mode; `\>` = a literal `>` (commands.ts).
        const change = interpretSearchBox(sessionSearchValue, e.target.value);
        if (change.kind === 'command' && !(e.nativeEvent as InputEvent).isComposing) {
          openPalette(change.query);
          return;
        }
        setSessionSearchText(change.kind === 'search' ? change.value : e.target.value);
      }}
      onKeyDown={(e) => {
        if (
          identityUi.handleKey(
            e,
            withSearchJump(
              identityTargetOf(displayedSessions[selectedSessionIndex] ?? sessionPanel.row, customTitles, expiredSessions, liveBySession),
            ),
          )
        ) {
          return;
        }
        // A layer is open but the key landed here: it is the layer's.
        // Nothing below may act on the list hidden under it.
        if (layerOwnsKeyboard()) {
          e.preventDefault();
          focusOpenLayer();
          return;
        }
        // `r`: reply to the selected row without opening it — only
        // when the key cannot be typing (reply-sender.ts). A session the
        // side panel holds has no row, and is replied to like one.
        const held = sessionPanel.held ? sessionPanel.row : null;
        const replyRow = held ?? displayedSessions[selectedSessionIndex];
        const keyLike = {
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          isComposing: (e.nativeEvent as KeyboardEvent).isComposing,
          keyCode: e.keyCode,
          code: e.code,
        };
        if (
          quickReplyKeyOpens({
            e: keyLike,
            searchText: sessionSearchValue,
            selectedIndex: held ? 0 : selectedSessionIndex,
            pickedByKeyboard: !!held || keyboardIndexRef.current === selectedSessionIndex,
            replyable: (() => {
              const s = replyRow;
              return isClaudeRow(s) && !!s.sessionId && !isExpiredRow(s, expiredSessions);
            })(),
          })
        ) {
          e.preventDefault();
          const t = identityTargetOf(replyRow, customTitles, expiredSessions, liveBySession);
          if (t) replyHere(t);
          return;
        }
        // ⌥X ticks the highlighted row: for "Reply to several" while that is
        // on, else a member of a saved list for `▶ open N`, else it begins
        // "Reply to several" with this row.
        if (isTickKey({
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          isComposing: (e.nativeEvent as KeyboardEvent).isComposing,
          keyCode: e.keyCode,
          code: e.code,
        })) {
          e.preventDefault();
          const s = displayedSessions[selectedSessionIndex];
          // Holding the key acts once.
          if (!s || e.repeat) return;
          const act = tickAction({ multiReply: !!multiReply, checklist: !!checklist });
          if (act === 'receiver') multiReply.toggle(s);
          else if (act === 'member') toggleMemberTick(s.sessionId);
          else startMultiReply(s);
          return;
        }
        // "Reply to several" is on: Tab goes to its text (else it would switch the tab).
        if (multiReply && e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          document.querySelector<HTMLTextAreaElement>('[data-multi-reply] textarea')?.focus();
          return;
        }
        // The quick reply lost focus (the window was hidden, a click):
        // Esc here closes it before it clears the search or hides.
        if (e.key === 'Escape' && quickReply) {
          e.preventDefault();
          setQuickReply(null);
          return;
        }
        // With an empty box, Esc leaves "Reply to several" before it hides the window.
        if (e.key === 'Escape' && multiReply?.leave && !sessionSearchValue) {
          e.preventDefault();
          multiReply.leave();
          return;
        }
        // `d`, by the rule of plain `r`: put the highlighted question away, or
        // take it back. No ⌥D: it is another app's global shortcut (Bob's
        // "translate selection"), and such a key never gets here.
        const waitingItem = held ? undefined : (displayedSessions[selectedSessionIndex]?.__waiting as WaitingItem | undefined);
        const waitingKey = (letter: 'd' | 'a') =>
          !!waiting &&
          rowKeyActs(letter, {
            e: keyLike,
            searchText: sessionSearchValue,
            selectedIndex: selectedSessionIndex,
            pickedByKeyboard: keyboardIndexRef.current === selectedSessionIndex,
            actsOn: !!waitingItem,
          });
        if (waitingKey('d')) {
          e.preventDefault();
          if (!e.repeat) waiting.setAway(waitingItem, !waitingItem.putAway);
          return;
        }
        // `a`, by the same rule: one card at a time (src/decide), from this row on.
        if (waitingKey('a')) {
          e.preventDefault();
          if (!e.repeat) waiting.decide(waitingItem);
          return;
        }
        if (e.key === 'Escape' && (waiting || leaveRoom) && !sessionSearchValue) {
          e.preventDefault();
          if (waiting) waiting.leave();
          else leaveRoom();
          return;
        }
        if (e.key === 'Escape') {
          if (sessionSearchValue) {
            setSessionSearchValue('');
            sessionSearchRef2.current = '';
            // A different list is underneath: the row at the old
            // index is another session (reply-sender.ts).
            setSelectedSessionIndex(selectionAfterReset(''));
            scheduleDeepSearch('');
            setSessions(allSessions);
          } else {
            hideApp();
          }
        } else if (
          // #153: ← folds the selected row's project, → unfolds the
          // folded project right above it. Only with an empty box —
          // with text, the arrows move the caret.
          (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
          !e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey &&
          !sessionSearchValue &&
          projectGroups.length > 0
        ) {
          const g =
            e.key === 'ArrowLeft'
              ? groupAtRow(projectGroups, selectedSessionIndex)
              : collapsedGroupAbove(projectGroups, selectedSessionIndex, displayedSessions.length);
          if (g) {
            e.preventDefault();
            setProjectCollapsed(g.key, e.key === 'ArrowLeft');
            if (e.key === 'ArrowLeft') {
              setSelectedSessionIndex(
                Math.max(0, Math.min(g.headerIndex, displayedSessions.length - g.count - 1)),
              );
            }
          }
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedSessionIndex((i) => {
            const next = sessionPanel.step(i, 1);
            keyboardIndexRef.current = next;
            setTimeout(() => document.querySelector(`[data-session-index="${next}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
            return next;
          });
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedSessionIndex((i) => {
            const next = sessionPanel.step(i, -1);
            keyboardIndexRef.current = next;
            if (next >= 0) {
              setTimeout(() => document.querySelector(`[data-session-index="${next}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
            }
            return next;
          });
        } else if (e.key === 'PageDown') {
          e.preventDefault();
          setSelectedSessionIndex((i) => {
            const next = Math.min(i + 5, displayedSessions.length - 1);
            keyboardIndexRef.current = next;
            setTimeout(() => document.querySelector(`[data-session-index="${next}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
            return next;
          });
        } else if (e.key === 'PageUp') {
          e.preventDefault();
          setSelectedSessionIndex((i) => {
            const next = Math.max(i - 5, 0);
            keyboardIndexRef.current = next;
            setTimeout(() => document.querySelector(`[data-session-index="${next}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
            return next;
          });
        } else if (e.key === 'Enter') {
          const idx = selectedSessionIndex >= 0 ? selectedSessionIndex : 0;
          const row = sessionPanel.held ? sessionPanel.row : displayedSessions[idx];
          // ⌘↩: a Claude Desktop row resumes in the terminal (#167).
          if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey) {
            e.preventDefault();
            openSessionRowModified(row, 'enter');
          } else if (multiReply) {
            // It chooses who gets a message: only a row that is highlighted,
            // and never the Enter that ends an input method's composition.
            const composing = isImeKey({ ...e, isComposing: (e.nativeEvent as KeyboardEvent).isComposing });
            if (selectedSessionIndex >= 0 && row && !e.repeat && !composing) multiReply.toggle(row);
          } else {
            openSessionRow(row);
          }
        } else if (
          (e.metaKey || e.ctrlKey) &&
          !e.shiftKey &&
          !e.altKey &&
          (e.key === 'g' || e.key === 'G')
        ) {
          // ⌘G: move the selected pin to a group — or pin an unpinned
          // row straight into one. Same explicit-selection rule as ⌘D.
          e.preventDefault();
          if (selectedSessionIndex < 0) return;
          const s = displayedSessions[selectedSessionIndex];
          if (isClaudeRow(s)) openGroupPicker(s);
        } else if ((e.metaKey || e.ctrlKey) && (e.key === 'd' || e.key === 'D')) {
          // ⌘D toggles pin, ⇧⌘D toggles hide on the selected row.
          // Requires an EXPLICIT selection (hover or arrow keys):
          // defaulting to row 0 — unlike Enter, which opens the top
          // result — made a bare ⌘D after a tab switch silently toggle
          // the first pinned-zone row (user-reported footgun).
          e.preventDefault();
          if (selectedSessionIndex < 0) return;
          const s = displayedSessions[selectedSessionIndex];
          // A process with no session id has nothing to pin or hide.
          if (isClaudeRow(s)) {
            // ⇧⌘D on a zone row = unpin + fold (pin/hide are exclusive)
            if (e.shiftKey) {
              toggleHide(s);
            } else {
              togglePin(s);
            }
          }
        }
      }}
        // The two prefixes nothing else on screen mentions (review P9).
        // Fits the box at 800px wide with every chip in the row.
        placeholder="Search · text: full text · > commands"
        autoFocus
        style={{
          backgroundColor: SURFACE.field,
          border: `1px solid ${LINE.default}`,
          borderRadius: RADIUS.control,
          // Room on the right for the chips that sit inside the box
          // while searching; the text stays left-aligned, so the
          // caret never moves when they appear.
          padding: `10px ${searchBoxPadRight}px 10px 12px`,
          width: '100%',
          boxSizing: 'border-box',
          color: THEME.text.primary,
          fontSize: FONT.lg,
          outline: 'none',
        }}
      />
      <span
        style={{
          position: 'absolute',
          right: '8px',
          top: '50%',
          transform: 'translateY(-50%)',
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
        }}
      >
        {/* Issue #146: order a search by when the match happened. Only
            while searching — it has no meaning for the timeline.
            It and `save list…` sit inside the box's right end, which
            reserves room for the ones shown (searchBoxPadRight), so
            the box keeps its width and the caret does not move
            (docs/ui-ux-review-2026-12.md, P6). */}
        <span
          role="button"
          tabIndex={0}
          aria-pressed={sortByMatch}
          data-tip={
            sortByMatch
              ? 'Ordered by when the match happened; click for last activity'
              : 'Order by when the match happened instead of the session’s last activity'
          }
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            sortByMatchRef.current = !sortByMatch;
            setSortByMatch(!sortByMatch);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              sortByMatchRef.current = !sortByMatch;
              setSortByMatch(!sortByMatch);
            }
          }}
          style={{
            ...(sortByMatch ? SCOPE_CHIP_ACTIVE_STYLE : SCOPE_CHIP_STYLE),
            ...(isSearchingSessions ? null : RESERVED_CHIP_HIDDEN),
          }}
        >
          by match
        </span>
        <span
          role="button"
          tabIndex={0}
          data-tip="Save the sessions shown as a named list"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            // The document-level click handler refocuses the search box
            // (forceFocusOnInput); let the dialog's input keep focus.
            e.stopPropagation();
            openSaveListPrompt();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openSaveListPrompt();
            }
          }}
          style={{
            ...LISTS_CHIP_STYLE,
            ...((liveOnlyActive || pinnedOnlyActive || isSearchingSessions) && !listViewActive
              ? null
              : RESERVED_CHIP_HIDDEN),
          }}
        >
          save list…
        </span>
      </span>
    </div>
  );
};
