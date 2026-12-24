/**
 * What a Sessions row does: opening it (↩, ⌘↩, a click, a ⌘-click), and the
 * items the list adds to its right-click menu.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5d). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { CodexRowData } from '../codex-rows';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { modifiedOpenFor } from '../desktop-terminal-resume';
import { groupKeyOf } from '../pin-groups';
import { EXPIRED_HINT, isExpiredRow } from '../session-expired';
import { IdentityTarget, MenuItem } from '../session-identity-ui';
import type { ListViewSession } from '../session-list-view';
import { truncateMiddle } from '../session-search';
import { switchStamp } from './format';
import type { LiveReport, MarksState } from './types';

/** What createRowActions reads from one render of SwitcherApp. */
export interface CreateRowActionsContext {
  terminalGoneMenuItemsRef: MutableRefObject<
    (target: IdentityTarget) => MenuItem[]
  >;
  liveReport: LiveReport | null;
  customTitles: Record<string, string>;
  flashBanner: (msg: string) => void;
  refreshLiveReport: () => Promise<void>;
  fetchClaudeSessions: () => Promise<void>;
  quickReplyMenuItemsRef: MutableRefObject<
    (target: IdentityTarget) => MenuItem[]
  >;
  /** Opens a reply box for the row: under it, or the side panel's. */
  replyHere: (target: IdentityTarget) => void;
  /** Begins "Reply to several" with this session, or adds it. */
  replyToSeveral: (target: IdentityTarget) => void;
  backgroundMenuItemsRef: MutableRefObject<
    (target: IdentityTarget) => MenuItem[]
  >;
  showSessionRef: MutableRefObject<(sessionId: string) => boolean>;
  displayedSessions: ListViewSession[];
  setSelectedSessionIndex: Dispatch<SetStateAction<number>>;
  pinGroupMenuItemsRef: MutableRefObject<
    (target: IdentityTarget) => MenuItem[]
  >;
  sessionMarks: MarksState;
  openGroupPicker: (session: {
    sessionId: string;
    project?: string;
    accountLabel?: string;
    __liveOrphan?: boolean;
    __listMember?: { accountLabel?: string };
  }) => void;
  pinGroupNames: string[];
  movePinToGroup: (sessionId: string, group: string | null) => Promise<void>;
  expiredSessions: Record<string, true>;
  clearSessionSearchOnShowRef: MutableRefObject<boolean>;
  backgroundPidOf: (s: any) => number | undefined;
  /** With the side panel: selects a row as the person's choice, so the panel stays on it. */
  selectRowForPanel?: (index: number) => void;
}

/** Called in each render: it hands the menu items to the refs the menu reads, and returns the openers. */
export const createRowActions = (ctx: CreateRowActionsContext) => {
  const {
    terminalGoneMenuItemsRef,
    liveReport,
    customTitles,
    flashBanner,
    refreshLiveReport,
    fetchClaudeSessions,
    quickReplyMenuItemsRef,
    replyHere,
    replyToSeveral,
    backgroundMenuItemsRef,
    showSessionRef,
    displayedSessions,
    setSelectedSessionIndex,
    pinGroupMenuItemsRef,
    sessionMarks,
    openGroupPicker,
    pinGroupNames,
    movePinToGroup,
    expiredSessions,
    clearSessionSearchOnShowRef,
    backgroundPidOf,
    selectRowForPanel,
  } = ctx;

  // A session whose terminal is gone (#94): one item per such process of
  // the row's session. The main process asks for confirmation and checks a
  // fresh report before and after; nothing here stops anything by itself.
  terminalGoneMenuItemsRef.current = (target: IdentityTarget): MenuItem[] => {
    const gone = (liveReport?.live ?? []).filter(
      (p) => p.terminalGone && p.sessionId === target.sessionId,
    );
    if (gone.length === 0) return [];
    return [
      { kind: 'separator' },
      ...gone.map(
        (p): MenuItem => ({
          kind: 'action',
          label: 'Stop process (terminal closed)…',
          preview: `pid ${p.pid}`,
          run: async () => {
            try {
              const r = await window.electronAPI.stopTerminalGoneSession(
                p.pid,
                target.sessionId,
                customTitles[target.sessionId] || target.fallbackTitle,
              );
              if (!('reason' in r)) {
                flashBanner(`Stopped pid ${p.pid}; the session can be resumed`);
              } else if (r.reason === 'changed' || r.reason === 'not-terminal-gone') {
                flashBanner('Not stopped: that process is no longer a session without a terminal');
              } else if (r.reason === 'failed') {
                flashBanner(`Not stopped: ${r.error || 'unknown error'}`);
              }
            } catch {
              flashBanner('Not stopped: the request failed');
            }
            refreshLiveReport();
            fetchClaudeSessions();
          },
        }),
      ),
    ];
  };
  // A background session (`claude --bg`) has no tab to switch to: its row
  // attaches it in a new tab instead (main re-checks the registration).
  const attachBackground = (sessionId: string, pid: number) => {
    window.electronAPI
      .attachBackgroundSession(sessionId, pid)
      .then((r) =>
        flashBanner(r.ok === true ? 'Attaching the background session in a new tab' : r.message),
      )
      .catch(() => flashBanner('Not attached: the request failed'));
  };
  // No reply box for an expired session (its transcript is gone), as in ⌘O.
  quickReplyMenuItemsRef.current = (target: IdentityTarget): MenuItem[] =>
    target.expired
      ? []
      : [
          { kind: 'action', label: 'Reply here', hint: 'r / ⌥R', run: () => replyHere(target) },
          { kind: 'action', label: 'Reply to several…', hint: '⌥X', run: () => replyToSeveral(target) },
        ];
  backgroundMenuItemsRef.current = (target: IdentityTarget): MenuItem[] => {
    const bg = (liveReport?.live ?? []).find(
      (p) => p.background && p.sessionId === target.sessionId,
    );
    if (!bg) return [];
    return [
      { kind: 'separator' },
      {
        kind: 'action',
        label: 'Attach in a new tab',
        preview: bg.attachId ? `claude attach ${bg.attachId}` : `pid ${bg.pid}`,
        run: () => attachBackground(target.sessionId, bg.pid),
      },
    ];
  };
  showSessionRef.current = (sessionId: string): boolean => {
    const index = displayedSessions.findIndex(
      (s: any) => s.sessionId === sessionId && !s.__liveOrphan,
    );
    if (index < 0) {
      flashBanner(
        `The session it was branched from (${sessionId.slice(0, 8)}) is not in the list now — clear the search or the scope to see it`,
      );
      return false;
    }
    (selectRowForPanel ?? setSelectedSessionIndex)(index);
    setTimeout(
      () => document.querySelector(`[data-session-index="${index}"]`)?.scrollIntoView({ block: 'nearest' }),
      0,
    );
    return true;
  };
  pinGroupMenuItemsRef.current = (target: IdentityTarget): MenuItem[] => {
    const pin = sessionMarks.pins[target.sessionId];
    const items: MenuItem[] = [
      {
        kind: 'action',
        label: pin ? 'Move to group…' : 'Pin to group…',
        hint: '⌘G',
        run: () => openGroupPicker(target),
      },
    ];
    if (!pin) return items;
    const current = groupKeyOf(pin.group);
    // A few one-click moves; the picker above has every group.
    for (const g of pinGroupNames.filter((name) => name !== current).slice(0, 5)) {
      items.push({
        kind: 'action',
        label: `Move to ${truncateMiddle(g, 36)}`,
        run: () => movePinToGroup(target.sessionId, g),
      });
    }
    if (current) {
      items.push({
        kind: 'action',
        label: 'Remove from group',
        preview: truncateMiddle(current, 30),
        run: () => movePinToGroup(target.sessionId, null),
      });
    }
    return items;
  };

  // Open a row: switch to its terminal, or resume it. Enter in the search
  // box and the palette's "Open the selected session" both come here.
  const openCodexRow = (s: any) => {
    clearSessionSearchOnShowRef.current = true;
    window.electronAPI.openCodexSession(s.sessionId, (s.__codex as CodexRowData).home);
  };
  const openSessionRow = (s: any) => {
    if (s?.__codex) return openCodexRow(s);
    if (s && !s.__liveOrphan && isExpiredRow(s, expiredSessions)) {
      flashBanner(EXPIRED_HINT);
    } else if (s && !s.__liveOrphan) {
      // Arm before opening, in case the bridge triggers the focus cycle synchronously.
      clearSessionSearchOnShowRef.current = true;
      window.electronAPI.openClaudeSession(
        s.sessionId,
        s.project,
        s.isActive,
        s.activePid,
        customTitles[s.sessionId],
        // A list member's captured account, when the row itself has none.
        s.accountLabel ?? s.__listMember?.accountLabel,
        switchStamp('enter', displayedSessions.length),
      );
    }
  };
  // ⌘↩ / ⌘-click (issue #167): a Claude Desktop row resumes in the
  // terminal instead of opening in Desktop — unless Desktop is running it;
  // any other row opens as ↩ / a click would (desktop-terminal-resume.ts).
  const openSessionRowModified = (s: any, via: 'enter' | 'click') => {
    if (s?.__codex) return openCodexRow(s);
    if (!s || s.__liveOrphan) return;
    // A background session: ⌘↩ always attaches it in a new tab (↩ goes to
    // an open viewer first).
    const bgPid = backgroundPidOf(s);
    if (bgPid) {
      clearSessionSearchOnShowRef.current = true;
      attachBackground(s.sessionId, bgPid);
      return;
    }
    const expired = isExpiredRow(s, expiredSessions);
    const action = modifiedOpenFor({ entrypoint: s.entrypoint, isActive: s.isActive, expired });
    if (action.kind === 'open') {
      if (via === 'enter') openSessionRow(s);
      else openSessionRowByClick(s);
      return;
    }
    if (action.kind === 'refuse') {
      flashBanner(action.reason);
      return;
    }
    clearSessionSearchOnShowRef.current = true;
    window.electronAPI.resumeSessionInTerminal(
      s.sessionId,
      s.project,
      !!s.isActive,
      customTitles[s.sessionId],
      s.accountLabel ?? s.__listMember?.accountLabel,
      switchStamp(via, displayedSessions.length),
    );
  };
  // A row's click (the same as ↩, timed as a click).
  const openSessionRowByClick = (session: any) => {
    if (session.__codex) return openCodexRow(session);
    // A running process with no session id has nothing to resume.
    if (session.__liveOrphan) return;
    if (isExpiredRow(session, expiredSessions)) {
      flashBanner(EXPIRED_HINT);
      return;
    }
    clearSessionSearchOnShowRef.current = true;
    window.electronAPI.openClaudeSession(
      session.sessionId,
      session.project,
      session.isActive,
      session.activePid,
      customTitles[session.sessionId],
      session.accountLabel ?? session.__listMember?.accountLabel,
      switchStamp('click', displayedSessions.length),
    );
  };
  return { openSessionRow, openSessionRowModified, openSessionRowByClick };
};
