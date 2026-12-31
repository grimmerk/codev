import { VSWindow as VSWindowModel } from '@prisma/client';
import { FC, Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as ReactDOM from 'react-dom/client';
import {
  identityTargetOf,
  IdentityTarget,
  MenuItem,
  sessionRowKey,
  useSessionIdentityUi,
} from './session-identity-ui';
import { IdleSeen } from './idle-refresh';
import type { LiveRowInfo } from './session-list-view';
import {
  buildSessionListView,
  BuildListViewArgs,
  isClaudeRow,
  ListViewSession,
  mergeSessionsById,
  searchesEverySession,
} from './session-list-view';
import {
  hasFullText,
  effectiveStatus,
  highlightNeedles,
  matchedInTitle,
  parseQuery,
  sessionRepos,
  truncateMiddle,
  windowAroundMatch,
} from './session-search';
import {
  DEFAULT_SESSION_PREVIEW,
  SessionPreviewSettings,
} from './session-preview';
import { buildProjectOptions, liveCountsByProject, ProjectOption } from './project-rows';
import { TermTab } from './rex-live/TermTab';
import { useRexLive, whyNotLive } from './rex-live/use-rex-live';
import {
  currentFullTextMatches,
  JumpTo,
  jumpOf,
  pickResultSnippets,
  plainSearchJump,
} from './search-result-snippets';
import {
  LIVE_PREVIEW_INTERVAL_MS,
  mergeChangedResponses,
  workingSessionsToRefresh,
} from './live-preview';
import { readRowDensity, ROW_DENSITY_EVENT, RowDensity, showsPreviewLines } from './row-density';
import {
  readShowProjectsTab,
  SHOW_PROJECTS_TAB_EVENT,
  startTab,
} from './tab-order';
import { ACCENT, buttonStyle, FONT, HINT_TEXT_COLOR, LINE, RADIUS, SURFACE } from './ui-tokens';
import {
  terminalBadgeOf,
  terminalsDiffer,
} from './terminal-badge';
import { sessionsEmptyMessage } from './sessions-empty-state';
import { CommandPalette } from './command-palette-ui';
import { CodexRowData, mergeCodexRows } from './codex-rows';
import { useCodexRows } from './switcher/use-codex-rows';
import { receiverOfRow } from './multi-reply/multi-reply';
import { MultiReplyBar } from './multi-reply/MultiReplyBar';
import { useMultiReply } from './multi-reply/use-multi-reply';
import { AwayHeader, AwayHeading } from './away-view/AwayHeader';
import { awayDots, AwayItem, awayMatches, awayRows, headingAt } from './away-view/away-view';
import { awayEmptyMessage, useAwayView } from './away-view/use-away-view';
import { usePullStates } from './pull-state/use-pull-states';
import { BeforeRestartNotice } from './before-restart/BeforeRestartNotice';
import { useBeforeRestart } from './before-restart/use-before-restart';
import { useWaitingView, WaitingApi, waitingEmptyMessage } from './waiting-view/use-waiting-view';
import { itemMatches, WaitingItem, waitingRows } from './waiting-view/waiting-view';
import { WaitingHeader } from './waiting-view/WaitingHeader';
import { LoadHeader } from './session-load/LoadHeader';
import { orderRows } from './session-load/load-view';
import { PausedLines } from './session-load/MemoryLines';
import { pauseMenuItems } from './session-load/pause-menu';
import { useMemory } from './session-load/use-memory';
import { useSessionLoad } from './session-load/use-session-load';
import { onlyRunning, personKey, RoomPerson, roomPeople, stoppedButAsking, whoIsHere } from './session-room/room-people';
import { RoomRow } from './session-room/RoomRow';
import { SessionRoom } from './session-room/SessionRoom';
import { awaitsRead, stoppedSince, stopsOf, useRegistered, useSessionRoom } from './session-room/use-session-room';
import { useWhoRuns } from './session-room/use-who-runs';
import { moveDots } from './dot-motion';
import { groupKeyOf } from './pin-groups';
import { selectionAfterReset } from './reply-sender';
import { QuickReply } from './reply-sender-ui';
import { UsageLine, useLimitStops, useUsageReadings } from './usage-line/UsageLine';
import { createLatestGate } from './latest-gate';
import { normalizeDefaultTab } from './default-tab';
import {
  SettingsSection,
} from './commands';
import {
  BY_PROJECT_KEY,
} from './switcher/constants';
import {
  deleteVSCodeBasedIDESqliteRecord,
  fetchVSCodeBasedIDESqlite,
  fetchWorkingFolder,
  searchWorkingFolder,
} from './switcher/electron-actions';
import {
  formatMb,
} from './switcher/format';
import { getHomeDir, shortenPath } from './switcher/home-dir';
import {
  globalStyles,
  LIST_VIEW_HEADER_HEIGHT,
  MINOR_FOLD_BAR_STYLE,
  MINOR_FOLD_HEADER_STYLE,
  THEME,
} from './switcher/styles';
import { TooltipLayer } from './switcher/TooltipLayer';
import type {
  SwitcherMode,
} from './switcher/types';
import type { SendToSource } from './send-to/send-to';
import { useSendTo } from './send-to/use-send-to';
import { useDecide } from './decide/use-decide';
import { SessionPanel } from './session-panel/SessionPanel';
import { isRowOf, useSessionPanel } from './session-panel/use-session-panel';
import { createSearchFilters } from './switcher/search-filter';
import { buildLiveRows } from './switcher/live-rows';
import { memorySummaryOf } from './switcher/memory-summary';
import { liveTitleDupesOf } from './switcher/title-dupes';
import {
  useLaunchAccountPicker,
  LaunchAccountPicker,
} from './switcher/LaunchAccountPicker';
import { SaveListDialog } from './switcher/SaveListDialog';
import { PinGroupDialog } from './switcher/PinGroupDialog';
import { SearchHelp } from './switcher/SearchHelp';
import { SessionRow } from './switcher/SessionRow';
import {
  onShownRow,
  replyWhereShown,
  shownRowIndex,
} from './switcher/shown-row';
import type { SessionRowContext } from './switcher/session-row-context';
import { SwitcherHeader } from './switcher/SwitcherHeader';
import {
  SessionSearchBox,
  type SearchBoxContext,
} from './switcher/SessionSearchBox';
import { SessionScopeChips } from './switcher/SessionScopeChips';
import { SessionNotices } from './switcher/SessionNotices';
import { ListViewHeader } from './switcher/ListViewHeader';
import { SavedListsZone } from './switcher/SavedListsZone';
import { PinnedHeader } from './switcher/PinnedHeader';
import { createGroupHeaders } from './switcher/group-headers';
import {
  ProjectSelect,
  type ProjectSelectContext,
} from './switcher/ProjectSelect';
import {
  useSessionSearchState,
  useDeepSearch,
} from './switcher/use-session-search';
import { useSessionEnrichment } from './switcher/use-session-enrichment';
import { useSessionStatuses } from './switcher/use-session-statuses';
import { createSessionLoader } from './switcher/session-loader';
import { useListsNotice } from './switcher/use-lists-notice';
import {
  useSessionMarksState,
  useSessionMarksActions,
  useSessionMarksSync,
} from './switcher/use-session-marks';
import { useLiveNames } from './switcher/use-live-names';
import { useLiveScopeState, useLiveScope } from './switcher/use-live-scope';
import {
  useSessionListsState,
  useSessionLists,
  useSessionListsSync,
} from './switcher/use-session-lists';
import { useListChecklist } from './switcher/use-list-checklist';
import {
  useQuickReplyGivesWay,
  useRowSelection,
  useWaitingReanchor,
} from './switcher/use-row-selection';
import { useOrderReanchor } from './switcher/use-order-reanchor';
import { createRowActions } from './switcher/row-actions';
import { useCommandPalette } from './switcher/use-command-palette';
import { useKeyboardLayers } from './switcher/use-keyboard-layers';
import {
  buildCommandState,
  createCommandActions,
} from './switcher/command-context';
import { registerSwitcherListeners } from './switcher/register-listeners';

// Apply global styles
const styleElement = document.createElement('style');
styleElement.innerHTML = globalStyles;
document.head.appendChild(styleElement);

// const retryFetchRecentProjectRecord = async (): Promise<void> => {
//   if (isDebug) {
//     console.log('retryFetchData');
//   }
// fetchVSCodeBasedIDESqlite();
// const url = `${SERVER_URL}/xwins`;
// let retryTimes = 20;
// let succeed = false;
// let json: VSWindowModel[] = [];
// while (!succeed && retryTimes > 0) {
//   try {
//     // at least 6/5*50 milliseconds needed for serve start time
//     // most of the times are 7 or 6 times
//     if (isDebug && retryTimes != 20) {
//       console.log('retrying fetchData');
//     }
//     // const resp = await fetch(url);
//     // json = await resp.json();
//     /** TODO: add this back */
//     // json = await fetchVSCodeBasedOpenedWindows();
//     succeed = true;
//   } catch (err) {
//     retryTimes -= 1;
//     await sleep(50);
//   }
// }
// return json;
// };

// Note: the unused formatOptionLabel was removed — the inline version
// in the Select component (with branch display + IDE dot) is the one used.

/** Caution it will be invoked twice due to <React.StrictMode> !! */
let loadTimes = 0;

const revealRow = (index: number) => {
  setTimeout(() => document.querySelector(`[data-session-index="${index}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
};

function SwitcherApp() {
  const optionPress = useRef(false);
  const launchClaudeRef = useRef<'external' | 'codev' | 'external-pick' | null>(null);

  const {
    launchPicker,
    setLaunchPicker,
    launchPickerIndex,
    setLaunchPickerIndex,
    isMultiAccountUI,
    setIsMultiAccountUI,
    openAccountPickerForLaunch,
    pickLaunchAccount,
  } = useLaunchAccountPicker();

  const ref = useRef(null);
  const sessionSearchRef = useRef<HTMLInputElement>(null);
  const ignoreMouseEnterRef = useRef(false);
  // The command palette's input (command-palette-ui.tsx), while it is open.
  const paletteInputRef = useRef<HTMLInputElement>(null);
  const forceFocusOnInput = () => {
    if (modeRef.current === 'terminal') return; // terminal handles its own focus
    if (paletteInputRef.current) {
      paletteInputRef.current.focus();
    } else if (modeRef.current === 'sessions') {
      sessionSearchRef.current?.focus();
    } else {
      ref.current?.focus();
    }
  };

  // Read initial mode from URL hash (set by main process) to avoid flash
  const initialMode = (() => {
    const hash = window.location.hash; // e.g. #mode=sessions
    const match = hash.match(/mode=(\w+)/);
    const m = match?.[1];
    return startTab(normalizeDefaultTab(m), readShowProjectsTab(window.localStorage));
  })();
  const [mode, setMode] = useState<SwitcherMode>(initialMode);
  // Settings → General → "Projects tab" (docs/ui-overhaul-2026-12.md).
  const [showProjectsTab, setShowProjectsTab] = useState(() => readShowProjectsTab(window.localStorage));
  const showProjectsTabRef = useRef(showProjectsTab);
  useEffect(() => {
    showProjectsTabRef.current = showProjectsTab;
  }, [showProjectsTab]);
  useEffect(() => {
    const onChange = (e: Event) => {
      const show = (e as CustomEvent<boolean>).detail !== false;
      setShowProjectsTab(show);
      // Hidden while Projects is on screen: leave it, or its button would stay
      // in the header until the next tab switch. ⌘1 can still open it later.
      const tab = startTab(modeRef.current, show);
      if (tab === modeRef.current) return;
      modeRef.current = tab;
      setMode(tab);
      fetchClaudeSessions();
    };
    window.addEventListener(SHOW_PROJECTS_TAB_EVENT, onChange);
    return () => window.removeEventListener(SHOW_PROJECTS_TAB_EVENT, onChange);
  }, []);
  // Main reads the Term tab's own shell for the copy-session shortcut only
  // while Term is the tab on screen.
  useEffect(() => {
    window.electronAPI.reportSwitcherMode?.(mode);
  }, [mode]);
  const [inputValue, setInputValue] = useState('');
  const {
    sessionSearchValue,
    setSessionSearchValue,
    searchSnippets,
    setSearchSnippets,
    searchSnippetsRef,
    fullText,
    setFullText,
    fullTextRef,
    searchSnippetsQueryRef,
    sortByMatch,
    setSortByMatch,
    sortByMatchRef,
    hitIndex,
    expandedHits,
    setExpandedHits,
    sessionSearchRef2,
    deepSearchTimerRef,
    deepSearchSeqRef,
    deepSearchRev,
    setDeepSearchRev,
    deepMatchesRef,
    clearSessionSearchOnShowRef,
  } = useSessionSearchState();
  const [selectedOptions, setSelectedOptions] = useState([]);
  const [pathInfoArray, setPathInfoArray] = useState<VSWindowModel[]>([]);
  const [workingFolderPath, setWorkingFolderPath] = useState('');
  const [workingPathInfoArray, setWorkingPathInfoArray] = useState<string[]>(
    [],
  );
  const [projectBranches, setProjectBranches] = useState<Record<string, string>>({});
  const [activeIDEFolders, setActiveIDEFolders] = useState<Set<string>>(new Set());
  const [allSessions, setAllSessions] = useState<ListViewSession[]>([]);
  // False until the first read of the session list returns, so an empty
  // list says "Reading sessions…" rather than "no sessions".
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [sessions, setSessions] = useState<ListViewSession[]>([]);
  // Row density (src/row-density.ts): compact rows open their preview lines
  // on the row the KEYBOARD selected, never on a hover-selected one.
  const [rowDensity, setRowDensity] = useState<RowDensity>(() => readRowDensity(window.localStorage));
  useEffect(() => {
    const onChange = (e: Event) => setRowDensity((e as CustomEvent<RowDensity>).detail === 'comfortable' ? 'comfortable' : 'compact');
    window.addEventListener(ROW_DENSITY_EVENT, onChange);
    return () => window.removeEventListener(ROW_DENSITY_EVENT, onChange);
  }, []);
  const {
    selectedSessionIndex,
    setSelectedSessionIndex,
    expandedIndex,
    keyboardIndexRef,
    resetSelection,
    quickReply,
    setQuickReply,
    quickReplyShownRef,
    pointerNowRef,
    pointerAnchorRef,
    suppressHoverSelection,
    hoverSelectRow,
  } = useRowSelection({
    sessionSearchRef2,
    sessionSearchValue,
    ignoreMouseEnterRef,
  });
  const [sessionPreview, setSessionPreview] = useState<SessionPreviewSettings>(DEFAULT_SESSION_PREVIEW);
  const {
    customTitles,
    branches,
    prLinks,
    assistantResponses,
    setAssistantResponses,
    recaps,
    expiredSessions,
    archivedSessions,
    applyEnrichment,
  } = useSessionEnrichment();
  const registered = useRegistered();
  useLiveNames({ active: mode === 'sessions', applyEnrichment, onRead: registered.onRead });
  const [terminalApps, setTerminalApps] = useState<Record<string, string>>({});
  const {
    sessionStatuses,
    sessionStatusesRef,
    rawStatusesRef,
    statusEntries,
    applyStatuses,
  } = useSessionStatuses();
  // The header's ⤢ (normal mode). `invoke` rejects when the main handler
  // throws; neither activation path wants an unhandled rejection for it.
  const resetWindowBounds = async () => {
    try {
      await window.electronAPI.resetSwitcherWindowBounds();
    } catch (err) {
      console.warn('[switcher] reset window bounds failed:', err);
    }
  };
  const [minorsExpanded, setMinorsExpanded] = useState(false);
  // Folding waits for the first active-session detection so a just-started
  // (≤2 msgs, not-yet-detected) session is never folded away at app start.
  const [activeDetectionReady, setActiveDetectionReady] = useState(false);
  const {
    sessionMarks,
    setSessionMarks,
    marksLoaded,
    setMarksLoaded,
    marksPushSeenRef,
    pinnedCollapsed,
    setPinnedCollapsed,
    pinnedOnly,
    setPinnedOnly,
    collapsedPinGroups,
    setCollapsedPinGroups,
    groupPrompt,
    setGroupPrompt,
    confirmGroupAction,
    setConfirmGroupAction,
    extraPinnedSessions,
    setExtraPinnedSessions,
    extraPinnedSessionsRef,
    extraPinnedKeyRef,
    confirmUnpinAll,
    setConfirmUnpinAll,
    pinsUndo,
    setPinsUndo,
    reanchorSelectionRef,
  } = useSessionMarksState();
  // `by project` (#153): off by default, remembered; folds for this run only.
  const [groupByProject, setGroupByProject] = useState<boolean>(() => {
    try {
      return localStorage.getItem(BY_PROJECT_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(() => new Set());
  // Overlapping session refreshes (focus, tab switch): only the latest one
  // started applies its answers (latest-gate.ts).
  const detectGateRef = useRef(createLatestGate());
  const {
    liveOnly,
    setLiveOnly,
    liveOnlyRef,
    liveFromSetting,
    setLiveFromSetting,
    liveStats,
    setLiveStats,
    liveReport,
    setLiveReport,
  } = useLiveScopeState();
  const {
    sessionLists,
    setSessionLists,
    listsLoaded,
    setListsLoaded,
    listsPushSeenRef,
    listsExpanded,
    setListsExpanded,
    viewingListId,
    setViewingListId,
    viewingListIdRef,
    confirmDeleteListId,
    setConfirmDeleteListId,
    armedOpenKey,
    setArmedOpenKey,
    autoBackupsExpanded,
    setAutoBackupsExpanded,
    untickedMemberIds,
    setUntickedMemberIds,
    openingList,
    setOpeningList,
    stoppedLoops,
    setStoppedLoops,
    restartLoops,
    setRestartLoops,
    loopsAsked,
    setLoopsAsked,
    listsStoreProblem,
    setListsStoreProblem,
    saveListPrompt,
    setSaveListPrompt,
    extraScopeSessions,
    setExtraScopeSessions,
    extraScopeSessionsRef,
    extraScopeKeyRef,
    viewingListRef,
  } = useSessionListsState();
  // The query-language cheat sheet under the search box (issue #140).
  const [searchHelpOpen, setSearchHelpOpen] = useState(false);
  // Width of the sessions list, for width-aware line caps (issue #148).
  // 0 until measured, which the cap scale treats as the default width.
  const sessionListRef = useRef<HTMLDivElement | null>(null);
  const [sessionListWidth, setSessionListWidth] = useState(0);
  useEffect(() => {
    const el = sessionListRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 0);
      setSessionListWidth((prev) => (Math.abs(prev - w) > 8 ? w : prev));
    });
    ro.observe(el);
    return () => ro.disconnect();
  });
  const { listsNotice, showListsNotice } = useListsNotice();
  /** Counts the refetches of the list, for what is read beside it (Codex threads). */
  const [sessionFetches, setSessionFetches] = useState(0);
  const modeRef = useRef<SwitcherMode>(initialMode);
  const activeStateRef = useRef<Record<string, number>>({});
  const allSessionsRef = useRef<ListViewSession[]>([]);
  // The idle timestamp last seen per session (idle-refresh.ts); null until
  // the first status snapshot is the baseline.
  const idleSeenRef = useRef<IdleSeen | null>(null);
  // #105: a working session's reply line follows its transcript — one timer
  // for the list, reading only the working sessions (live-preview.ts).
  useEffect(() => {
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      const working = workingSessionsToRefresh(rawStatusesRef.current, allSessionsRef.current);
      if (working.length === 0) return;
      inFlight = true;
      window.electronAPI
        .loadLastAssistantResponses(working)
        .then((fresh: Record<string, string>) => {
          setAssistantResponses((prev: Record<string, string>) => mergeChangedResponses(prev, fresh));
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    }, LIVE_PREVIEW_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);
  const [currentAppMode, setCurrentAppMode] = useState('menubar');
  const [modeBanner, setModeBanner] = useState<string | null>(null);
  const [quickSwitcherShortcut, setQuickSwitcherShortcut] = useState('');
  const [commandPaletteShortcut, setCommandPaletteShortcut] = useState('');
  const [settingsOpenToTab, setSettingsOpenToTab] = useState<SettingsSection | null>(null);
  // Settings is a layer too (layerOwnsKeyboard).
  const [settingsOpen, setSettingsOpen] = useState(false);
  const bannerTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Session identity: right-click copy menu, ⌘⇧C, detail view (⌘I / ⌘→).
  /** Three seconds; one that `stays` is there until its x, or the next one. */
  const flashBanner = useCallback((msg: string, stays = false) => {
    if (bannerTimeoutRef.current) clearTimeout(bannerTimeoutRef.current);
    setModeBanner(msg);
    bannerTimeoutRef.current = stays ? null : setTimeout(() => setModeBanner(null), 3000);
  }, []);
  // Pin-group items for the row menu. Through a ref: the hook runs here, above
  // the pin state and handlers it needs, so it reads the latest assignment
  // (made further down in this render) rather than closing over them.
  const pinGroupMenuItemsRef = useRef<(target: IdentityTarget) => MenuItem[]>(() => []);
  // The same for "Stop process…" on a session whose terminal is gone (#94).
  const terminalGoneMenuItemsRef = useRef<(target: IdentityTarget) => MenuItem[]>(() => []);
  // "Reply here" (the quick reply, `r`).
  const quickReplyMenuItemsRef = useRef<(target: IdentityTarget) => MenuItem[]>(() => []);
  // And "Attach in a new tab" on a background session (`claude --bg`).
  const backgroundMenuItemsRef = useRef<(target: IdentityTarget) => MenuItem[]>(() => []);
  // Pause and continue what the session started (src/session-load).
  const pauseMenuItemsRef = useRef<(target: IdentityTarget) => MenuItem[]>(() => []);
  const keepPanelSessionRef = useRef<() => boolean>(() => false);
  // ⇧⌘P in the ⌘O view: on to the side panel.
  const conversationToPanelRef = useRef<() => void>(() => undefined);
  // "Branched from" in the details (#142 C1) selects the parent's row.
  const showSessionRef = useRef<(sessionId: string) => boolean>(() => false);
  const sendToRef = useRef<(text: string, source: SendToSource) => void>(() => undefined);
  // The row of a session in the list as it is now, for a menu that was opened on something else.
  const onShownRowRef = useRef<
    (target: IdentityTarget) => IdentityTarget | null
  >(() => null);
  // A session's Rex pane, live in the Term tab (src/rex-live).
  const rexLive = useRexLive({
    toTermTab: () => {
      modeRef.current = 'terminal';
      setMode('terminal');
    },
    notify: flashBanner,
  });
  const terminalHereRef = useRef<{ selected: () => void; menu: (target: IdentityTarget) => MenuItem[] }>({ selected: () => undefined, menu: () => [] });
  const onTerminalHere = useCallback(() => terminalHereRef.current.selected(), []);
  const identityUi = useSessionIdentityUi({
    notify: flashBanner,
    restoreFocus: forceFocusOnInput,
    extraItems: (target) => [
      ...quickReplyMenuItemsRef.current(target),
      ...terminalHereRef.current.menu(target),
      ...pinGroupMenuItemsRef.current(target),
      ...terminalGoneMenuItemsRef.current(target),
      ...backgroundMenuItemsRef.current(target),
      ...pauseMenuItemsRef.current(target),
    ],
    showSession: (sessionId) => showSessionRef.current(sessionId),
    onShownRow: (target) => onShownRowRef.current(target),
    onToPanel: () => conversationToPanelRef.current(),
    onTerminalHere: rexLive.on ? onTerminalHere : undefined,
    onSendTo: (text, source) => sendToRef.current(text, source),
  });

  const updateWorkingPathUIAndList = async (path: string) => {
    setWorkingFolderPath(path);

    if (path) {
      searchWorkingFolder(path);
    }
  };

  const fetchRecentProjectRecord = async () => {
    fetchVSCodeBasedIDESqlite(); //retryFetchRecentProjectRecord();
  };

  // Sessions whose every running process has lost its terminal (the grey
  // dot). Cached per live report: the search filter asks once per row.
  const terminalGoneCacheRef = useRef<{ report: unknown; ids: Set<string> }>({ report: null, ids: new Set() });
  const { liveSessionIds, terminalGoneIds, isRunning, searchTitleOf, applySearchFilter } =
    createSearchFilters({
      customTitles,
      branches,
      prLinks,
      assistantResponses,
      terminalApps,
      recaps,
      liveReport,
      sessionMarks,
      sessionStatusesRef,
      searchSnippetsRef,
      fullTextRef,
      searchSnippetsQueryRef,
      sortByMatchRef,
      extraPinnedSessionsRef,
      extraScopeSessionsRef,
      viewingListRef,
      activeStateRef,
      deepMatchesRef,
      terminalGoneCacheRef,
    });


  const { scheduleDeepSearch } = useDeepSearch({
    deepSearchTimerRef,
    deepMatchesRef,
    deepSearchSeqRef,
    setSearchSnippets,
    fullTextRef,
    setFullText,
    searchSnippetsRef,
    sessionSearchRef2,
    setDeepSearchRev,
    allSessionsRef,
    applyEnrichment,
    searchSnippetsQueryRef,
    setAssistantResponses,
    setSessions,
    applySearchFilter,
    deepSearchRev,
    customTitles,
    branches,
    prLinks,
    recaps,
    assistantResponses,
    terminalApps,
    extraPinnedSessions,
    extraScopeSessions,
    liveReport,
    sessionMarks,
    sessionStatuses,
    searchSnippets,
    sortByMatch,
  });

  const isSearchingSessions = sessionSearchValue.trim().length > 0;
  // One parse per render for everything that highlights or annotates a row.
  const parsedSearch = parseQuery(sessionSearchValue);
  const isFullTextSearch = hasFullText(parsedSearch);
  const fullTextMatches =
    fullText?.response && fullText.response.ok ? fullText.response.matches : {};
  // Null while those are still the previous query's: the rows stay, but
  // nothing jumps to them.
  const jumpableMatches = currentFullTextMatches(fullText, sessionSearchValue);
  // ⌘O on a full-text result opens the conversation at its best match — at
  // the end while the answer on screen is still the previous query's.
  // ⌘O on a plain-search result opens it at the most recent matching
  // prompt, or at the end when the title matched (plainSearchJump).
  const withSearchJump = <T extends { sessionId: string }>(t: T | null): T | null => {
    if (!t) return t;
    let jumpTo: JumpTo | null = null;
    if (isFullTextSearch) {
      const best = pickResultSnippets(jumpableMatches?.[t.sessionId]?.snippets ?? [], 1)[0];
      jumpTo = best ? jumpOf(best, parsedSearch.link[0]) : null;
    } else {
      const current = searchSnippetsQueryRef.current === sessionSearchValue;
      jumpTo = current ? plainSearchJump(searchSnippets[t.sessionId], highlightNeedles(parsedSearch)) : null;
    }
    return jumpTo ? { ...t, jumpTo } : t;
  };
  const searchHighlightWords = highlightNeedles(parsedSearch);
  const searchWordsLower = searchHighlightWords.map((w) => w.toLowerCase());
  // One rule for every length-capped line in a row: while searching, the window
  // moves to the first match so you can see WHY the row is in the results;
  // otherwise it keeps both ends, because these titles put the newest step last.
  // Issue #148 step 2: the caps are in characters, tuned for the default
  // 800px window. A wider window scales them up (never down — the constants
  // stay the floor), measured off the list container, so a resize actually
  // shows more of each line instead of more empty space to its right.
  const capScale = Math.max(1, sessionListWidth / 760);
  const fitToRow = (text: string, max: number) => {
    const cap = Math.round(max * capScale);
    return isSearchingSessions
      ? windowAroundMatch(text, searchWordsLower, cap)
      : truncateMiddle(text, cap);
  };
  const hiddenSet = new Set(sessionMarks.hidden);
  const hasPins = Object.keys(sessionMarks.pins).length > 0;
  const viewingList =
    viewingListId ? sessionLists.find((l) => l.id === viewingListId) ?? null : null;
  const manualLists = sessionLists.filter((l) => l.kind !== 'auto');
  const autoLists = sessionLists.filter((l) => l.kind === 'auto');
  // Mirrored into a ref for applySearchFilter, which runs from debounced
  // timeouts and setState updaters (the stale-closure trap, see above).
  // Written in an effect, not during render: with concurrent rendering a
  // render can be abandoned, and a ref written by it would leave those
  // callbacks filtering against a list that was never committed.
  useEffect(() => {
    viewingListRef.current = viewingList;
  }, [viewingList]);
  /** The dots of the open Codex threads, by id; filled below, read when the rows are composed. */
  const codexStatusRef = useRef<Record<string, string>>({});
  // Waiting for you: the status hook says needs-attention and the session's
  // terminal is still there (a terminal-gone session's dot is grey, and
  // nobody can answer it). One rule for the chip, the live-scope order and
  // compact rows.
  const isWaitingId = (id: string) =>
    effectiveStatus(sessionStatuses[id] ?? codexStatusRef.current[id], terminalGoneIds().has(id)) === 'needs-attention';
  const { liveBySession, liveOrphans } = buildLiveRows({
    allSessions,
    extraScopeSessions,
    liveReport,
    activeStateRef,
  });
  // The pid of a running background session (`claude --bg`) a row stands
  // for, or undefined: such a row attaches instead of switching.
  const backgroundPidOf = (s: any): number | undefined => {
    if (!s?.isActive) return undefined;
    const info: LiveRowInfo | undefined = s.__live || liveBySession[s.sessionId];
    return info?.background ? info.pid : undefined;
  };
  // Codex threads join here, as the last step before the list is composed
  // (src/codex-rows.ts): nothing that works on Claude Code sessions sees them.
  const { rows: codexRows, counted: codexCounted } = useCodexRows({
    onSessionsTab: mode === 'sessions',
    query: sessionSearchValue,
    refreshKey: sessionFetches,
  });
  codexStatusRef.current = Object.fromEntries(
    [...codexCounted, ...codexRows].flatMap((s) => {
      const { sessionId, status } = s.__codex as CodexRowData;
      return status ? [[sessionId, status]] : [];
    }),
  );
  const codexById = new Map(codexRows.map((s) => [s.sessionId, s.__codex as CodexRowData]));
  const rowTitles = codexById.size
    ? { ...customTitles, ...Object.fromEntries([...codexById].map(([id, c]) => [id, c.title])) }
    : customTitles;
  const rowBranches = codexById.size
    ? { ...branches, ...Object.fromEntries([...codexById].flatMap(([id, c]) => (c.branch ? [[id, c.branch]] : []))) }
    : branches;
  const rowStatuses = codexById.size
    ? { ...sessionStatuses, ...Object.fromEntries([...codexById].flatMap(([id, c]) => (c.status ? [[id, c.status]] : []))) }
    : sessionStatuses;
  // The accounts near a usage limit (src/usage-line).
  const usageReadings = useUsageReadings(() => window.electronAPI.usageReadings(), mode === 'sessions');
  const limitStops = useLimitStops((asked) => window.electronAPI.limitStops(asked), allSessions, assistantResponses, sessionStatuses, sessionFetches);
  // "Waiting for you" (src/waiting-view): a scope of its own while it is open.
  const waitingApi: WaitingApi = {
    scan: () => window.electronAPI.waitingList(),
    setAway: (item, on) => window.electronAPI.setWaitingAway(item, on),
  };
  const waitingView = useWaitingView(
    waitingApi,
    {
      onSessionsTab: mode === 'sessions',
      changeKey: JSON.stringify([loopsAsked, sessionStatuses]),
      scopeKey: JSON.stringify([liveOnly, pinnedOnly, viewingListId, listsExpanded]),
      searching: isSearchingSessions,
    },
  );
  // "Since you were away" (src/away-view): the same, and only one of the two is open.
  const awayView = useAwayView(
    {
      sessions: (since) => window.electronAPI.awaySessions(since),
      pulls: (since) => window.electronAPI.awayPulls(since),
    },
    {
      onSessionsTab: mode === 'sessions',
      shownKey: loopsAsked,
      scopeKey: JSON.stringify([liveOnly, pinnedOnly, viewingListId, listsExpanded]),
      searching: isSearchingSessions,
    },
  );
  const pullMarkOf = usePullStates((since) => window.electronAPI.awayPulls(since), { onSessionsTab: mode === 'sessions', shownKey: loopsAsked });
  // The room (src/session-room): the running sessions as animals. A scope of
  // its own as well, over the rows of the live scope.
  const [underPalette, setUnderPalette] = useState(false);
  const roomCovered = identityUi.conversationOpen || underPalette;
  const room = useSessionRoom(waitingApi, {
    onSessionsTab: mode === 'sessions',
    changeKey: String(loopsAsked),
    covered: roomCovered,
    stops: stopsOf(sessionStatuses, statusEntries, registered.last.current.names),
    otherScopes: [`pinned ${pinnedOnly}`, `lists ${listsExpanded}`, viewingListId && 'saved list', waitingView.active && 'waiting', awayView.active && 'away'].filter(Boolean),
  });
  /** The room, or its thin row above the list: who runs, and what each one does. */
  const withPeople = room.active || room.row;
  registered.wanted.current = withPeople;
  registered.awaited.current = withPeople && awaitsRead(statusEntries, registered.last.current.names, registered.last.current.at);
  const switchRoom = (open: boolean) => () => {
    if (open) {
      // The scopes above the live one would hide it.
      waitingView.leave();
      awayView.leave();
      setViewingListId(null);
      room.show();
    } else room.leave();
    resetSelection();
  };
  // A live session older than the loaded window is only in the by-id fetch;
  // widen the browse list so the live scope can see it (search widens its
  // own candidates the same way).
  const scopedSessions =
    (liveOnly || room.active) && !viewingList && !isSearchingSessions
      ? mergeSessionsById(sessions, extraScopeSessions)
      : sessions;
  // A search that looks at every session shows no figures: nothing to measure for it.
  const lookingPastLive = searchesEverySession({ liveOnly, liveFromSetting, isSearching: isSearchingSessions });
  // `stats` in the live scope (src/session-load): what each session uses, with all it started.
  const sessionLoad = useSessionLoad(
    () => window.electronAPI.sessionLoad(),
    mode === 'sessions' && liveOnly && !lookingPastLive && liveStats && !viewingListId && !waitingView.active && !awayView.active && !room.active,
    () => paletteOpenRef.current || !!identityUi.conversationRef.current,
  );
  const loadTitleOf = (id: string) => customTitles[id] || allSessions.find((s) => s.sessionId === id)?.projectName || id.slice(0, 8);
  const memoryState = useMemory(
    {
      users: () => window.electronAPI.memoryUsers(),
      paused: () => window.electronAPI.pausedPrograms(),
      pause: (pid, sessionId) => window.electronAPI.pauseSession(pid, sessionId),
      unpause: (pid, start) => window.electronAPI.unpauseSession(pid, start),
      onPausedChanged: (callback) => window.electronAPI.onPausedProgramsChanged(callback),
      onUsersChanged: (callback) => window.electronAPI.onMemoryUsersChanged(callback),
    },
    { onSessionsTab: mode === 'sessions', memory: sessionLoad.reading?.memory ?? null, titleOf: loadTitleOf, say: flashBanner },
  );
  pauseMenuItemsRef.current = (target) => pauseMenuItems(target.sessionId, liveReport?.live ?? [], memoryState);
  // A search has its own order: its first row is the best match, and Enter opens it.
  const loadOrder = isSearchingSessions ? null : sessionLoad.order;
  const steppedOnRef = useRef(false);
  const putWaitingAway = (item: WaitingItem, on: boolean) => {
    steppedOnRef.current = on && displayedSessions[selectedSessionIndex]?.__waiting === item;
    suppressHoverSelection();
    waitingView.setAway(item, on);
    room.markAway(item, on); // the thin row is on screen meanwhile
  };
  /** Another list is under the selection, as with every scope. */
  const switchWaiting = (act: () => void) => () => {
    act();
    resetSelection();
  };
  const openWaiting = switchWaiting(() => {
    awayView.leave();
    waitingView.show();
  });
  const openAway = switchWaiting(() => {
    waitingView.leave();
    awayView.show();
  });
  const runningOf = (id: string, account: string) => ({
    isActive: id in liveBySession || id in activeStateRef.current,
    // Two accounts can run a session with one id: this account's process.
    activePid:
      liveReport?.live.find((p) => p.sessionId === id && p.accountLabel === account)?.pid ??
      liveBySession[id]?.pid ??
      activeStateRef.current[id],
  });
  const waitingAll = waitingView.active
    ? waitingRows(waitingView.view?.shown ?? [], [...allSessions, ...extraScopeSessions], runningOf)
    : null;
  const awayAll = awayView.active
    ? awayView.view
      ? awayRows(awayView.view, [...allSessions, ...extraScopeSessions], runningOf)
      : []
    : null;
  // With the account: two of them can have a session with one id.
  const accountAndId = (s: ListViewSession) => `${s.accountLabel ?? ''}/${s.sessionId}`;
  const foundIds = (waitingAll || awayAll) && isSearchingSessions ? new Set(sessions.map(accountAndId)) : null;
  const matchFacts = (s: ListViewSession) => ({
    isLive: !!s.isActive,
    isPinned: s.sessionId in sessionMarks.pins,
    status: effectiveStatus(sessionStatuses[s.sessionId], terminalGoneIds().has(s.sessionId)),
    group: groupKeyOf(sessionMarks.pins[s.sessionId]?.group) ?? undefined,
  });
  const awayShown =
    awayAll && foundIds
      ? awayAll.filter((s) => foundIds.has(accountAndId(s)) || awayMatches(s.__away as AwayItem, sessionSearchValue, matchFacts(s)))
      : awayAll;
  const waitingShown =
    waitingAll && foundIds
      ? waitingAll.filter((s) => foundIds.has(accountAndId(s)) || itemMatches(s.__waiting as WaitingItem, sessionSearchValue, matchFacts(s)))
      : waitingAll;
  const scopeRows = awayShown ?? waitingShown;
  /** Titles of the sessions in these two that the loaded list does not have. */
  const waitingTitles = Object.fromEntries(
    (scopeRows ?? []).flatMap((s) => {
      const { title } = (s.__away as AwayItem) ?? (s.__waiting as WaitingItem).session;
      return title && !customTitles[s.sessionId] ? [[s.sessionId, title]] : [];
    }),
  );
  // Who is in the room and what each one does, from the same facts as the rows.
  // Codex threads from all of them: a search leaves some out of the rows.
  const roomFacts = {
    titles: { ...Object.fromEntries(room.items.map((i) => [i.session.sessionId, i.session.title])), ...customTitles, ...Object.fromEntries(codexCounted.map((s) => [s.sessionId, (s.__codex as CodexRowData).title])) },
    statuses: { ...sessionStatuses, ...codexStatusRef.current },
    entries: statusEntries,
    registered: registered.last.current.names,
    registeredAt: registered.last.current.at,
    liveBySession,
    terminalGone: terminalGoneIds(),
    items: room.items,
    lookedAt: room.lookedAt,
  };
  /** The rows of everything that runs, whatever is searched for. */
  const loadedRows = withPeople ? mergeSessionsById(allSessions, extraScopeSessions) : [];
  const askingRows = withPeople ? stoppedButAsking(room.items, loadedRows, liveBySession, Date.now()) : [];
  // Without a report (not read yet) the rows' own word counts.
  const running = (rows: ListViewSession[]) => (liveReport ? onlyRunning(rows, liveBySession) : rows);
  const runningRows = withPeople ? mergeCodexRows(running(loadedRows), codexCounted).filter((s) => s.isActive || s.sessionId in liveBySession) : [];
  // ↑ ↓ go to those with a raised hand first, also when they ask in plain text.
  const raisedHands = new Set(
    (room.active ? roomPeople([...runningRows, ...askingRows], roomFacts, Date.now()) : []).filter((p) => p.is.pose === 'hand-up').map((p) => p.row.sessionId),
  );
  // Which rows appear, in which group, in which order — one pure function so
  // the browse-state matrix (search x scopes x grouped) is testable without
  // running the app. See src/session-list-view.ts.
  const listArgs: BuildListViewArgs = {
    sessions: mergeCodexRows(
      room.active ? running(scopedSessions) : scopedSessions,
      codexRows,
      isSearchingSessions
        ? {
            query: sessionSearchValue,
            isTitleHit: (s) =>
              matchedInTitle(searchTitleOf(s), parsedSearch, sessionRepos(prLinks[s.sessionId]?.prUrl)),
          }
        : undefined,
    ),
    allSessions,
    extraPinnedSessions,
    pins: sessionMarks.pins,
    hidden: sessionMarks.hidden,
    activePids: room.active && liveReport ? {} : activeStateRef.current,
    hasCustomTitle: (id: string) => !!rowTitles[id],
    hasPrLink: (id: string) => !!prLinks[id],
    isSearching: isSearchingSessions,
    pinnedOnly,
    pinnedCollapsed,
    minorsExpanded,
    activeDetectionReady,
    liveOnly: liveOnly || room.active,
    // The room is a scope of its own: a search in it stays in it.
    liveFromSetting: liveFromSetting && !room.active,
    searchOrdered: sortByMatch || isFullTextSearch,
    isWaiting: (id: string) => isWaitingId(id) || raisedHands.has(id),
    liveBySession,
    liveOrphans: room.active ? [...liveOrphans, ...askingRows] : liveOrphans,
    collapsedPinGroups,
    viewingList: scopeRows || room.active ? null : viewingList,
    waitingRows: scopeRows,
    extraListSessions: extraScopeSessions,
    // By load there is one list: the heaviest is on top whatever its project.
    groupByProject: groupByProject && !room.active && !loadOrder,
    collapsedProjects,
  };
  const {
    pinnedRows,
    visiblePinnedRows,
    pinSections,
    minorSessions,
    displayedSessions: rowsByTime,
    minorFoldHeaderIndex,
    hiddenMinorCount,
    pinnedOnlyActive,
    liveOnlyActive,
    searchesAll,
    listViewActive,
    canGroupPins,
    projectGroups,
    listedCount,
    foldedCount,
  } = buildSessionListView(listArgs);
  const displayedSessions = orderRows(rowsByTime, loadOrder, (s) => (s.__live || liveBySession[s.sessionId])?.pid);
  const {
    checklist,
    loopsToRestart,
    openKey,
    toggleMemberTick,
    tickAllMembers,
  } = useListChecklist({
    displayedSessions,
    listViewActive,
    viewingList: waitingView.active || awayView.active || room.active ? null : viewingList,
    liveSessionIds,
    untickedMemberIds,
    isRunning,
    expiredSessions,
    stoppedLoops,
    restartLoops,
    setArmedOpenKey,
    loopsAsked,
    setStoppedLoops,
    setUntickedMemberIds,
  });
  const codexOpen = codexCounted.filter((s) => s.isActive).map((s) => s.sessionId);
  const liveCount =
    (liveReport ? liveReport.live.length : Object.keys(activeStateRef.current).length) + codexOpen.length;
  // Running sessions waiting for you (a permission prompt, a question): the
  // one state that asks for action, so it gets its own chip in the search
  // row whenever it is not zero. Clicking it searches `is:waiting`.
  const waitingIds = [...liveSessionIds(), ...codexOpen].filter(isWaitingId).sort();
  const waitingCount = waitingIds.length;
  const waitingKey = waitingIds.join(',');
  // The chip's own set: a compact row opens for exactly the sessions the
  // `N waiting` chip counts (the live report), not the detection cache.
  const waitingIdSet = new Set(waitingIds);
  // Before the next one, which takes `steppedOnRef` back.
  useOrderReanchor({
    rows: displayedSessions,
    selectedIndex: selectedSessionIndex,
    setSelectedIndex: setSelectedSessionIndex,
    pickedIndexRef: keyboardIndexRef,
    scope: JSON.stringify([sessionSearchValue, liveOnly, searchesAll, pinnedOnly, viewingListId, waitingView.active, awayView.active, room.active]),
    suppressHoverSelection,
    stepOnRef: steppedOnRef,
  });
  useWaitingReanchor({
    suppressHoverSelection,
    displayedSessions,
    selectedSessionIndex,
    keyboardIndexRef,
    setSelectedSessionIndex,
    // Codex rows and those of "Waiting for you" come and move apart from the others.
    waitingKey: `${waitingKey}|${room.active ? whoIsHere([...runningRows, ...askingRows]) : ''}|${[...raisedHands].sort().join(',')}|${codexRows.map((s) => s.sessionId).join(',')}|${scopeRows?.map((s) => `${s.accountLabel ?? ''}/${s.sessionId}`).join(',') ?? ''}|${loadOrder?.join(',') ?? ''}`,
    searchText: sessionSearchValue,
    stepOnRef: steppedOnRef,
  });
  onShownRowRef.current = (target) => onShownRow(displayedSessions, target);
  /** The session of a target, as a row, also when the list has none for it. */
  const rowFor = (t: {
    sessionId: string;
    project: string;
    accountLabel?: string;
    title?: string;
  }): ListViewSession =>
    allSessions.find((s) => isRowOf(s, t)) ??
    ({
      sessionId: t.sessionId,
      project: t.project,
      projectName: t.project.split('/').pop() ?? '',
      accountLabel: t.accountLabel,
      firstUserMessage: t.title ?? '',
    } as ListViewSession);
  // The side panel (src/session-panel): off by default, and then no more than
  // this state. While it shows, rows are selected by ↑↓ and clicks only.
  const sessionPanel = useSessionPanel<ListViewSession>({
    onSessionsTab: mode === 'sessions',
    rows: displayedSessions,
    selectedIndex: selectedSessionIndex,
    setSelectedIndex: setSelectedSessionIndex,
    pickedIndexRef: keyboardIndexRef,
    scope: JSON.stringify([sessionSearchValue, liveOnly, searchesAll, pinnedOnly, viewingListId, waitingView.active, awayView.active, room.active]),
    keysBlocked: () => layerOwnsKeyboard(),
    searchBoxRef: sessionSearchRef,
    conversationRef: identityUi.conversationRef,
    rowFor,
    reveal: revealRow,
    notify: flashBanner,
  });
  conversationToPanelRef.current = sessionPanel.takeConversation;
  keepPanelSessionRef.current = sessionPanel.keepSession;
  // `r` and "Reply here": the panel's reply box when it is there, so one
  // session never has two boxes for the same draft.
  const replyHere = (target: IdentityTarget) => {
    const notHere = () =>
      flashBanner(
        'That session is not in the list now — clear the search or the scope to reply to it',
      );
    if (!sessionPanel.visible) {
      replyWhereShown(displayedSessions, allSessions, target, {
        underRow: setQuickReply,
        conversation: (t) => identityUi.runAction('conversation', t),
        notHere,
      });
      return;
    }
    const index = shownRowIndex(displayedSessions, target);
    if (index >= 0) {
      keyboardIndexRef.current = index;
      setSelectedSessionIndex(index);
    } else if (!isRowOf(sessionPanel.row, target)) {
      // The box on screen is another session's.
      notHere();
      return;
    }
    sessionPanel.requestReply();
  };
  // Nor under a conversation: it would keep its old text there, and send it a second time.
  useQuickReplyGivesWay(sessionPanel.visible || identityUi.conversationOpen, setQuickReply);
  // "Reply to several" (src/multi-reply): off until ⌥X, the menu or the palette.
  const multiReply = useMultiReply({
    preview: (target, text) => window.electronAPI.previewReply(target, text),
    deliver: (target, text) => window.electronAPI.deliverReply(target, text),
  });
  const receiverOf = (s: ListViewSession | null | undefined) => receiverOfRow(s, { ...waitingTitles, ...customTitles }, expiredSessions);
  // "To…" beside selected text (src/send-to): into the reply of another session.
  const sendTo = useSendTo({
    targets: () =>
      // What the list shows now can be older than the sessions read at start.
      [...displayedSessions, ...allSessions].flatMap((s) => {
        const r = receiverOf(s);
        return r ? [{ ...r, running: !!(s.isActive || liveBySession[s.sessionId]), lastTimestamp: s.lastTimestamp }] : [];
      }),
    showAccounts: isMultiAccountUI,
    goTo: (t) => {
      setQuickReply(null);
      if (sessionPanel.visible && !identityUi.conversationOpen) return sessionPanel.replyTo(t);
      const row =
        allSessions.find((s) => s.sessionId === t.sessionId && (s.accountLabel ?? undefined) === t.accountLabel) ??
        ({ sessionId: t.sessionId, project: t.project, accountLabel: t.accountLabel } as ListViewSession);
      identityUi.runAction('conversation', identityTargetOf(row, customTitles, expiredSessions, liveBySession));
    },
    restoreFocus: () => refocusRespectingLayers(),
  });
  sendToRef.current = sendTo.start;
  // "Waiting for you", one card at a time (src/decide).
  const decide = useDecide({
    rows: waitingShown?.filter(isClaudeRow) ?? null,
    items: waitingView.active ? waitingView.items : null,
    warnings: waitingView.warnings,
    rowFor: (item) => {
      const id = item.session.sessionId;
      return waitingRows([item], [...allSessions, ...extraScopeSessions], () => ({ isActive: id in liveBySession, activePid: liveBySession[id]?.pid }))[0];
    },
    loading: waitingView.loading,
    error: waitingView.view ? null : waitingView.error,
    openList: () => {
      setQuickReply(null);
      if (!waitingView.active) openWaiting();
    },
    infoOf: (row) => {
      const title = customTitles[row.sessionId] || waitingTitles[row.sessionId] || row.firstUserMessage || row.projectName || row.sessionId.slice(0, 8);
      const { fallbackTitle: _, ...target } = identityTargetOf(row, customTitles, expiredSessions, liveBySession)!;
      return {
        target: { ...target, title },
        title,
        projectName: row.projectName ?? '',
        accountLabel: isMultiAccountUI ? target.accountLabel : undefined,
        branch: branches[row.sessionId],
        pr: prLinks[row.sessionId],
        working: sessionStatuses[row.sessionId] === 'working',
        lastPrompt: row.lastUserMessage,
      };
    },
    setAway: (item, on) => waitingView.setAway(item, on),
    openSession: (row) => openSessionRow(row),
    openConversation: (row) => identityUi.runAction('conversation', identityTargetOf(row, customTitles, expiredSessions, liveBySession)),
    restoreFocus: () => refocusRespectingLayers(),
  });
  const startMultiReply = (s?: ListViewSession | null) => {
    setQuickReply(null);
    multiReply.start(receiverOf(s) ?? undefined);
  };
  const multiReplyRows = multiReply.active
    ? {
        has: (s: ListViewSession) => {
          const r = receiverOf(s);
          return !!r && multiReply.has(r);
        },
        toggle: (s: ListViewSession) => {
          const r = receiverOf(s);
          if (r) multiReply.toggle(r);
        },
        leave: multiReply.sending ? undefined : multiReply.close,
      }
    : undefined;
  // Width the in-box chips need (see the search box): `by match` while
  // searching, `save list…` while a scope or a search is on.
  const searchBoxPadRight =
    12 +
    (isSearchingSessions ? 70 : 0) +
    ((liveOnlyActive || pinnedOnlyActive || isSearchingSessions) && !listViewActive ? 74 : 0);
  const previewOpenFor = (session: any, index: number) =>
    showsPreviewLines({
      density: rowDensity,
      // The panel shows more of that row than its preview lines do.
      keyboardSelected: index === expandedIndex && !sessionPanel.visible,
      waiting: waitingIdSet.has(session.sessionId),
    });
  const toggleWaitingScope = () =>
    setSessionSearchText(sessionSearchValue.trim() === 'is:waiting' ? '' : 'is:waiting');
  // Swap and pressure level from the live report. A chip only when the
  // machine is actually under pressure (level warn/critical, or swap past
  // 8GB — the reference machine was stuttering at 13–18GB); the plain
  // figures live in the live chip's tooltip so the row stays quiet otherwise.
  const memory = liveReport?.memory;
  const memorySummary = memorySummaryOf({ memory });
  const memoryWarning =
    memory && (memory.level >= 2 || memory.swapUsedMb > 8 * 1024)
      ? {
          critical: memory.level >= 4,
          label: `${memory.level >= 4 ? '⚠ ' : ''}swap ${formatMb(memory.swapUsedMb * 1024)}`,
          detail: memorySummary,
        }
      : null;
  const liveTitleDupes = liveTitleDupesOf({ displayedSessions, customTitles });
  // The terminal badge only when the rows on screen use more than one
  // terminal (src/terminal-badge.ts).
  const terminalBadgesDiffer = terminalsDiffer(
    displayedSessions.map((s) => terminalBadgeOf(s, terminalApps[s.sessionId])),
  );
  const staleCount = liveReport?.staleRegistrations.length ?? 0;
  // Memory of the rows on screen — not of every live process — so the figure
  // beside a search result describes the result.
  const displayedRssKb = liveOnlyActive
    ? displayedSessions.reduce((sum, s) => {
        const live = s.__live || liveBySession[s.sessionId];
        return sum + (sessionLoad.byPid?.get(live?.pid)?.rssKb ?? live?.rssKb ?? 0);
      }, 0)
    : 0;
  // Manually hidden sessions may be titled/long — keep the fold label honest.
  const minorFoldSuffix =
    hiddenMinorCount > 0
      ? `(≤2 msgs, untitled · ${hiddenMinorCount} hidden)`
      : '(≤2 msgs, untitled)';


  const {
    togglePin,
    toggleHide,
    togglePinnedCollapsed,
    togglePinnedOnly,
    armUnpinAll,
    unpinAll,
    undoUnpinAll,
    pinGroupNames,
    togglePinGroupCollapsed,
    openGroupPicker,
    openRenamePinGroup,
    closeGroupPrompt,
    groupPromptOptions,
    movePinToGroup,
    submitGroupPrompt,
    runGroupAction,
  } = useSessionMarksActions({
    reanchorSelectionRef,
    suppressHoverSelection,
    setSessionMarks,
    sessionMarks,
    hiddenSet,
    pinnedCollapsed,
    pinnedOnly,
    setPinnedCollapsed,
    resetSelection,
    marksLoaded,
    hasPins,
    setPinnedOnly,
    setConfirmUnpinAll,
    showListsNotice,
    setPinsUndo,
    pinsUndo,
    collapsedPinGroups,
    setCollapsedPinGroups,
    sessionSearchRef,
    setGroupPrompt,
    groupPrompt,
    setConfirmGroupAction,
    confirmGroupAction,
  });
  /** A named group's sub-header in the pinned zone: fold, rename, ungroup, unpin. */
  // `by project` (#153): fold / unfold one project's rows. The selection
  // moves to where the group's header sits, so `→` there opens it again.
  const setProjectCollapsed = (key: string, collapsed: boolean) => {
    suppressHoverSelection();
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (collapsed) next.add(key);
      else next.delete(key);
      return next;
    });
  };
  const toggleGroupByProject = () => {
    const next = !groupByProject;
    setGroupByProject(next);
    try {
      localStorage.setItem(BY_PROJECT_KEY, next ? '1' : '0');
    } catch {
      // Best effort, same as the other chips.
    }
    resetSelection();
  };
  const { renderProjectGroupHeader, renderPinGroupHeader } = createGroupHeaders(
    {
      setProjectCollapsed,
      setSelectedSessionIndex,
      displayedSessions,
      confirmGroupAction,
      togglePinGroupCollapsed,
      openRenamePinGroup,
      runGroupAction,
    },
  );

  const { refreshLiveReport, toggleLiveOnly, liveFromSettingRef } =
    useLiveScope({
      liveStats,
      setLiveReport,
      liveOnly,
      liveOnlyRef,
      setLiveOnly,
      setLiveFromSetting,
      searchesAll,
      setViewingListId,
      resetSelection,
      viewingListId,
      viewingListIdRef,
      mode,
      modeRef,
    });
  /** The live chip. From the room, or a list that lies above that scope, it leads to the running sessions as rows, also when the scope was on under it. */
  const toggleLive = () => {
    const above = room.active || waitingView.active || awayView.active;
    waitingView.leave();
    awayView.leave();
    if (room.active) room.leave();
    if (above) resetSelection();
    if (above && liveOnly) refreshLiveReport();
    else toggleLiveOnly();
  };
  useWhoRuns(refreshLiveReport, {
    on: withPeople,
    covered: roomCovered,
    key: `${room.lookedAt} ${withPeople ? Object.keys(registered.last.current.names).sort().join(' ') : ''}`,
  });

  const {
    openList,
    closeList,
    openListMembers,
    keepList,
    deleteList,
    openSaveListPrompt,
    closeSaveListPrompt,
    openRenameListPrompt,
    saveList,
  } = useSessionLists({
    listsExpanded,
    setSessionLists,
    setListsLoaded,
    showListsNotice,
    liveOnlyRef,
    liveFromSettingRef,
    setLiveOnly,
    setViewingListId,
    setConfirmDeleteListId,
    setArmedOpenKey,
    setUntickedMemberIds,
    setRestartLoops,
    setStoppedLoops,
    setLoopsAsked,
    resetSelection,
    refreshLiveReport,
    openingList,
    setOpeningList,
    viewingListId,
    displayedSessions,
    customTitles,
    branches,
    sessionMarks,
    recaps,
    assistantResponses,
    setSaveListPrompt,
    sessionLists,
    sessionSearchRef,
    saveListPrompt,
    setListsExpanded,
  });

  // After a restart of the Mac: what ran before it (src/before-restart).
  const beforeRestart = useBeforeRestart(() => window.electronAPI.getRestart(), {
    lists: sessionLists,
    running: liveReport ? liveSessionIds() : null,
    usedAt: (id) => allSessions.find((s) => s.sessionId === id)?.lastTimestamp ?? 0,
    shownKey: loopsAsked,
    expired: expiredSessions,
  });

  useSessionListsSync({
    listsPushSeenRef,
    setListsStoreProblem,
    setSessionLists,
    setListsLoaded,
    listsLoaded,
    viewingListId,
    sessionLists,
    setViewingListId,
    allSessions,
    viewingList,
    liveReport,
    extraScopeKeyRef,
    extraScopeSessionsRef,
    setExtraScopeSessions,
    applyEnrichment,
    setAssistantResponses,
  });

  useSessionMarksSync({
    reanchorSelectionRef,
    displayedSessions,
    setSelectedSessionIndex,
    marksPushSeenRef,
    setSessionMarks,
    setMarksLoaded,
    suppressHoverSelection,
    allSessions,
    sessionMarks,
    extraPinnedKeyRef,
    extraPinnedSessionsRef,
    setExtraPinnedSessions,
    applyEnrichment,
    setAssistantResponses,
  });

  const { fetchClaudeSessions: loadClaudeSessions } = createSessionLoader({
    detectGateRef,
    activeStateRef,
    allSessionsRef,
    setAllSessions,
    setSessionsLoaded,
    sessionSearchRef2,
    setSessions,
    applySearchFilter,
    setAssistantResponses,
    setActiveDetectionReady,
    setTerminalApps,
    applyEnrichment,
    refreshLiveReport,
  });
  const fetchClaudeSessions = () => {
    setSessionFetches((n) => n + 1);
    return loadClaudeSessions();
  };

  const fetchWorkingFolderAndUpdate = async () => {
    const user = await fetchWorkingFolder();
    updateWorkingPathUIAndList(user.workingFolder);
  };

  useEffect(() => {
    if (loadTimes > 0) {
      return;
    }
    loadTimes += 1;

    return registerSwitcherListeners({
      optionPress,
      modeRef,
      paletteActionsRef,
      sessionSearchRef,
      layerOwnsKeyboard,
      focusOpenLayer,
      showProjectsTabRef,
      setMode,
      fetchClaudeSessions,
      refocusRespectingLayers,
      setIsMultiAccountUI,
      initialMode,
      applyStatuses,
      idleSeenRef,
      allSessionsRef,
      setAssistantResponses,
      setAllSessions,
      setSessions,
      sessionSearchRef2,
      applySearchFilter,
      setQuickSwitcherShortcut,
      setCommandPaletteShortcut,
      bannerTimeoutRef,
      setModeBanner,
      setCurrentAppMode,
      paletteOpenRef,
      fetchRecentProjectRecord,
      fetchWorkingFolderAndUpdate,
      setActiveIDEFolders,
      setMinorsExpanded,
      clearSessionSearchOnShowRef,
      keepPanelSessionRef,
      setSessionSearchValue,
      scheduleDeepSearch,
      setSelectedSessionIndex,
      setLoopsAsked,
      setSessionPreview,
      ignoreMouseEnterRef,
      pointerNowRef,
      pointerAnchorRef,
      setWorkingPathInfoArray,
      updateWorkingPathUIAndList,
      setPathInfoArray,
      setProjectBranches,
    });
  }, []);

  // Same option objects across refetches (#108): react-select keeps the
  // highlighted row only while that object is still in `options`.
  const projectOptionsRef = useRef<ProjectOption[] | null>(null);
  const pathArray = buildProjectOptions(
    pathInfoArray.map((p) => p.path),
    workingPathInfoArray,
    projectOptionsRef.current,
  );
  projectOptionsRef.current = pathArray;
  // Running sessions per project row, from the live report the Sessions tab
  // already loads (one `ps` per session refetch); no scan of its own.
  const projectLiveCounts = useMemo(
    () => liveCountsByProject(pathArray.map((o) => o.value), liveReport?.live ?? []),
    [pathArray, liveReport],
  );

  const onDeleteClick = useCallback(
    async (data: { everOpened: boolean; label: string; value: string }) => {
      const { value } = data;
      /** TODO: add this back */
      // await deleteRecentProjectRecord(value);
      deleteVSCodeBasedIDESqliteRecord(value);
    },
    [],
  );

  const filterOptions = (
    candidate: {
      label: string;
      value: string;
      data: {
        everOpened: boolean;
        label: string;
        value: string;
      };
    },
    input: string,
  ) => {
    if (!input) return true;

    let target: string;
    try {
      const branch = projectBranches[candidate?.value] || '';
      // Include both full path and ~/shortened path for matching
      const shortPath = shortenPath(candidate?.value);
      target = (candidate?.value + ' ' + shortPath + ' ' + branch).toLowerCase();
    } catch (err) {
      console.log('target:', candidate);
    }

    const inputArray = input.toLowerCase().split(' ');
    for (const rawSubInput of inputArray) {
      // Strip trailing slash for matching (e.g. "~/git/" → "~/git")
      const subInput = rawSubInput.endsWith('/') ? rawSubInput.slice(0, -1) : rawSubInput;
      if (!subInput) continue;
      // Expand ~ to home dir so "~/git/codev" matches "/Users/grimmer/git/codev"
      const home = getHomeDir();
      const expanded = subInput.startsWith('~/') && home
        ? (home + '/').toLowerCase() + subInput.slice(2)
        : subInput === '~' && home
          ? home.toLowerCase()
          : subInput;
      if (!target?.includes(expanded)) {
        return false;
      }
    }
    return true;
  };

  // --- Command palette (commands.ts, command-palette-ui.tsx) ---
  // The Sessions search box's text, as typing it does (also the palette's
  // "Full-text search" and leaving the palette with text after the `>`).
  const setSessionSearchText = (val: string) => {
    setSessionSearchValue(val);
    sessionSearchRef2.current = val;
    scheduleDeepSearch(val);
    setSessions(applySearchFilter(allSessions, val));
    setSelectedSessionIndex(selectionAfterReset(val));
  };
  const selectRowForPanel = sessionPanel.visible
    ? (index: number) => {
        keyboardIndexRef.current = index;
        setSelectedSessionIndex(index);
      }
    : undefined;
  const { openSessionRow, openSessionRowModified, openSessionRowByClick } =
    createRowActions({
      terminalGoneMenuItemsRef,
      liveReport,
      customTitles,
      flashBanner,
      refreshLiveReport,
      fetchClaudeSessions,
      quickReplyMenuItemsRef,
      replyHere,
      // The row may be a pin or a list member that `allSessions` does not hold.
      replyToSeveral: (t) =>
        startMultiReply(
          displayedSessions[shownRowIndex(displayedSessions, t)] ??
            rowFor({ ...t, title: t.fallbackTitle }),
        ),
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
    });
  const {
    palette,
    paletteOpenRef,
    commandMru,
    paletteInfo,
    openPalette,
    closePalette,
    recordCommandUse,
    paletteActionsRef,
  } = useCommandPalette({
    modeRef,
    setSessionSearchText,
    setInputValue,
    forceFocusOnInput,
  });
  useEffect(() => setUnderPalette(!!palette), [!!palette]);
  const { layerOwnsKeyboard, focusOpenLayer, refocusRespectingLayers } =
    useKeyboardLayers({
      identityUi,
      groupPrompt,
      saveListPrompt,
      launchPicker,
      settingsOpen,
      sendToOpen: sendTo.isOpen,
      decideOpen: decide.isOpen,
      paletteOpenRef,
      paletteInputRef,
      forceFocusOnInput,
      mode,
      closePalette,
    });

  /** What src/rex-live needs of a row. `terminal`: undefined while it is not known yet. */
  const inTerminal = (row: any) => {
    if (!isClaudeRow(row)) return null;
    const pid = row.__live?.pid ?? liveBySession[row.sessionId]?.pid ?? activeStateRef.current[row.sessionId];
    const title = customTitles[row.sessionId] || row.__listMember?.title || row.firstUserMessage || row.projectName || row.sessionId;
    return { pid: pid as number | undefined, title: truncateMiddle(title, 60), terminal: terminalApps[row.sessionId] };
  };
  terminalHereRef.current = {
    selected: () => rexLive.showSession(inTerminal(displayedSessions[selectedSessionIndex] ?? sessionPanel.row)),
    menu: (target) =>
      rexLive.menuItems(
        inTerminal(
          displayedSessions[shownRowIndex(displayedSessions, target)] ??
            rowFor({ ...target, title: target.fallbackTitle }),
        ),
      ),
  };
  const rexRow = inTerminal(displayedSessions[selectedSessionIndex]);
  const { paletteSession, commandState } = buildCommandState({
    mode,
    selectedSessionIndex,
    displayedSessions,
    customTitles,
    sessionMarks,
    expiredSessions,
    backgroundPidOf,
    liveOnlyActive,
    roomActive: room.active,
    pinnedOnlyActive,
    isSearchingSessions,
    listViewActive,
    pinnedOnly,
    rexLive: rexLive.on,
    whyNotLive: rexRow && whyNotLive(!!rexRow.pid, rexRow.terminal),
    paletteInfo,
    pathArray,
  });
  const { commandActions } = createCommandActions({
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
    toggleLiveOnly: toggleLive,
    togglePinnedOnly,
    sessionSearchRef2,
    setSessionSearchText,
    flashBanner,
    setSearchHelpOpen,
    toggleSidePanel: sessionPanel.toggleFromPalette,
    showTerminalHere: () => rexLive.showSession(inTerminal(paletteSession)),
    showShell: rexLive.showShell,
    replyToSeveral: () => startMultiReply(paletteSession),
    showWaiting: openWaiting,
    showAway: openAway,
    showRoom: switchRoom(true),
    decide: () => decide.start(),
  });

  // A click on the warning that memory runs out: the live view with `stats`, whatever was open.
  const showLoadRef = useRef<() => void>(() => undefined);
  showLoadRef.current = () => {
    commandActions.switchTab('sessions');
    if (waitingView.active) waitingView.leave();
    if (sessionSearchRef2.current) setSessionSearchText('');
    setViewingListId(null);
    if (!liveOnly) toggleLiveOnly();
    setLiveStats(true);
  };
  useEffect(() => window.electronAPI.onShowSessionLoad(() => showLoadRef.current()), []);

  const rowContext: SessionRowContext = {
    identityUi,
    customTitles: { ...waitingTitles, ...rowTitles },
    expiredSessions,
    liveBySession,
    openSessionRowModified,
    openSessionRowByClick,
    selectRowForPanel,
    selectedSessionIndex,
    // Crossing the list to reach the side panel must not change what it shows.
    hoverSelectRow: sessionPanel.visible ? () => undefined : hoverSelectRow,
    checklist,
    toggleMemberTick,
    multiReply: multiReplyRows,
    isFullTextSearch,
    fullTextMatches,
    expandedIndex,
    parsedSearch,
    jumpableMatches,
    statusEntries,
    sessionStatuses: awayShown ? { ...rowStatuses, ...awayDots(awayShown) } : rowStatuses,
    sessionMarks,
    hiddenSet,
    searchHighlightWords,
    fitToRow,
    liveTitleDupes,
    branches: rowBranches,
    togglePin,
    toggleHide,
    backgroundPidOf,
    stoppedLoops,
    archivedSessions,
    liveOnlyActive,
    liveStats,
    loadByPid: sessionLoad.byPid,
    isSearchingSessions,
    prLinks,
    terminalApps,
    terminalBadgesDiffer,
    searchWordsLower,
    sessionPreview,
    previewOpenFor,
    searchSnippets,
    hitIndex,
    expandedHits,
    setExpandedHits,
    recaps,
    assistantResponses,
    limitStops,
    rowDensity,
    setWaitingAway: putWaitingAway,
    awayPulls: awayView.view?.pulls ? awayView.pulls : null,
    pullMarkOf,
  };

  // The room shows everybody, also those a search leaves out of the rows.
  const roomRows =
    room.active && !isSearchingSessions
      ? displayedSessions
      : withPeople
        ? buildSessionListView({
            ...listArgs,
            sessions: runningRows,
            liveOrphans: [...liveOrphans, ...askingRows],
            activePids: liveReport ? {} : activeStateRef.current,
            isSearching: false,
            liveOnly: true,
            viewingList: null,
            waitingRows: null,
            groupByProject: false,
          }).displayedSessions
        : [];
  const roomKeyAt = (index: number) => (displayedSessions[index] ? personKey(displayedSessions[index]) : null);
  const roomIndexes = new Map(withPeople ? displayedSessions.map((s, i) => [personKey(s), i] as const) : []);
  // What the list opens under a row, whichever row it was: its details, its reply box.
  const roomDetails = !room.active
    ? null
    : displayedSessions.map((s) => identityUi.inlineFor(identityTargetOf(s, customTitles, expiredSessions, liveBySession))).find(Boolean) ?? null;
  const roomReply =
    room.active && quickReply && displayedSessions.some((s) => sessionRowKey(s) === quickReply.rowKey) && (quickReplyShownRef.current = true) ? (
      <QuickReply
        // One box for each session, as under the rows: an answer on its way must not land in the next one's.
        key={quickReply.rowKey}
        notify={flashBanner}
        target={{ ...quickReply, title: quickReply.fallbackTitle }}
        onClose={() => {
          setQuickReply(null);
          forceFocusOnInput();
        }}
      />
    ) : null;
  /** A click on an animal is a click on its row (SessionRow). */
  const openPerson = (e: { metaKey: boolean; detail: number }, p: RoomPerson) => {
    const index = roomIndexes.get(p.key) ?? -1;
    if (e.metaKey) openSessionRowModified(p.row, 'click');
    else if (selectRowForPanel && e.detail < 2) {
      if (index >= 0) {
        selectRowForPanel(index);
        revealRow(index);
      } else flashBanner('That session is not in the rows now; a double click opens it');
    } else if (multiReplyRows) multiReplyRows.toggle(p.row);
    else openSessionRowByClick(p.row);
  };
  const openPersonMenu = (e: { preventDefault: () => void; clientX: number; clientY: number }, p: RoomPerson) =>
    identityUi.openMenu(e, identityTargetOf(p.row, customTitles, expiredSessions, liveBySession));
  const roomOnDesk = roomDetails || roomReply ? <>{roomDetails}{roomReply}</> : null;

  const projectSelectContext: ProjectSelectContext = {
    filterOptions,
    ref,
    pathArray,
    inputValue,
    selectedOptions,
    modeRef,
    setMode,
    fetchClaudeSessions,
    setInputValue,
    launchClaudeRef,
    paletteOpenRef,
    openPalette,
    openAccountPickerForLaunch,
    optionPress,
    isMultiAccountUI,
    onDeleteClick,
    projectBranches,
    activeIDEFolders,
    projectLiveCounts,
    liveReport,
  };

  const searchBoxContext: SearchBoxContext = {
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
    multiReply: multiReplyRows,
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
    waiting:
      waitingView.active || awayView.active
        ? { setAway: putWaitingAway, decide: (from) => decide.start(from), leave: switchWaiting(awayView.active ? awayView.leave : waitingView.leave) }
        : undefined,
    leaveRoom: room.active ? switchRoom(false) : undefined,
  };

  return (
    <div
      style={{
        backgroundColor: SURFACE.list,
        borderRadius: RADIUS.window,
        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
      }}
    >
      <SwitcherHeader
        currentAppMode={currentAppMode}
        mode={mode}
        quickSwitcherShortcut={quickSwitcherShortcut}
        setSettingsOpenToTab={setSettingsOpenToTab}
        resetWindowBounds={resetWindowBounds}
        showProjectsTab={showProjectsTab}
        modeRef={modeRef}
        setMode={setMode}
        fetchClaudeSessions={fetchClaudeSessions}
        workingFolderPath={workingFolderPath}
        settingsOpenToTab={settingsOpenToTab}
        forceFocusOnInput={forceFocusOnInput}
        setSettingsOpen={setSettingsOpen}
        setSessionPreview={setSessionPreview}
      />

      {/* Terminal tab: always mounted, use visibility (not display) to preserve xterm layout and avoid re-fit flash (#99) */}
      <div style={{
        flex: mode === 'terminal' ? 1 : 0,
        overflow: 'hidden',
        visibility: mode === 'terminal' ? 'visible' : 'hidden',
        position: mode === 'terminal' ? 'relative' : 'absolute',
        width: mode === 'terminal' ? undefined : '100%',
        height: mode === 'terminal' ? undefined : '100%',
      }}>
        <TermTab
          live={rexLive}
          visible={mode === 'terminal'}
          onLaunchExternal={async () => {
            const cwd = await window.electronAPI.terminalGetCwd();
            if (cwd) {
              window.electronAPI.launchNewClaudeSession(cwd);
            }
          }}
        />
      </div>

      {/* Mode change banner */}
      {modeBanner && (
        <div style={{
          padding: '6px 15px',
          backgroundColor: 'rgba(0, 188, 212, 0.1)',
          borderBottom: '1px solid rgba(0, 188, 212, 0.2)',
          fontSize: FONT.sm,
          color: ACCENT.soft,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}>
          <span>{modeBanner}</span>
          <span
            style={{ cursor: 'pointer', color: HINT_TEXT_COLOR, marginLeft: '8px' }}
            onClick={() => setModeBanner(null)}
          >
            x
          </span>
        </div>
      )}

      {mode !== 'terminal' && palette ? (
        <CommandPalette
          key={palette.key}
          initialQuery={palette.query}
          state={commandState}
          actions={commandActions}
          mru={commandMru}
          onRan={recordCommandUse}
          onClose={closePalette}
          inputRef={paletteInputRef}
        />
      ) : mode !== 'terminal' && (mode === 'sessions' ? (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
          {/* The chips that find no room go on a second line: with all of them on, a
              narrow window would leave the search box no width at all. */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 8px', margin: '10px 15px 0' }}>
            {/* The box keeps one width (review P6): `by match` and
                `save list…` sit INSIDE its right end while they apply,
                instead of reserving width beside it — which made the
                empty box ~130px narrower and cut its placeholder at the
                640px minimum width. */}
            <SessionSearchBox searchBoxContext={searchBoxContext} />
            {/* The query language (issue #140) has no discoverability of its
                own; one chip opens the cheat sheet. */}
            <SessionScopeChips
              searchHelpOpen={searchHelpOpen}
              setSearchHelpOpen={setSearchHelpOpen}
              // One list by load has no groups: the chip says so, and brings them back.
              groupByProject={groupByProject && !loadOrder}
              toggleGroupByProject={() => {
                if (loadOrder) sessionLoad.setHeaviestFirst(false);
                if (!loadOrder || !groupByProject) toggleGroupByProject();
              }}
              liveOnlyActive={liveOnlyActive && !room.active}
              searchesAll={searchesAll}
              liveReport={liveReport}
              memorySummary={memorySummary}
              staleCount={staleCount}
              toggleLiveOnly={toggleLive}
              liveCount={liveCount}
              waitingCount={waitingCount}
              waitingView={{ ...waitingView, toggle: waitingView.active ? switchWaiting(waitingView.leave) : openWaiting }}
              awayView={{ ...awayView, toggle: awayView.active ? switchWaiting(awayView.leave) : openAway }}
              room={{ shown: room.showChip, active: room.active, toggle: switchRoom(!room.active) }}
              sessionSearchValue={sessionSearchValue}
              toggleWaitingScope={toggleWaitingScope}
              memoryWarning={memoryWarning}
              liveStats={liveStats}
              setLiveStats={setLiveStats}
              listsExpanded={listsExpanded}
              sessionLists={sessionLists}
              setListsExpanded={setListsExpanded}
              setConfirmDeleteListId={setConfirmDeleteListId}
              listViewActive={listViewActive}
              viewingList={viewingList}
              listedCount={listedCount}
              foldedCount={foldedCount}
              isSearchingSessions={isSearchingSessions}
              displayedRssKb={displayedRssKb}
              pinnedOnlyActive={pinnedOnlyActive}
              displayedSessions={displayedSessions}
              sessions={sessions}
              codexListed={codexRows.length}
              sessionPanel={sessionPanel}
            />
          </div>
          {searchHelpOpen && (
            <SearchHelp commandPaletteShortcut={commandPaletteShortcut} />
          )}
          <SessionNotices
            isFullTextSearch={isFullTextSearch}
            fullText={fullText}
            parsedSearch={parsedSearch}
            listsStoreProblem={listsStoreProblem}
            listsNotice={listsNotice}
            pinsUndo={pinsUndo}
            undoUnpinAll={undoUnpinAll}
          />
          {beforeRestart.offer && !listViewActive && !room.active && !isSearchingSessions && (
            <BeforeRestartNotice
              offer={beforeRestart.offer}
              // The list comes up as well: its rows turn green one by one, and it says what could not be opened.
              reopen={() => {
                const { list, missing } = beforeRestart.offer;
                openList(list.id);
                // Refused as a whole (the Term tab holds one session), they are offered again.
                void openListMembers(missing, []).then((launched) => launched && beforeRestart.markOpened(missing.map((m) => m.sessionId)));
              }}
              look={() => openList(beforeRestart.offer.list.id)}
              dismiss={beforeRestart.dismiss}
            />
          )}
          {room.row && (
            <RoomRow
              people={roomPeople(roomRows, roomFacts, Date.now())}
              covered={identityUi.conversationOpen || decide.isOpen}
              selectedKey={roomKeyAt(selectedSessionIndex)}
              looked={room.lookedAt > 0 && !room.warnings.length && !stoppedSince(sessionStatuses, statusEntries, registered.last.current.names, room.lookedAt)}
              trouble={room.error ?? room.warnings[0] ?? null}
              chosen={multiReplyRows ? (p) => multiReplyRows.has(p.row) : undefined}
              onOpen={openPerson}
              onMenu={openPersonMenu}
              onMinute={refreshLiveReport}
            />
          )}
          {/* `contents` without the panel: this box is then not there at all.
              Always the same element, so the list keeps its scroll position
              when the panel comes and goes. */}
          <div style={sessionPanel.visible ? { display: 'flex', flex: 1, minHeight: 0 } : { display: 'contents' }}>
          {room.active && (
            <SessionRoom
              people={roomPeople(roomRows, roomFacts, Date.now())}
              counted={!!liveReport}
              covered={identityUi.conversationOpen}
              indexOf={(p) => roomIndexes.get(p.key) ?? -1}
              selectedKey={roomKeyAt(selectedSessionIndex)}
              pickedKey={expandedIndex === selectedSessionIndex ? roomKeyAt(expandedIndex) : null}
              lookedAt={room.lookedAt}
              unlooked={stoppedSince(sessionStatuses, statusEntries, registered.last.current.names, room.lookedAt)}
              error={room.error}
              warnings={room.warnings}
              onHover={rowContext.hoverSelectRow}
              onOpen={openPerson}
              onMenu={openPersonMenu}
              onLeave={switchRoom(false)}
              onMinute={refreshLiveReport}
              chosen={multiReplyRows ? (p) => multiReplyRows.has(p.row) : undefined}
            >
              {roomOnDesk}
            </SessionRoom>
          )}
          {!room.active && <div ref={sessionListRef} style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', scrollbarGutter: 'stable', padding: '0 12px 8px', scrollPaddingTop: listViewActive ? LIST_VIEW_HEADER_HEIGHT : undefined }}>
            {/* "Waiting for you" has a line of its own for each account at its limit. */}
            {!waitingView.active && <UsageLine readings={usageReadings} />}
            {/* A list being viewed: its header replaces every other zone. It
                stays in place while the rows scroll, so ticking a row far
                down a long list keeps the open button and its count in view. */}
            {waitingView.active && <WaitingHeader waiting={{ ...waitingView, leave: switchWaiting(waitingView.leave) }} onDecide={() => decide.start()} />}
            {(memoryState.paused.length > 0 || memoryState.problem) && !(sessionLoad.looking && liveOnlyActive) && (
              <div style={{ padding: '1px 10px 5px', borderBottom: `1px solid ${LINE.default}`, fontSize: FONT.sm }}>
                <PausedLines state={memoryState} titleOf={loadTitleOf} />
              </div>
            )}
            {sessionLoad.looking && liveOnlyActive && (
              <LoadHeader
                load={{ ...sessionLoad, order: loadOrder }}
                memory={memoryState}
                titleOf={loadTitleOf}
                onShow={(pid) => {
                  const index = displayedSessions.findIndex((s) => (s.__live || liveBySession[s.sessionId])?.pid === pid);
                  if (index < 0) {
                    flashBanner('That session is not in the list now — clear the search, or unfold its project');
                    return;
                  }
                  keyboardIndexRef.current = index;
                  setSelectedSessionIndex(index);
                  revealRow(index);
                }}
              />
            )}
            {awayView.active && (
              <AwayHeader
                away={{ ...awayView, leave: switchWaiting(awayView.leave) }}
                showWaiting={openWaiting}
                openUrl={(url) => window.electronAPI.openExternal(url)}
              />
            )}
            {listViewActive && viewingList && checklist && (
              <ListViewHeader
                viewingList={viewingList}
                openRenameListPrompt={openRenameListPrompt}
                checklist={checklist}
                liveReport={liveReport}
                openKey={openKey}
                armedOpenKey={armedOpenKey}
                openingList={openingList}
                loopsToRestart={loopsToRestart}
                openListMembers={openListMembers}
                setArmedOpenKey={setArmedOpenKey}
                keepList={keepList}
                closeList={closeList}
                tickAllMembers={tickAllMembers}
                restartLoops={restartLoops}
                setRestartLoops={setRestartLoops}
              />
            )}
            {/* Saved lists zone: one row per list; click to view it. Opens
                even when empty — a chip that does nothing reads as broken. */}
            {!listViewActive && listsExpanded && (
              <SavedListsZone
                manualLists={manualLists}
                openList={openList}
                openRenameListPrompt={openRenameListPrompt}
                confirmDeleteListId={confirmDeleteListId}
                deleteList={deleteList}
                setConfirmDeleteListId={setConfirmDeleteListId}
                autoLists={autoLists}
                autoBackupsExpanded={autoBackupsExpanded}
                setAutoBackupsExpanded={setAutoBackupsExpanded}
              />
            )}
            {/* The header heads the pinned zone, so it shows where the zone
                is, plus in the pinned-only scope (its "only" chip is the way
                out). While searching everywhere the pins are among the
                results, not under it: an empty "Pinned (5)" above project
                groups, or above no result at all, read as a section that had
                lost its rows (QA). */}
            {pinnedRows.length > 0 && !liveOnlyActive && !listViewActive &&
              (!isSearchingSessions || pinnedOnlyActive) && (
              <PinnedHeader
                canGroupPins={canGroupPins}
                togglePinnedCollapsed={togglePinnedCollapsed}
                pinnedCollapsed={pinnedCollapsed}
                isSearchingSessions={isSearchingSessions}
                displayedSessions={displayedSessions}
                pinnedRows={pinnedRows}
                confirmUnpinAll={confirmUnpinAll}
                unpinAll={unpinAll}
                armUnpinAll={armUnpinAll}
                pinnedOnlyActive={pinnedOnlyActive}
                togglePinnedOnly={togglePinnedOnly}
              />
            )}
            {displayedSessions.length === 0 && minorSessions.length === 0 && pinSections.length === 0 ? (
              <div style={{ color: THEME.text.secondary, textAlign: 'center', padding: '20px 0' }}>
                {awayView.active ? awayEmptyMessage(awayView, isSearchingSessions) : waitingView.active ? waitingEmptyMessage(waitingView, isSearchingSessions) : sessionsEmptyMessage({
                  loaded: sessionsLoaded,
                  query: sessionSearchValue,
                  viewingList: listViewActive,
                  liveOnly: liveOnlyActive,
                  liveMeasured: !!liveReport,
                  pinnedOnly: pinnedOnlyActive,
                  fullText: !isFullTextSearch
                    ? null
                    : !fullText?.response || fullText.pending
                      ? { kind: 'pending' }
                      : fullText.response.ok === false
                        ? { kind: fullText.response.reason === 'unavailable' ? 'unavailable' : 'failed' }
                        : { kind: 'done' },
                })}
              </div>
            ) : (<>
              {displayedSessions.map((session, index) => (
                // A synthetic live row is keyed by pid: two processes can
                // share one sessionId (a resumed copy, a /branch parent and
                // child), and duplicate keys leave stale rows on screen.
                <Fragment key={sessionRowKey(session)}>
                {awayShown && headingAt(displayedSessions, index) && <AwayHeading {...headingAt(displayedSessions, index)} />}
                {pinSections
                  .filter((sec) => sec.group !== null && sec.headerIndex === index)
                  .map(renderPinGroupHeader)}
                {pinSections.length > 0 && index === visiblePinnedRows.length && (
                  <div style={{ borderTop: `1px solid ${SURFACE.raised}`, margin: '4px 2px 3px' }} />
                )}
                {projectGroups
                  .filter((g) => g.headerIndex === index)
                  .map(renderProjectGroupHeader)}
                {minorsExpanded &&
                  minorSessions.length > 0 &&
                  index === minorFoldHeaderIndex && (
                  <div
                    role="button"
                    tabIndex={0}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { setMinorsExpanded(false); resetSelection(); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setMinorsExpanded(false);
                        resetSelection();
                      }
                    }}
                    style={MINOR_FOLD_HEADER_STYLE}
                  >
                    ▾ {minorSessions.length} minor sessions {minorFoldSuffix}
                  </div>
                )}
                <SessionRow
                  index={index}
                  session={session}
                  rowContext={rowContext}
                />
                {identityUi.inlineFor(identityTargetOf(session, customTitles, expiredSessions, liveBySession))}
                {quickReply && quickReply.rowKey === sessionRowKey(session) && (quickReplyShownRef.current = true) && (
                  <QuickReply
                    notify={flashBanner}
                    target={{ ...quickReply, title: quickReply.fallbackTitle }}
                    onClose={() => {
                      setQuickReply(null);
                      forceFocusOnInput();
                    }}
                  />
                )}
                </Fragment>
              ))}
              {/* A folded group last in the zone, with no row after it. */}
              {pinSections
                .filter((sec) => sec.group !== null && sec.headerIndex >= displayedSessions.length)
                .map(renderPinGroupHeader)}
              {/* Folded projects with no row after them. */}
              {projectGroups
                .filter((g) => g.headerIndex >= displayedSessions.length)
                .map(renderProjectGroupHeader)}
              {!isSearchingSessions && !minorsExpanded && minorSessions.length > 0 && (
                <div
                  role="button"
                  tabIndex={0}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setMinorsExpanded(true)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setMinorsExpanded(true);
                    }
                  }}
                  style={{ padding: '6px 10px 8px 24px', color: HINT_TEXT_COLOR, fontSize: FONT.md, cursor: 'pointer' }}
                >
                  ▸ {minorSessions.length} minor sessions {minorFoldSuffix}
                </div>
              )}
            </>)}
          </div>}
          {sessionPanel.visible && (
            <SessionPanel
              width={sessionPanel.width}
              onWidth={sessionPanel.setWidth}
              target={identityTargetOf(sessionPanel.row, customTitles, expiredSessions, liveBySession)}
              info={
                sessionPanel.row && {
                  title:
                    customTitles[sessionPanel.row.sessionId] ||
                    sessionPanel.row.__listMember?.title ||
                    sessionPanel.row.firstUserMessage ||
                    sessionPanel.row.projectName ||
                    sessionPanel.row.sessionId,
                  projectName: sessionPanel.row.projectName,
                  accountLabel: isMultiAccountUI
                    ? sessionPanel.row.accountLabel ?? sessionPanel.row.__listMember?.accountLabel
                    : undefined,
                  branch: branches[sessionPanel.row.sessionId] || sessionPanel.row.__listMember?.branch,
                  pr: prLinks[sessionPanel.row.sessionId],
                  prMark: pullMarkOf(prLinks[sessionPanel.row.sessionId]?.prUrl),
                  status: sessionStatuses[sessionPanel.row.sessionId] ?? '',
                  running: !!(sessionPanel.row.isActive || liveBySession[sessionPanel.row.sessionId]),
                  background: backgroundPidOf(sessionPanel.row) !== undefined,
                  lastPrompt: sessionPanel.row.lastUserMessage,
                }
              }
              held={sessionPanel.held}
              covered={identityUi.conversationOpen || decide.isOpen}
              replyRequest={sessionPanel.replyRequest}
              onReplyFocused={sessionPanel.replyFocused}
              onEngaged={sessionPanel.engage}
              focusList={refocusRespectingLayers}
              onOpenFull={(target) => identityUi.runAction('conversation', target)}
              onOpenSession={() => openSessionRow(sessionPanel.row)}
              onHide={sessionPanel.toggle}
              onShowSession={(sessionId) => {
                const index = displayedSessions.findIndex((s) => s.sessionId === sessionId && !s.__liveOrphan);
                if (index < 0) {
                  flashBanner('That session is not in the list now — clear the search or the scope to see it');
                  return;
                }
                keyboardIndexRef.current = index;
                setSelectedSessionIndex(index);
                revealRow(index);
              }}
              onSendTo={sendTo.start}
              undelivered={sessionPanel.undelivered}
              setUndelivered={sessionPanel.setUndelivered}
              scrollerRef={sessionPanel.scrollerRef}
              placeRef={sessionPanel.placeRef}
            />
          )}
          </div>
          {multiReply.active && (
            <MultiReplyBar multi={multiReply} showAccounts={isMultiAccountUI} focusList={refocusRespectingLayers} hide={() => window.electronAPI.hideApp()} />
          )}
          {/* Always-visible fold bar (outside the scroll area) while minors
              are expanded — collapsing never depends on scroll position. */}
          {!isSearchingSessions && minorsExpanded && minorSessions.length > 0 && (
            <div
              role="button"
              tabIndex={0}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { setMinorsExpanded(false); resetSelection(); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setMinorsExpanded(false);
                  resetSelection();
                }
              }}
              style={MINOR_FOLD_BAR_STYLE}
            >
              ▾ {minorSessions.length} minor sessions shown — click to fold
            </div>
          )}
        </div>
      ) : (
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      <ProjectSelect projectSelectContext={projectSelectContext} />
      {launchPicker && (
        <LaunchAccountPicker
          setLaunchPicker={setLaunchPicker}
          setLaunchPickerIndex={setLaunchPickerIndex}
          launchPicker={launchPicker}
          pickLaunchAccount={pickLaunchAccount}
          launchPickerIndex={launchPickerIndex}
        />
      )}
      </div>
      ))}
      {/* Session copy menu + details overlay (top level, like the dialog below). */}
      {identityUi.layer}
      {decide.layer}
      {sendTo.layer}
      {/* Save-list dialog. Top level, outside the mode branches: it is opened
          from the Sessions tab, and a modal nested inside the Projects branch
          never renders there (the first live test found exactly that). */}
      {saveListPrompt && (
        <SaveListDialog
          closeSaveListPrompt={closeSaveListPrompt}
          saveListPrompt={saveListPrompt}
          saveList={saveList}
          setSaveListPrompt={setSaveListPrompt}
          sessionLists={sessionLists}
        />
      )}
      {/* Pin-group picker (⌘G, the row menu) and group rename (item 18).
          Top level for the same reason as the save-list dialog above. */}
      {groupPrompt && (
        <PinGroupDialog
          groupPromptOptions={groupPromptOptions}
          groupPrompt={groupPrompt}
          pinGroupNames={pinGroupNames}
          closeGroupPrompt={closeGroupPrompt}
          submitGroupPrompt={submitGroupPrompt}
          setGroupPrompt={setGroupPrompt}
        />
      )}
    </div>
  );
}

export default SwitcherApp;

// Initialize the app
document.addEventListener('DOMContentLoaded', () => {
  const root = ReactDOM.createRoot(document.getElementById('switcher-root'));
  root.render(
    <>
      <SwitcherApp />
      <TooltipLayer />
    </>,
  );
  moveDots(document, { onlyInFront: true });

  console.log('SwitcherApp rendered');
});
