/**
 * Reading the session list: history first, then what runs, VS Code and Claude
 * Desktop rows, titles and replies.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5a). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { LatestGate } from '../latest-gate';
import type { ListViewSession } from '../session-list-view';
import { isTranscriptOnlySession } from './format';
import type { Enrichment } from './types';

/** What createSessionLoader reads from one render of SwitcherApp. */
export interface CreateSessionLoaderContext {
  detectGateRef: MutableRefObject<LatestGate>;
  activeStateRef: MutableRefObject<Record<string, number>>;
  allSessionsRef: MutableRefObject<ListViewSession[]>;
  setAllSessions: Dispatch<SetStateAction<ListViewSession[]>>;
  setSessionsLoaded: Dispatch<SetStateAction<boolean>>;
  sessionSearchRef2: MutableRefObject<string>;
  setSessions: Dispatch<SetStateAction<ListViewSession[]>>;
  applySearchFilter: (allItems: any[], query: string) => any[];
  setAssistantResponses: Dispatch<SetStateAction<Record<string, string>>>;
  setActiveDetectionReady: Dispatch<SetStateAction<boolean>>;
  setTerminalApps: Dispatch<SetStateAction<Record<string, string>>>;
  applyEnrichment: (enrichment: Enrichment) => void;
  refreshLiveReport: () => Promise<void>;
}

/** Made in each render. The listeners registered at mount keep the first render’s copy: it reads the rows and the query through refs, and its search filter is that render’s (the effect of useDeepSearch then filters with current values). */
export const createSessionLoader = (ctx: CreateSessionLoaderContext) => {
  const {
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
  } = ctx;

  const fetchClaudeSessions = async () => {
    // Overlapping refreshes (focus, tab switch) can answer in either order:
    // only the latest one started applies its results (latest-gate.ts). The
    // token is taken before the first await, so it orders refreshes, not
    // whichever reaches detection first.
    const isLatestRefresh = detectGateRef.current.next();
    // Step 1: Show sessions immediately, preserve old active states (SWR via ref)
    const result = await window.electronAPI.getClaudeSessions(100);
    if (!isLatestRefresh()) return;
    const cachedActive = activeStateRef.current;
    const fromHistory = (result || []).map((s: any) => {
      if (s.sessionId in cachedActive) {
        return { ...s, isActive: true, activePid: cachedActive[s.sessionId] };
      }
      return s;
    });
    // VS Code / Claude Desktop rows are not in history.jsonl; they arrive with
    // steps 3 and 5. Keep the previous ones meanwhile, or every refetch drops
    // them and they reappear a moment later, sliding the list under the user.
    // Same for a running CLI session history does not list yet (#149) — while
    // it is still running; once it has a prompt, its history row takes over.
    const historyIds = new Set(fromHistory.map((s: any) => s.sessionId));
    const carried = allSessionsRef.current
      .filter(
        (s: any) =>
          (isTranscriptOnlySession(s) ||
            (s.fromRegistration && s.sessionId in cachedActive)) &&
          !historyIds.has(s.sessionId),
      )
      .map((s: any) => ({
        ...s,
        isActive: s.sessionId in cachedActive,
        activePid: cachedActive[s.sessionId],
      }));
    const newSessions = carried.length
      ? [...fromHistory, ...carried]
          .sort((a: any, b: any) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0))
          .slice(0, 100)
      : fromHistory;
    setAllSessions(newSessions);
    setSessionsLoaded(true);
    allSessionsRef.current = newSessions;
    // Read via ref, not state: this runs from persistent callbacks (window
    // focus, mode toggle) whose closure would hold a stale sessionSearchValue.
    const search = sessionSearchRef2.current;
    setSessions(
      search.trim() ? applySearchFilter(newSessions, search) : newSessions,
    );

    // Step 2: Load last assistant responses for all sessions (first 100)
    window.electronAPI.loadLastAssistantResponses((result || []).slice(0, 100)).then((responses: Record<string, string>) => {
      if (responses && Object.keys(responses).length > 0) {
        setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...responses }));
      }
    });

    // Step 3: Detect active sessions in background (spawns processes)
    window.electronAPI.detectActiveSessions().then((result: any) => {
      // A newer refresh started meanwhile: its answer is the one to keep,
      // even if this one arrives after it.
      if (!isLatestRefresh()) return;
      const activeMap: Record<string, number> = result?.activeMap || {};
      const vscodeSessions: any[] = result?.vscodeSessions || [];
      const entrypointMap: Record<string, string> = result?.entrypoints || {};

      // Save to ref for SWR on next refresh
      activeStateRef.current = activeMap;
      setActiveDetectionReady(true);

      // A row listed from its registration (#149) exists only while this
      // detection still lists it: once the process exits or moves to another
      // id (a /clear, a further /branch) the row goes, not lingers unlit.
      const fromRegistrationIds = new Set(
        vscodeSessions
          .filter((vs: any) => vs.fromRegistration)
          .map((vs: any) => vs.sessionId),
      );
      const updateActive = (list: any[]) => {
        // Mark existing sessions as active/inactive
        const updated = list
          .filter(
            (s: any) =>
              !s.fromRegistration || fromRegistrationIds.has(s.sessionId),
          )
          .map((s: any) => ({
            ...s,
            isActive: s.sessionId in activeMap,
            activePid: activeMap[s.sessionId],
            entrypoint: entrypointMap[s.sessionId] || s.entrypoint,
          }));
        // Merge VS Code / Claude Desktop sessions and CLI sessions history
        // does not list yet; a row carried over from the last fetch is
        // replaced, so its prompts and time are current
        for (const vs of vscodeSessions) {
          const fresh = { ...vs, entrypoint: vs.entrypoint || 'claude-vscode' };
          const at = updated.findIndex((s: any) => s.sessionId === vs.sessionId);
          if (at === -1) updated.push(fresh);
          else if (
            isTranscriptOnlySession(updated[at]) ||
            updated[at].fromRegistration
          ) {
            updated[at] = fresh;
          }
        }
        // Re-sort by lastTimestamp descending
        updated.sort((a: any, b: any) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0));
        return updated;
      };
      setAllSessions((prev: any[]) => { const r = updateActive(prev); allSessionsRef.current = r; return r; });
      setSessions((prev: any[]) => {
        const updated = updateActive(prev);
        const search = sessionSearchRef2.current;
        return search.trim() ? applySearchFilter(updated, search) : updated;
      });

      if (Object.keys(activeMap).length > 0) {
        // Detect terminal apps for active sessions (pass entrypoints to skip process tree walk for VS Code)
        window.electronAPI.detectTerminalApps(activeMap, entrypointMap).then((apps: Record<string, string>) => {
          if (!isLatestRefresh()) return;
          if (apps && Object.keys(apps).length > 0) {
            setTerminalApps((prev: Record<string, string>) => ({ ...prev, ...apps }));
          }
        });
      }

      // Load enrichment (ai-title, branch, PR) for active VS Code sessions
      const allVSCode = [...vscodeSessions]; // collect for combined enrichment with closed
      if (vscodeSessions.length > 0) {
        // Use pre-loaded assistant responses (already read from tail in detectActiveSessions)
        const preloaded: Record<string, string> = {};
        for (const vs of vscodeSessions) {
          if (vs.lastAssistantMessage) preloaded[vs.sessionId] = vs.lastAssistantMessage;
        }
        if (Object.keys(preloaded).length > 0) {
          setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...preloaded }));
        }
      }

      // Step 5: Scan closed VS Code sessions (reuse activeMap from Step 3, no duplicate call)
      const activeIds = Object.keys(activeMap);
      window.electronAPI.scanClosedVSCodeSessions(activeIds).then((closedVS: any[]) => {
        if (!isLatestRefresh()) return;
        if (closedVS && closedVS.length > 0) {
          // Merge closed VS Code sessions, deduplicate, sort, cap at 100
          const mergeAndCap = (prev: any[]) => {
            // A closed row carried over from the last fetch is replaced by
            // the scan's fresh copy; history rows keep priority.
            const closedById = new Map(closedVS.map((s: any) => [s.sessionId, s]));
            const kept = prev.map((s: any) =>
              isTranscriptOnlySession(s) && !s.isActive && closedById.has(s.sessionId)
                ? closedById.get(s.sessionId)
                : s,
            );
            const existingIds = new Set(kept.map((s: any) => s.sessionId));
            const newSessions = closedVS.filter((s: any) => !existingIds.has(s.sessionId));
            const merged = [...kept, ...newSessions];
            merged.sort((a: any, b: any) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0));
            return merged.slice(0, 100);
          };
          setAllSessions((prev: any[]) => { const r = mergeAndCap(prev); allSessionsRef.current = r; return r; });
          setSessions((prev: any[]) => {
            const merged = mergeAndCap(prev);
            const search = sessionSearchRef2.current;
            return search.trim() ? applySearchFilter(merged, search) : merged;
          });
          allVSCode.push(...closedVS);
          // Use pre-loaded assistant responses from closed sessions
          const preloaded: Record<string, string> = {};
          for (const vs of closedVS) {
            if (vs.lastAssistantMessage) preloaded[vs.sessionId] = vs.lastAssistantMessage;
          }
          if (Object.keys(preloaded).length > 0) {
            setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...preloaded }));
          }
        }
        // Load enrichment for ALL VS Code sessions (active + closed) in one call
        if (allVSCode.length > 0) {
          window.electronAPI.loadSessionEnrichment(allVSCode).then(applyEnrichment);
        }
      });
    });

    // Step 4: Load custom titles + branches in background
    if (result && result.length > 0) {
      window.electronAPI.loadSessionEnrichment(result.slice(0, 100)).then(applyEnrichment);
    }
    // The live report describes processes, which change independently of
    // history.jsonl. Refresh it with EVERY session refetch, not only in the
    // live scope: rows resolve their running pid from the report (it beats
    // the cached detection map), so a report older than the map would hand a
    // click a dead pid. One `ps` per popup open — as `detectTerminalApps` on
    // the same trigger now is (it used to spawn a few hundred).
    refreshLiveReport();
  };
  return { fetchClaudeSessions };
};
