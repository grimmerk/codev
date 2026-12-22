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
import { IdleSeen, sessionsTurnedIdle } from './idle-refresh';
import type { LiveRowInfo } from './session-list-view';
import {
  buildSessionListView,
  ListViewSession,
  mergeSessionsById,
} from './session-list-view';
import {
  hasFullText,
  effectiveStatus,
  highlightNeedles,
  parseQuery,
  truncateMiddle,
  windowAroundMatch,
} from './session-search';
import {
  DEFAULT_SESSION_PREVIEW,
  SessionPreviewSettings,
} from './session-preview';
import { buildProjectOptions, liveCountsByProject, ProjectOption } from './project-rows';
import TerminalTab from './terminal-tab';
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
  cycleTab,
  readShowProjectsTab,
  SHOW_PROJECTS_TAB_EVENT,
  startTab,
  toggleTab,
} from './tab-order';
import { ACCENT, buttonStyle, FONT, HINT_TEXT_COLOR, RADIUS, SURFACE } from './ui-tokens';
import {
  terminalBadgeOf,
  terminalsDiffer,
} from './terminal-badge';
import { sessionsEmptyMessage } from './sessions-empty-state';
import { CommandPalette } from './command-palette-ui';
import { selectionAfterReset } from './reply-sender';
import { QuickReply } from './reply-sender-ui';
import { createLatestGate } from './latest-gate';
import { normalizeDefaultTab } from './default-tab';
import {
  SettingsSection,
} from './commands';
import {
  BY_PROJECT_KEY,
  OPTION_KEY,
} from './switcher/constants';
import {
  deleteVSCodeBasedIDESqliteRecord,
  fetchVSCodeBasedIDESqlite,
  fetchWorkingFolder,
  hideApp,
  saveWorkingFolder,
  searchWorkingFolder,
} from './switcher/electron-actions';
import {
  acceleratorToSymbols,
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
import { useLiveScopeState, useLiveScope } from './switcher/use-live-scope';
import {
  useSessionListsState,
  useSessionLists,
  useSessionListsSync,
} from './switcher/use-session-lists';
import { useListChecklist } from './switcher/use-list-checklist';
import {
  useRowSelection,
  useWaitingReanchor,
} from './switcher/use-row-selection';
import { createRowActions } from './switcher/row-actions';
import { useCommandPalette } from './switcher/use-command-palette';
import { useKeyboardLayers } from './switcher/use-keyboard-layers';
import {
  buildCommandState,
  createCommandActions,
} from './switcher/command-context';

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
  const flashBanner = useCallback((msg: string) => {
    if (bannerTimeoutRef.current) clearTimeout(bannerTimeoutRef.current);
    setModeBanner(msg);
    bannerTimeoutRef.current = setTimeout(() => setModeBanner(null), 3000);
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
  // "Branched from" in the details (#142 C1) selects the parent's row.
  const showSessionRef = useRef<(sessionId: string) => boolean>(() => false);
  const identityUi = useSessionIdentityUi({
    notify: flashBanner,
    restoreFocus: forceFocusOnInput,
    extraItems: (target) => [
      ...quickReplyMenuItemsRef.current(target),
      ...pinGroupMenuItemsRef.current(target),
      ...terminalGoneMenuItemsRef.current(target),
      ...backgroundMenuItemsRef.current(target),
    ],
    showSession: (sessionId) => showSessionRef.current(sessionId),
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
  const { liveSessionIds, terminalGoneIds, isRunning, applySearchFilter } =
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
  // Waiting for you: the status hook says needs-attention and the session's
  // terminal is still there (a terminal-gone session's dot is grey, and
  // nobody can answer it). One rule for the chip, the live-scope order and
  // compact rows.
  const isWaitingId = (id: string) =>
    effectiveStatus(sessionStatuses[id], terminalGoneIds().has(id)) === 'needs-attention';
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
  // A live session older than the loaded window is only in the by-id fetch;
  // widen the browse list so the live scope can see it (search widens its
  // own candidates the same way).
  const scopedSessions =
    liveOnly && !viewingList && !isSearchingSessions
      ? mergeSessionsById(sessions, extraScopeSessions)
      : sessions;
  // Which rows appear, in which group, in which order — one pure function so
  // the browse-state matrix (search x scopes x grouped) is testable without
  // running the app. See src/session-list-view.ts.
  const {
    pinnedRows,
    visiblePinnedRows,
    pinSections,
    minorSessions,
    displayedSessions,
    minorFoldHeaderIndex,
    hiddenMinorCount,
    pinnedOnlyActive,
    liveOnlyActive,
    listViewActive,
    canGroupPins,
    projectGroups,
    listedCount,
    foldedCount,
  } = buildSessionListView({
    sessions: scopedSessions,
    allSessions,
    extraPinnedSessions,
    pins: sessionMarks.pins,
    hidden: sessionMarks.hidden,
    activePids: activeStateRef.current,
    hasCustomTitle: (id: string) => !!customTitles[id],
    hasPrLink: (id: string) => !!prLinks[id],
    isSearching: isSearchingSessions,
    pinnedOnly,
    pinnedCollapsed,
    minorsExpanded,
    activeDetectionReady,
    liveOnly,
    isWaiting: (id: string) => isWaitingId(id),
    liveBySession,
    liveOrphans,
    collapsedPinGroups,
    viewingList,
    extraListSessions: extraScopeSessions,
    groupByProject,
    collapsedProjects,
  });
  const {
    checklist,
    loopsToRestart,
    openKey,
    toggleMemberTick,
    tickAllMembers,
  } = useListChecklist({
    displayedSessions,
    listViewActive,
    viewingList,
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
  const liveCount = liveReport
    ? liveReport.live.length
    : Object.keys(activeStateRef.current).length;
  // Running sessions waiting for you (a permission prompt, a question): the
  // one state that asks for action, so it gets its own chip in the search
  // row whenever it is not zero. Clicking it searches `is:waiting`.
  const waitingIds = [...liveSessionIds()].filter(isWaitingId).sort();
  const waitingCount = waitingIds.length;
  const waitingKey = waitingIds.join(',');
  // The chip's own set: a compact row opens for exactly the sessions the
  // `N waiting` chip counts (the live report), not the detection cache.
  const waitingIdSet = new Set(waitingIds);
  useWaitingReanchor({
    suppressHoverSelection,
    displayedSessions,
    selectedSessionIndex,
    keyboardIndexRef,
    setSelectedSessionIndex,
    waitingKey,
  });
  // Width the in-box chips need (see the search box): `by match` while
  // searching, `save list…` while a scope or a search is on.
  const searchBoxPadRight =
    12 +
    (isSearchingSessions ? 70 : 0) +
    ((liveOnlyActive || pinnedOnlyActive || isSearchingSessions) && !listViewActive ? 74 : 0);
  const previewOpenFor = (session: any, index: number) =>
    showsPreviewLines({
      density: rowDensity,
      keyboardSelected: index === expandedIndex,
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
        return sum + (live?.rssKb ?? 0);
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
      setViewingListId,
      resetSelection,
      viewingListIdRef,
      mode,
      modeRef,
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

  const { fetchClaudeSessions } = createSessionLoader({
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

  const fetchWorkingFolderAndUpdate = async () => {
    const user = await fetchWorkingFolder();
    updateWorkingPathUIAndList(user.workingFolder);
  };

  useEffect(() => {
    if (loadTimes > 0) {
      return;
    }
    loadTimes += 1;

    function handleKeyDown(e: any) {
      // 93: cmd. 18:option
      if (e.keyCode === OPTION_KEY) {
        optionPress.current = true;
      }
      // ⌘K: the command palette. Only from the search box (or nothing
      // focused) — a reply box, a dialog or Settings keeps its own keys —
      // and never on the Term tab, where ⌘K clears the terminal.
      if (
        e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
        (e.key === 'k' || e.key === 'K') &&
        modeRef.current !== 'terminal'
      ) {
        const t = e.target as HTMLElement | null;
        if (t?.closest?.('[data-command-palette]')) {
          e.preventDefault();
          paletteActionsRef.current.close();
          return;
        }
        const inSearchBox =
          !t || t === document.body || t === sessionSearchRef.current ||
          !!t.closest?.('.codev-select__control');
        if (inSearchBox && !layerOwnsKeyboard()) {
          e.preventDefault();
          paletteActionsRef.current.open('');
          return;
        }
      }
      // Tab switching below never happens under an open layer: a layer that
      // has lost focus (a click on its background leaves it on <body>) still
      // owns the keys. Tab from there goes back into the layer rather than
      // walking the list hidden under it; inside a panel (Settings) it walks
      // that panel as usual.
      if (layerOwnsKeyboard()) {
        const t = e.target as HTMLElement | null;
        if (e.key === 'Tab' && !t?.closest?.('[data-settings-panel], [data-command-palette]')) {
          e.preventDefault();
          focusOpenLayer();
        }
        return;
      }
      // Tab (without modifiers) to toggle between Projects and Sessions
      // - Switching to sessions: refetch sessions (projects rely on window-focus refresh)
      // - Switching to projects: no refetch (projects already refreshed on window focus)
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && modeRef.current !== 'terminal') {
        e.preventDefault();
        const newMode = toggleTab(modeRef.current, showProjectsTabRef.current);
        if (!newMode) return;
        modeRef.current = newMode;
        setMode(newMode);
        if (newMode === 'sessions') {
          fetchClaudeSessions();
        }
      }
      // Ctrl+Tab or Cmd+] to cycle forward, Cmd+[ to cycle backward
      const isCycleForward = (e.ctrlKey && !e.metaKey && e.key === 'Tab') || (e.metaKey && !e.ctrlKey && e.key === ']');
      const isCycleBackward = e.metaKey && !e.ctrlKey && e.key === '[';
      if (isCycleForward || isCycleBackward) {
        e.preventDefault();
        const newMode = cycleTab(modeRef.current, isCycleForward ? 1 : -1, showProjectsTabRef.current);
        modeRef.current = newMode;
        setMode(newMode);
        if (newMode === 'sessions') fetchClaudeSessions();
      }
      // Cmd+1/2/3 to jump to specific tab
      if (e.metaKey && !e.ctrlKey && !e.altKey) {
        const tabMap: Record<string, SwitcherMode> = { '1': 'projects', '2': 'sessions', '3': 'terminal' };
        if (tabMap[e.key]) {
          e.preventDefault();
          const newMode = tabMap[e.key];
          modeRef.current = newMode;
          setMode(newMode);
          if (newMode === 'sessions') fetchClaudeSessions();
        }
      }
    }
    function handleKeyUp(e: any) {
      if (e.keyCode === OPTION_KEY) {
        optionPress.current = false;
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);
    document.addEventListener('click', (e) => {
      // Don't steal focus from Settings panel interactions (dropdowns, buttons, etc.)
      const target = e.target as HTMLElement;
      if (target.closest('[data-settings-panel]')) return;
      refocusRespectingLayers();
    });

    window.electronAPI.onSwitchToTerminal(() => {
      modeRef.current = 'terminal';
      setMode('terminal');
    });

    // The Quick Switcher is being shown. Only the Term tab is left behind — a
    // window parked on Projects or Sessions keeps its place, so this is not a
    // "reset to the default every time". If the default IS terminal, staying put
    // falls out of the same branch.
    window.electronAPI.onQuickSwitcherLeaveTerminal((_e: unknown, target: unknown) => {
      if (modeRef.current !== 'terminal') return;
      // Anything that is not a switcher tab — 'terminal' itself, or a value an
      // older settings file could hold — means stay put rather than guess.
      if (target !== 'projects' && target !== 'sessions') return;
      const tab = startTab(target, showProjectsTabRef.current);
      modeRef.current = tab;
      setMode(tab);
      // No fetch here: main sends this before showing/focusing the window, and
      // the focus handler that follows refreshes Sessions once on its own.
    });

    // Account count decides whether the ⌥⌘+Enter picker hint is shown.
    // Re-checked when the embedded Settings popup mutates accounts (same-window
    // CustomEvent) and on window focus (covers CLI-side changes) — no restart
    // needed for the hint to switch.
    const refreshMultiAccountHint = () => {
      window.electronAPI
        .getAccounts()
        .then((r) => {
          if (r.ok) setIsMultiAccountUI(((r.accounts || []) as unknown[]).length > 1);
        })
        .catch(() => {});
    };
    refreshMultiAccountHint();
    window.addEventListener('codev-accounts-changed', refreshMultiAccountHint);
    window.addEventListener('focus', refreshMultiAccountHint);

    // If initial mode is sessions (from URL hash), fetch sessions immediately
    if (initialMode === 'sessions') {
      fetchClaudeSessions();
    }

    // Session status updates from hooks (fs.watch)
    window.electronAPI.getSessionStatuses().then((rawStatuses: Record<string, any>) => {
      if (!rawStatuses) return;
      applyStatuses(rawStatuses);
      // The baseline, unless a push already set one.
      if (idleSeenRef.current === null) {
        idleSeenRef.current = sessionsTurnedIdle(null, rawStatuses).seen;
      }
    });
    window.electronAPI.onSessionStatusesUpdated((_event: any, rawStatuses: Record<string, any>) => {
      applyStatuses(rawStatuses);

      // Refresh the preview (last prompt, last reply, position) of a session
      // whose turn just ENDED — its idle timestamp moved — not of every idle
      // session in the push: that stamped them all "just now" and reshuffled
      // the list after every start.
      const currentSessions = allSessionsRef.current;
      const sessionsToRefresh: any[] = [];
      const { turned, seen } = sessionsTurnedIdle(idleSeenRef.current, rawStatuses);
      idleSeenRef.current = seen;
      for (const id of turned) {
        const s = currentSessions.find((s: any) => s.sessionId === id);
        if (s?.project) sessionsToRefresh.push(s);
      }
      if (sessionsToRefresh.length > 0) {
        // Small delay to ensure JSONL is fully flushed after Stop hook
        setTimeout(() => {
          window.electronAPI.refreshSessionPreview(sessionsToRefresh).then((previews: Record<string, any>) => {
            if (!previews || Object.keys(previews).length === 0) return;
            // Update assistant responses
            const newAssistant: Record<string, string> = {};
            for (const [id, p] of Object.entries(previews)) {
              if (p.lastAssistantMessage) newAssistant[id] = p.lastAssistantMessage;
            }
            if (Object.keys(newAssistant).length > 0) {
              setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...newAssistant }));
            }
            // Update last user message + timestamp + re-sort
            const refreshedIds = new Set(Object.keys(previews));
            const updateSessions = (list: any[]) => {
              const updated = list.map((s: any) => {
                if (!refreshedIds.has(s.sessionId)) return s;
                const p = previews[s.sessionId];
                // The transcript's own last time (else the Stop hook's);
                // never earlier than what the row already had.
                const idleAt = (seen[s.sessionId] || 0) * 1000;
                return {
                  ...s,
                  lastUserMessage: p.lastUserMessage || s.lastUserMessage,
                  lastTimestamp: Math.max(s.lastTimestamp || 0, p.lastTimestamp || idleAt),
                };
              });
              updated.sort((a: any, b: any) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0));
              return updated;
            };
            setAllSessions((prev: any[]) => { const r = updateSessions(prev); allSessionsRef.current = r; return r; });
            setSessions((prev: any[]) => {
              const updated = updateSessions(prev);
              const search = sessionSearchRef2.current;
              // applySearchFilter, not filterSessionsLocally: the list being
              // re-filtered here already contains deep-search hits, which
              // matched on middle prompts that the local filter's haystack
              // does not contain — running the local filter alone drops every
              // prompt-only match the moment a closed-VS-Code scan lands.
              return search.trim() ? applySearchFilter(updated, search) : updated;
            });
          });
        }, 300);
      }
    });

    // Load shortcut for display
    window.electronAPI.getShortcuts().then((s: any) => {
      if (s?.quickSwitcher) {
        const display = acceleratorToSymbols(s.quickSwitcher);
        setQuickSwitcherShortcut(display);
        shortcutDisplay = display;
      }
      if (s?.commandPalette) setCommandPaletteShortcut(acceleratorToSymbols(s.commandPalette));
    });

    const showBanner = (msg: string, durationMs = 5000) => {
      if (bannerTimeoutRef.current) clearTimeout(bannerTimeoutRef.current);
      setModeBanner(msg);
      bannerTimeoutRef.current = setTimeout(() => setModeBanner(null), durationMs);
    };

    // A switch or launch whose terminal script was killed by its timeout: say so.
    window.electronAPI.onSwitchNotice((_event: any, message: string) => {
      if (typeof message === 'string' && message) showBanner(message, 8000);
    });

    // Listen for app mode changes to enable/disable drag
    let shortcutDisplay = ''; // will be set by getShortcuts
    window.electronAPI.getAppMode().then((mode: string) => {
      const m = mode || 'normal';
      setCurrentAppMode(m);
      if (m === 'normal') {
        // Only show the startup banner once (first launch)
        window.electronAPI.getBannerSeen().then((seen: boolean) => {
          if (!seen) {
            showBanner('Normal App mode — drag to reposition. Switch to Menu Bar mode in Settings.', 6000);
            window.electronAPI.setBannerSeen();
          }
        });
      }
    });
    window.electronAPI.onShortcutsUpdated((_event: any, s: any) => {
      if (s?.quickSwitcher) {
        shortcutDisplay = acceleratorToSymbols(s.quickSwitcher);
        setQuickSwitcherShortcut(shortcutDisplay);
      }
      if (s?.commandPalette) setCommandPaletteShortcut(acceleratorToSymbols(s.commandPalette));
    });
    window.electronAPI.onAppModeChanged((_event: any, mode: string) => {
      setCurrentAppMode(mode);
      const key = shortcutDisplay || '⌃⌘R';
      if (mode === 'normal') {
        showBanner('Switched to Normal App mode — window stays visible and is draggable.');
      } else {
        showBanner(`Switched to Menu Bar mode — window auto-hides. Use ${key} to toggle.`);
      }
    });

    // ⌃⌘K (global): open the palette; pressed again while it is open and the
    // window is in front, hide the window, as ⌃⌘R does.
    window.electronAPI.onCommandPaletteShortcut((_e: unknown, payload: any) => {
      if (payload?.toggle && paletteOpenRef.current) {
        paletteActionsRef.current.close();
        hideApp();
        return;
      }
      // A dialog, the conversation or Settings is open: the window comes
      // forward with it as it was, and the palette does not open over it.
      if (layerOwnsKeyboard()) {
        setTimeout(focusOpenLayer, 50);
        return;
      }
      if (modeRef.current === 'terminal') {
        const target: SwitcherMode = startTab(
          payload?.defaultTab === 'projects' ? 'projects' : 'sessions',
          showProjectsTabRef.current,
        );
        modeRef.current = target;
        setMode(target);
        if (target === 'sessions') fetchClaudeSessions();
      }
      paletteActionsRef.current.open('');
    });
    // The palette is a moment's tool: leaving the window (or hiding it)
    // closes it, so the next ⌃⌘R shows the search box, as VS Code's does.
    window.addEventListener('blur', (e) => {
      if (e.target === window && paletteOpenRef.current) paletteActionsRef.current.close();
    });

    window.electronAPI.onCheckTerminalAndHide(() => {
      if (modeRef.current === 'terminal') {
        window.electronAPI.hideApp();
      } else {
        modeRef.current = 'terminal';
        setMode('terminal');
      }
    });

    // Data refresh on window focus:
    // - Projects: always refetch (complements tab-switch which doesn't refetch projects)
    // - Sessions: only refetch if sessions tab is active (tab-switch already fetches on entry)
    window.electronAPI.onFocusWindow((_event: any) => {
      if (modeRef.current !== 'terminal') {
        fetchRecentProjectRecord();
        fetchWorkingFolderAndUpdate();
        window.electronAPI.detectActiveIDEProjects().then((folders: string[]) => {
          setActiveIDEFolders(new Set(folders));
        });
      }
      if (modeRef.current === 'sessions') {
        // Each fresh popup show starts with minor sessions folded again.
        setMinorsExpanded(false);
        // If a session was just opened, reset the search before refetching so the
        // full list shows on return (keyword is kept when merely toggling away).
        if (clearSessionSearchOnShowRef.current) {
          clearSessionSearchOnShowRef.current = false;
          setSessionSearchValue('');
          sessionSearchRef2.current = '';
          scheduleDeepSearch('');
          setSelectedSessionIndex(-1);
          // Drop the stale filtered list immediately so the empty input and the
          // visible list agree before fetchClaudeSessions() resolves.
          setSessions(allSessionsRef.current);
          // The search is cleared here; a scope (a saved list, the live
          // view) deliberately is NOT. A query is a way of finding one
          // session, but a scope is a place to work through several —
          // resume one, come back, resume the next — and being dropped out
          // of it on every return was the complaint. Its header / chip keeps
          // it visible, and ✕ / the chip leave it.
        }
        fetchClaudeSessions();
        setLoopsAsked((n) => n + 1);
      }
      // Refresh session statuses on window focus
      window.electronAPI.getSessionStatuses().then((rawStatuses: Record<string, any>) => {
        if (!rawStatuses) return;
        applyStatuses(rawStatuses);
      });
      // Refresh the Session Preview settings
      window.electronAPI.getSessionPreview().then((preview) => {
        if (preview) setSessionPreview(preview);
      });
      // Ignore mouse hover briefly to prevent selected item jumping to mouse position
      ignoreMouseEnterRef.current = true;
      setTimeout(() => { ignoreMouseEnterRef.current = false; }, 300);
      // The pointer moved anywhere while the window was hidden: until the
      // next mousemove, where it is now is unknown, and nothing it rests on
      // is a hover (src/hover-selection.ts).
      pointerNowRef.current = null;
      pointerAnchorRef.current = null;
      // Re-focus search input so arrow keys work (not captured by scroll container)
      // — or back into an open layer, which owns the keys (layerOwnsKeyboard).
      setTimeout(() => {
        if (modeRef.current === 'terminal' && !layerOwnsKeyboard()) return;
        refocusRespectingLayers();
      }, 50);
    });

    window.electronAPI.onWorkingFolderIterated(
      async (_event: any, paths: string[]) => {
        setWorkingPathInfoArray(paths);
      },
    );

    window.electronAPI.onXWinNotFound((_event: any) => {
      /** currently the popup message is done by electron native UI */
    });

    window.electronAPI.onFolderSelected(
      async (_event: any, folderPath: string) => {
        if (!folderPath) {
          return;
        }

        const resp = await saveWorkingFolder(folderPath);
        if (resp?.status === 'ok') {
          updateWorkingPathUIAndList(folderPath);
        } else {
          /**
           * roll back to old path
           * NOTE: show some alert
           */
          window.electronAPI.popupAlert('failed to save');
        }
      },
    );

    window.electronAPI.onVSCodeBasedSqliteRead(
      async (_event: any, recentProject: VSWindowModel[]) => {
        setPathInfoArray(recentProject);
        // Load git branches in background (SWR pattern - don't block rendering)
        const paths = recentProject.map((p) => p.path);
        if (paths.length > 0) {
          window.electronAPI.loadProjectBranches(paths).then((branches: Record<string, string>) => {
            if (branches && Object.keys(branches).length > 0) {
              setProjectBranches(branches);
            }
          });
          window.electronAPI.detectActiveIDEProjects().then((folders: string[]) => {
            setActiveIDEFolders(new Set(folders));
          });
        }
      },
    );
    window.electronAPI.onVSCodeBasedSqliteRecordDeleted(
      async (_event: any) => {
        fetchRecentProjectRecord();
      },
    );

    /** pros: query one time in early stage
     * cons: it may need to retry when it is starting
     * also onFocusWindow will be triggered when the 1st time cmd +ctrl +r is used
     * redundant
     */
    /** onFocusWindow will trigger it, buf if we use cmd + w to close it,
     * then we must call it here, onFocusWindow will not be triggered in that case
     */
    fetchRecentProjectRecord();
    fetchWorkingFolderAndUpdate();

    // Load default switcher mode
    window.electronAPI.getDefaultSwitcherMode().then((defaultMode: string) => {
      if (defaultMode === 'sessions') {
        // The first paint usually opened on Sessions already (`#mode=`, now
        // the fallback too) and fetched them: load once, not twice.
        const alreadyLoading = initialMode === 'sessions';
        modeRef.current = 'sessions';
        setMode('sessions');
        if (!alreadyLoading) fetchClaudeSessions();
      } else if (defaultMode === 'terminal') {
        modeRef.current = 'terminal';
        setMode('terminal');
      } else if (
        defaultMode === 'projects' &&
        modeRef.current !== 'projects' &&
        showProjectsTabRef.current
      ) {
        // Projects is no longer the fallback a page without a #mode= opens on.
        // A hidden Projects tab is never opened (startTab, tab-order.ts).
        modeRef.current = 'projects';
        setMode('projects');
      }
    });

    // Don't forget to clean up
    return function cleanup() {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
    };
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
  const { openSessionRow, openSessionRowModified, openSessionRowByClick } =
    createRowActions({
      terminalGoneMenuItemsRef,
      liveReport,
      customTitles,
      flashBanner,
      refreshLiveReport,
      fetchClaudeSessions,
      quickReplyMenuItemsRef,
      setQuickReply,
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
  const { layerOwnsKeyboard, focusOpenLayer, refocusRespectingLayers } =
    useKeyboardLayers({
      identityUi,
      groupPrompt,
      saveListPrompt,
      launchPicker,
      settingsOpen,
      paletteOpenRef,
      paletteInputRef,
      forceFocusOnInput,
      mode,
      closePalette,
    });

  const { paletteSession, commandState } = buildCommandState({
    mode,
    selectedSessionIndex,
    displayedSessions,
    customTitles,
    sessionMarks,
    expiredSessions,
    backgroundPidOf,
    liveOnlyActive,
    pinnedOnlyActive,
    isSearchingSessions,
    listViewActive,
    pinnedOnly,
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
    toggleLiveOnly,
    togglePinnedOnly,
    sessionSearchRef2,
    setSessionSearchText,
    flashBanner,
    setSearchHelpOpen,
  });

  const rowContext: SessionRowContext = {
    identityUi,
    customTitles,
    expiredSessions,
    liveBySession,
    openSessionRowModified,
    openSessionRowByClick,
    selectedSessionIndex,
    hoverSelectRow,
    checklist,
    toggleMemberTick,
    isFullTextSearch,
    fullTextMatches,
    expandedIndex,
    parsedSearch,
    jumpableMatches,
    statusEntries,
    sessionStatuses,
    sessionMarks,
    hiddenSet,
    searchHighlightWords,
    fitToRow,
    liveTitleDupes,
    branches,
    togglePin,
    toggleHide,
    backgroundPidOf,
    stoppedLoops,
    archivedSessions,
    liveOnlyActive,
    liveStats,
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
    rowDensity,
  };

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
    checklist,
    toggleMemberTick,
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
        <TerminalTab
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
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '10px 15px 0' }}>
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
              groupByProject={groupByProject}
              toggleGroupByProject={toggleGroupByProject}
              liveOnlyActive={liveOnlyActive}
              liveReport={liveReport}
              memorySummary={memorySummary}
              staleCount={staleCount}
              toggleLiveOnly={toggleLiveOnly}
              liveCount={liveCount}
              waitingCount={waitingCount}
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
          <div ref={sessionListRef} style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', scrollbarGutter: 'stable', padding: '0 12px 8px', scrollPaddingTop: listViewActive ? LIST_VIEW_HEADER_HEIGHT : undefined }}>
            {/* A list being viewed: its header replaces every other zone. It
                stays in place while the rows scroll, so ticking a row far
                down a long list keeps the open button and its count in view. */}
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
                {sessionsEmptyMessage({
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
          </div>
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

  console.log('SwitcherApp rendered');
});
