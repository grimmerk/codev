/**
 * Every listener the switcher registers once, at mount: the window’s keys and
 * clicks, the pushes from main, and the first reads.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 6). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type {
  Dispatch,
  MutableRefObject,
  RefObject,
  SetStateAction,
} from 'react';
import { VSWindow as VSWindowModel } from '@prisma/client';
import { type Holder, holderOf, keyboardGoal } from '../answer-question/keyboard';
import type { PointerPoint } from '../hover-selection';
import { sessionsTurnedIdle } from '../idle-refresh';
import type { IdleSeen } from '../idle-refresh';
import { watchLeftBehind } from '../quote-reply/left-behind';
import type { ListViewSession } from '../session-list-view';
import type { SessionPreviewSettings } from '../session-preview';
import { cycleTab, startTab, toggleTab } from '../tab-order';
import type { SwitcherTab } from '../tab-order';
import { OPTION_KEY } from './constants';
import { hideApp, saveWorkingFolder } from './electron-actions';
import { acceleratorToSymbols } from './format';
import type { SwitcherMode } from './types';

/** What registerSwitcherListeners reads from one render of SwitcherApp. */
export interface RegisterSwitcherListenersContext {
  optionPress: MutableRefObject<boolean>;
  modeRef: MutableRefObject<SwitcherMode>;
  paletteActionsRef: MutableRefObject<{
    open: (query: string) => void;
    close: () => void;
  }>;
  sessionSearchRef: RefObject<HTMLInputElement>;
  layerOwnsKeyboard: () => boolean;
  focusOpenLayer: () => void;
  showProjectsTabRef: MutableRefObject<boolean>;
  setMode: Dispatch<SetStateAction<SwitcherMode>>;
  fetchClaudeSessions: () => Promise<void>;
  refocusRespectingLayers: () => void;
  setIsMultiAccountUI: Dispatch<SetStateAction<boolean>>;
  initialMode: SwitcherTab;
  applyStatuses: (rawStatuses: Record<string, any>) => void;
  idleSeenRef: MutableRefObject<IdleSeen | null>;
  allSessionsRef: MutableRefObject<ListViewSession[]>;
  setAssistantResponses: Dispatch<SetStateAction<Record<string, string>>>;
  setAllSessions: Dispatch<SetStateAction<ListViewSession[]>>;
  setSessions: Dispatch<SetStateAction<ListViewSession[]>>;
  sessionSearchRef2: MutableRefObject<string>;
  applySearchFilter: (allItems: any[], query: string) => any[];
  setQuickSwitcherShortcut: Dispatch<SetStateAction<string>>;
  setCommandPaletteShortcut: Dispatch<SetStateAction<string>>;
  bannerTimeoutRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  setModeBanner: Dispatch<SetStateAction<string | null>>;
  setCurrentAppMode: Dispatch<SetStateAction<string>>;
  paletteOpenRef: MutableRefObject<boolean>;
  fetchRecentProjectRecord: () => Promise<void>;
  fetchWorkingFolderAndUpdate: () => Promise<void>;
  setActiveIDEFolders: Dispatch<SetStateAction<Set<string>>>;
  setMinorsExpanded: Dispatch<SetStateAction<boolean>>;
  clearSessionSearchOnShowRef: MutableRefObject<boolean>;
  /** Tells a visible side panel to keep its session; false when there is none. */
  keepPanelSessionRef: MutableRefObject<() => boolean>;
  setSessionSearchValue: Dispatch<SetStateAction<string>>;
  scheduleDeepSearch: (query: string) => void;
  setSelectedSessionIndex: Dispatch<SetStateAction<number>>;
  setLoopsAsked: Dispatch<SetStateAction<number>>;
  setSessionPreview: Dispatch<SetStateAction<SessionPreviewSettings>>;
  ignoreMouseEnterRef: MutableRefObject<boolean>;
  pointerNowRef: MutableRefObject<PointerPoint | null>;
  pointerAnchorRef: MutableRefObject<PointerPoint | null>;
  setWorkingPathInfoArray: Dispatch<SetStateAction<string[]>>;
  updateWorkingPathUIAndList: (path: string) => Promise<void>;
  setPathInfoArray: Dispatch<SetStateAction<VSWindowModel[]>>;
  setProjectBranches: Dispatch<SetStateAction<Record<string, string>>>;
}

/** Called by the first render’s mount effect only: every value in `ctx` is that render’s, for as long as the window lives. Read what changes through a ref, and set state with an updater. */
export const registerSwitcherListeners = (ctx: RegisterSwitcherListenersContext) => {
  const {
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
  } = ctx;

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
  const unwatchLeftBehind = watchLeftBehind({
    taken: layerOwnsKeyboard,
    toSearch: refocusRespectingLayers,
  });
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
  let panelPressedAt = 0;
  /** Who has the keys, when it is somebody in the side panel (answer-question/keyboard.ts decides what follows). */
  const holderInPanel = (): Holder | null => {
    const at = document.activeElement;
    return at?.closest('[data-session-panel]') ? holderOf(at) : null;
  };
  document.addEventListener(
    'pointerdown',
    (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('[data-session-panel], [data-multi-reply]')) panelPressedAt = Date.now();
    },
    true,
  );
  // Asked for by a key or an icon: what is typed next is a search, even with
  // a half-written reply in the panel (the text stays there).
  window.electronAPI.onSwitcherOpened(() => {
    setTimeout(() => {
      // Text left selected in the panel would do the same: `q`, the first
      // letter of a search, quotes it into the reply box.
      const selection = window.getSelection();
      const selected = !!selection?.toString() && !!selection.anchorNode?.parentElement?.closest('[data-session-panel]');
      if (selected) selection!.removeAllRanges();
      const inPanel = holderInPanel();
      if ((selected || inPanel) && keyboardGoal('panel', inPanel ?? 'nowhere', { what: 'search asked for' }) === 'sessions') refocusRespectingLayers();
    }, 60);
  });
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
        // The side panel shows a session, which this search is not about to
        // change: the selection follows it to its row in the whole list.
        if (!keepPanelSessionRef.current()) setSelectedSessionIndex(-1);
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
      // A reply being written in the side panel goes on where it was, and
      // text selected there to copy stays selected (quote-reply/left-behind.ts:
      // a letter typed then is a search all the same).
      // An empty box keeps the focus only when it was just clicked: left
      // focused from earlier, it would take the next search, and Enter would
      // send that to a session.
      const justClicked = Date.now() - panelPressedAt < 1000;
      const box = document.activeElement?.closest('[data-multi-reply] textarea') as HTMLTextAreaElement | null;
      if (box && (box.value || justClicked)) return;
      if (window.getSelection()?.anchorNode?.parentElement?.closest('[data-session-panel]') && window.getSelection()?.toString()) return;
      const holder = holderInPanel() ?? 'nowhere';
      if (keyboardGoal('panel', holder, { what: 'window came back', asked: false, justClicked }) === 'sessions') refocusRespectingLayers();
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
    unwatchLeftBehind();
  };
};
