/**
 * What the command palette knows about the window, and what its commands do.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5d). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { isClaudeRow } from '../session-list-view';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { CommandActions, CommandState } from '../commands';
import type { SettingsSection } from '../commands';
import { isDesktopSession } from '../desktop-terminal-resume';
import type { ProjectOption } from '../project-rows';
import { isExpiredRow } from '../session-expired';
import { identityTargetOf } from '../session-identity-ui';
import type { useSessionIdentityUi } from '../session-identity-ui';
import type { ListViewSession, LiveRowInfo } from '../session-list-view';
import type { MarksState, SwitcherMode } from './types';

/** What buildCommandState reads from one render of SwitcherApp. */
export interface BuildCommandStateContext {
  mode: SwitcherMode;
  selectedSessionIndex: number;
  displayedSessions: ListViewSession[];
  customTitles: Record<string, string>;
  sessionMarks: MarksState;
  expiredSessions: Record<string, true>;
  backgroundPidOf: (s: any) => number | undefined;
  liveOnlyActive: boolean;
  /** The room is open: the live scope, but not as a list the live command could turn off. */
  roomActive: boolean;
  pinnedOnlyActive: boolean;
  isSearchingSessions: boolean;
  listViewActive: boolean;
  pinnedOnly: boolean;
  /** The setting of src/rex-live, and why the selected session cannot be shown there. */
  rexLive: boolean;
  whyNotLive: string | null;
  paletteInfo: {
    remoteAccess: 'on' | 'off' | 'unknown';
    archive: 'running' | 'on' | 'off' | 'unknown';
    defaultTerminal: string;
    ide: string;
  };
  pathArray: ProjectOption[];
}

/** What createCommandActions reads from one render of SwitcherApp. */
export interface CreateCommandActionsContext {
  modeRef: MutableRefObject<SwitcherMode>;
  setMode: Dispatch<SetStateAction<SwitcherMode>>;
  fetchClaudeSessions: () => Promise<void>;
  paletteSession: ListViewSession | null;
  customTitles: Record<string, string>;
  expiredSessions: Record<string, true>;
  liveBySession: Record<string, LiveRowInfo>;
  setSettingsOpenToTab: Dispatch<SetStateAction<SettingsSection | null>>;
  identityUi: ReturnType<typeof useSessionIdentityUi>;
  openSessionRow: (s: any) => void;
  openSessionRowModified: (s: any, via: 'enter' | 'click') => void;
  togglePin: (session: any) => void;
  openGroupPicker: (session: {
    sessionId: string;
    project?: string;
    accountLabel?: string;
    __liveOrphan?: boolean;
    __listMember?: { accountLabel?: string };
  }) => void;
  unpinAll: () => Promise<void>;
  openSaveListPrompt: () => void;
  toggleLiveOnly: () => void;
  togglePinnedOnly: () => void;
  sessionSearchRef2: MutableRefObject<string>;
  setSessionSearchText: (val: string) => void;
  flashBanner: (msg: string) => void;
  setSearchHelpOpen: Dispatch<SetStateAction<boolean>>;
  /** The side panel (src/session-panel): on and shown, or hidden. */
  toggleSidePanel: () => void;
  /** The selected session's Rex pane, live in the Term tab (src/rex-live). */
  showTerminalHere: () => void;
  /** The Term tab goes back to CodeV's own shell. */
  showShell: () => void;
  /** "Reply to several" (src/multi-reply), with the selected row when there is one. */
  replyToSeveral: () => void;
  /** Opens "Waiting for you" (src/waiting-view). */
  showWaiting: () => void;
  /** Opens "Since you were away" (src/away-view). */
  showAway: () => void;
  /** Opens the room (src/session-room). */
  showRoom: () => void;
  /** The same list, one card at a time (src/decide). */
  decide: () => void;
}

/** What decides which commands show, and their labels. */
export const buildCommandState = (ctx: BuildCommandStateContext) => {
  const {
    mode,
    selectedSessionIndex,
    displayedSessions,
    customTitles,
    sessionMarks,
    expiredSessions,
    backgroundPidOf,
    liveOnlyActive,
    roomActive,
    pinnedOnlyActive,
    isSearchingSessions,
    listViewActive,
    pinnedOnly,
    rexLive,
    whyNotLive,
    paletteInfo,
    pathArray,
  } = ctx;

  const paletteRow =
    mode === 'sessions' && selectedSessionIndex >= 0 ? displayedSessions[selectedSessionIndex] : undefined;
  const paletteSession = isClaudeRow(paletteRow) ? paletteRow : null;
  const commandState: CommandState = {
    tab: mode === 'projects' ? 'projects' : 'sessions',
    selected: paletteSession
      ? {
          title:
            customTitles[paletteSession.sessionId] ||
            paletteSession.__listMember?.title ||
            paletteSession.firstUserMessage ||
            paletteSession.projectName ||
            paletteSession.sessionId,
          pinned: paletteSession.sessionId in sessionMarks.pins,
          expired: isExpiredRow(paletteSession, expiredSessions),
          desktop: isDesktopSession(paletteSession),
          running: !!paletteSession.isActive,
          background: !!backgroundPidOf(paletteSession),
          whyNotLive,
        }
      : null,
    pinCount: Object.keys(sessionMarks.pins).length,
    canSaveList: (liveOnlyActive || pinnedOnlyActive || isSearchingSessions) && !listViewActive,
    liveOnly: liveOnlyActive && !roomActive,
    pinnedOnly,
    rexLive,
    remoteAccess: paletteInfo.remoteAccess,
    archive: paletteInfo.archive,
    projects: pathArray.map((o) => ({
      path: o.value,
      name: (o.value.split('/').filter(Boolean).pop() || o.value).replace(/\.code-workspace$/, ' (Workspace)'),
    })),
    defaultTerminal: paletteInfo.defaultTerminal,
    ide: paletteInfo.ide,
  };
  return { paletteSession, commandState };
};

/** One function per command (src/commands.ts names them). */
export const createCommandActions = (ctx: CreateCommandActionsContext) => {
  const {
    modeRef,
    setMode,
    fetchClaudeSessions,
    paletteSession,
    customTitles,
    expiredSessions,
    liveBySession,
    setSettingsOpenToTab,
    identityUi,
    openSessionRow,
    openSessionRowModified,
    togglePin,
    openGroupPicker,
    unpinAll,
    openSaveListPrompt,
    toggleLiveOnly,
    togglePinnedOnly,
    sessionSearchRef2,
    setSessionSearchText,
    flashBanner,
    setSearchHelpOpen,
    toggleSidePanel,
    replyToSeveral,
    showWaiting,
    showAway,
    showRoom,
    decide,
    showTerminalHere,
    showShell,
  } = ctx;

  const switchTab = (tab: SwitcherMode) => {
    if (modeRef.current === tab) return;
    modeRef.current = tab;
    setMode(tab);
    if (tab === 'sessions') fetchClaudeSessions();
  };
  const paletteTarget = () => identityTargetOf(paletteSession, customTitles, expiredSessions, liveBySession);
  const commandActions: CommandActions = {
    switchTab,
    openSettings: (section) => setSettingsOpenToTab(section),
    openConversation: () => identityUi.runAction('conversation', paletteTarget()),
    openDetails: () => identityUi.runAction('details', paletteTarget()),
    copyReference: () => identityUi.runAction('copyReference', paletteTarget()),
    resumeSelected: () => openSessionRow(paletteSession),
    resumeSelectedInTerminal: () => openSessionRowModified(paletteSession, 'enter'),
    attachSelected: () => openSessionRowModified(paletteSession, 'enter'),
    newSession: (path, terminal) => {
      if (terminal === 'codev') window.electronAPI.launchNewClaudeSessionInCodev(path);
      else window.electronAPI.launchNewClaudeSession(path, undefined, terminal);
    },
    togglePin: () => paletteSession && togglePin(paletteSession),
    moveToGroup: () => paletteSession && openGroupPicker(paletteSession),
    unpinAll,
    saveList: openSaveListPrompt,
    toggleLiveOnly: () => {
      switchTab('sessions');
      toggleLiveOnly();
    },
    togglePinnedOnly: () => {
      switchTab('sessions');
      togglePinnedOnly();
    },
    fullTextSearch: () => {
      switchTab('sessions');
      const current = sessionSearchRef2.current.trim();
      // Added, not replacing: the other terms keep filtering (see ?).
      if (!/(^|\s)text:/.test(current)) setSessionSearchText(current ? `${current} text:` : 'text:');
    },
    setRemoteAccess: (on) => {
      flashBanner(on ? 'Turning remote access on…' : 'Turning remote access off…');
      (on ? window.electronAPI.enableRemoteAccess({}) : window.electronAPI.disableRemoteAccess())
        .then((st) => flashBanner(st?.error ? `Remote access: ${st.error}` : `Remote access: ${st?.message || (st?.enabled ? 'on' : 'off')}`))
        .catch((err: any) => flashBanner(`Remote access: ${err?.message || err}`));
    },
    archiveNow: () => {
      window.electronAPI
        .runTranscriptArchiveNow()
        .then((st) =>
          flashBanner(
            st?.running
              ? 'Archiving transcripts in the background — progress in Settings → Sessions'
              : 'The archive did not start — is it on in Settings → Sessions?',
          ),
        )
        .catch(() => flashBanner('The archive did not start'));
    },
    reloadSessions: () => {
      if (modeRef.current !== 'sessions') switchTab('sessions');
      else fetchClaudeSessions();
    },
    replyToSeveral: () => {
      switchTab('sessions');
      replyToSeveral();
    },
    showWaiting: () => {
      switchTab('sessions');
      showWaiting();
    },
    showAway: () => {
      switchTab('sessions');
      showAway();
    },
    showRoom: () => {
      switchTab('sessions');
      showRoom();
    },
    decide: () => {
      switchTab('sessions');
      decide();
    },
    toggleSidePanel: () => {
      switchTab('sessions');
      toggleSidePanel();
    },
    showCheatSheet: () => {
      switchTab('sessions');
      setSearchHelpOpen(true);
    },
    showTerminalHere,
    runInTerm: (text) => {
      // Typed into CodeV's own shell, whatever the tab showed.
      showShell();
      switchTab('terminal');
      // The Term tab spawns its shell when first shown; give it a moment.
      const attempt = async (triesLeft: number): Promise<void> => {
        const r = await window.electronAPI.terminalRunCommand(text);
        if (r.ok) return;
        // (No strict null checks here, so the union does not narrow on `ok`.)
        const reason = 'reason' in r ? r.reason : 'invalid';
        const program = 'program' in r ? r.program : '';
        if (reason === 'not-started' && triesLeft > 0) {
          await new Promise((res) => setTimeout(res, 150));
          return attempt(triesLeft - 1);
        }
        flashBanner(
          reason === 'busy'
            ? `Not typed: the Term tab is running ${program || 'a program'} — quit it, or type the command yourself`
            : reason === 'not-started'
              ? 'Not typed: the Term tab’s shell is not ready yet — try again'
              : 'Not typed: the command must be one line',
        );
      };
      // Up to ~6 s: a first show spawns a login shell, which takes a moment.
      attempt(40).catch(() => flashBanner('Not typed: the Term tab did not answer'));
    },
  };
  return { commandActions };
};
