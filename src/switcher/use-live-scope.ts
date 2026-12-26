/**
 * The live scope: which processes run, and when the list shows only them.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5c). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import {
  openScopeChange,
  readSessionsOpenScope,
  SESSIONS_OPEN_SCOPE_EVENT,
  SessionsOpenScope,
} from '../sessions-open-scope';
import type { LiveReport, SwitcherMode } from './types';

/** What useLiveScope reads from one render of SwitcherApp. */
export interface UseLiveScopeContext {
  liveStats: boolean;
  setLiveReport: Dispatch<SetStateAction<LiveReport | null>>;
  liveOnly: boolean;
  liveOnlyRef: MutableRefObject<boolean>;
  setLiveOnly: Dispatch<SetStateAction<boolean>>;
  setLiveFromSetting: Dispatch<SetStateAction<boolean>>;
  /** A search looks past the live scope now (session-list-view.ts). */
  searchesAll: boolean;
  setViewingListId: Dispatch<SetStateAction<string | null>>;
  resetSelection: () => void;
  viewingListId: string | null;
  viewingListIdRef: MutableRefObject<string | null>;
  mode: SwitcherMode;
  modeRef: MutableRefObject<SwitcherMode>;
}

/** State and one ref, declared before the search filters that read them. */
export const useLiveScopeState = () => {
  // Live scope (issue #94): only running sessions, with process facts. Not
  // persisted — it describes this moment, not a preference.
  const [liveOnly, setLiveOnly] = useState(false);
  const liveOnlyRef = useRef(false);
  // Is the live scope on because the setting turned it on (not the chip)?
  // Then a search looks at every session (session-list-view.ts).
  const [liveFromSetting, setLiveFromSetting] = useState(false);
  // Per-row process figures inside the live scope. Off by default: memory
  // and uptime track message count closely enough that on most rows they
  // are noise (user verdict, second live test); the one number that says
  // whether there is a problem is the total beside the search box, which
  // stays. Persisted — a preference, not a moment.
  const [liveStats, setLiveStats] = useState(() => {
    try {
      return localStorage.getItem('codev-live-stats') === '1';
    } catch {
      return false;
    }
  });
  const [liveReport, setLiveReport] = useState<LiveReport | null>(null);
  return {
    liveOnly,
    setLiveOnly,
    liveOnlyRef,
    liveFromSetting,
    setLiveFromSetting,
    liveStats,
    setLiveStats,
    liveReport,
    setLiveReport,
  };
};

/** Reading the live report, the live chip, and the scope the Sessions tab opens in. */
export const useLiveScope = (ctx: UseLiveScopeContext) => {
  const {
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
  } = ctx;

  // --- Live scope (issue #94) ---
  useEffect(() => {
    try {
      localStorage.setItem('codev-live-stats', liveStats ? '1' : '0');
    } catch {
      // Best effort, same as the pinned toggles.
    }
  }, [liveStats]);
  // Requests overlap (every session refetch starts one, and `ps` can take
  // half a second on a swapping machine); only the newest may land, or an
  // older snapshot would overwrite a newer one. Same pattern as the deep
  // search's deepSearchSeqRef.
  const liveReportSeqRef = useRef(0);
  const refreshLiveReport = async () => {
    const seq = ++liveReportSeqRef.current;
    try {
      // null = "could not look" (a failed ps); keep the last good report.
      const r = await window.electronAPI.getLiveSessions();
      if (seq !== liveReportSeqRef.current) return; // superseded meanwhile
      if (r) setLiveReport(r);
    } catch {
      // Same: never replace a good report with nothing.
    }
  };
  const markFromSetting = (on: boolean) => {
    liveFromSettingRef.current = on;
    setLiveFromSetting(on);
  };
  const toggleLiveOnly = () => {
    // While a search looks past the scope the chip is not on: a click asks
    // for the running sessions only, in this search too.
    const next = searchesAll || !liveOnly;
    liveOnlyRef.current = next;
    markFromSetting(false);
    setLiveOnly(next);
    // Scopes are exclusive: entering one leaves the other.
    if (next) setViewingListId(null);
    resetSelection();
    if (next) refreshLiveReport();
  };
  // Settings → Sessions → "When the window opens, show" (sessions-open-scope.ts):
  // with Running only, each open of the Sessions tab starts in the live scope.
  const sessionsOpenScopeRef = useRef<SessionsOpenScope>(readSessionsOpenScope(window.localStorage));
  // The state above, for the listeners below: they are from the first render.
  const liveFromSettingRef = useRef(false);
  const applyOpenScope = () => {
    const change = openScopeChange({
      setting: sessionsOpenScopeRef.current,
      liveOnly: liveOnlyRef.current,
      liveFromSetting: liveFromSettingRef.current,
      viewingList: viewingListIdRef.current !== null,
    });
    if (!change) {
      // On already, maybe by the chip: from this open on it is the setting's.
      if (sessionsOpenScopeRef.current === 'live' && liveOnlyRef.current) markFromSetting(true);
      return;
    }
    const live = change === 'live';
    liveOnlyRef.current = live;
    markFromSetting(live);
    setLiveOnly(live);
    resetSelection();
    if (live) refreshLiveReport();
  };
  // Entering the tab (a click, Tab, the default tab at start-up).
  useEffect(() => {
    if (mode === 'sessions') applyOpenScope();
  }, [mode]);
  // Leaving a saved list (✕, or the list was deleted) goes back to what an
  // open shows, not to every session. Layout: no frame with the other rows.
  const wasViewingRef = useRef(false);
  useLayoutEffect(() => {
    const left = wasViewingRef.current && viewingListId === null;
    wasViewingRef.current = viewingListId !== null;
    if (left) applyOpenScope();
  }, [viewingListId]);
  useEffect(() => {
    const applyOnSessions = () => {
      if (modeRef.current === 'sessions') applyOpenScope();
    };
    // Main says when the window was asked for (`tellSwitcherOpened`). Not
    // `visibilitychange`: a window behind others is visible all along, and one
    // that was fully covered turns visible on a plain click or ⌘-Tab.
    window.electronAPI.onSwitcherOpened(applyOnSessions);
    const onSetting = (e: Event) => {
      sessionsOpenScopeRef.current = (e as CustomEvent<SessionsOpenScope>).detail === 'live' ? 'live' : 'all';
      applyOnSessions();
    };
    window.addEventListener(SESSIONS_OPEN_SCOPE_EVENT, onSetting);
    return () => window.removeEventListener(SESSIONS_OPEN_SCOPE_EVENT, onSetting);
  }, []);
  return { refreshLiveReport, toggleLiveOnly, liveFromSettingRef };
};
