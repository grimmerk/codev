/**
 * The state behind the Sessions search box, and the search main runs over
 * every prompt or transcript.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5a). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useEffect, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { ListViewSession } from '../session-list-view';
import { hasFullText, parseQuery } from '../session-search';
import type {
  Enrichment,
  FullTextState,
  LiveReport,
  MarksState,
  SearchHit,
} from './types';

/** What useDeepSearch reads from one render of SwitcherApp. */
export interface UseDeepSearchContext {
  deepSearchTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  deepMatchesRef: MutableRefObject<ListViewSession[]>;
  deepSearchSeqRef: MutableRefObject<number>;
  setSearchSnippets: Dispatch<SetStateAction<Record<string, SearchHit>>>;
  fullTextRef: MutableRefObject<FullTextState | null>;
  setFullText: Dispatch<SetStateAction<FullTextState | null>>;
  searchSnippetsRef: MutableRefObject<Record<string, SearchHit>>;
  sessionSearchRef2: MutableRefObject<string>;
  setDeepSearchRev: Dispatch<SetStateAction<number>>;
  allSessionsRef: MutableRefObject<ListViewSession[]>;
  applyEnrichment: (enrichment: Enrichment) => void;
  searchSnippetsQueryRef: MutableRefObject<string>;
  setAssistantResponses: Dispatch<SetStateAction<Record<string, string>>>;
  setSessions: Dispatch<SetStateAction<ListViewSession[]>>;
  applySearchFilter: (allItems: any[], query: string) => any[];
  deepSearchRev: number;
  customTitles: Record<string, string>;
  branches: Record<string, string>;
  prLinks: Record<string, { prNumber: number; prUrl: string }>;
  recaps: Record<string, { text: string; at: string }>;
  assistantResponses: Record<string, string>;
  terminalApps: Record<string, string>;
  extraPinnedSessions: ListViewSession[];
  extraScopeSessions: ListViewSession[];
  liveReport: LiveReport | null;
  sessionMarks: MarksState;
  sessionStatuses: Record<string, string>;
  searchSnippets: Record<string, SearchHit>;
  sortByMatch: boolean;
}

/** State and refs only. The refs mirror what a timeout or an IPC answer reads. */
export const useSessionSearchState = () => {
  const [sessionSearchValue, setSessionSearchValue] = useState('');

  const [searchSnippets, setSearchSnippets] = useState<Record<string, SearchHit>>({});
  // Mirrored for applySearchFilter (stale-closure trap, see sessionSearchRef2).
  const searchSnippetsRef = useRef<Record<string, SearchHit>>({});
  // `text:` mode (full-text index): a separate result set, best match first.
  const [fullText, setFullText] = useState<FullTextState | null>(null);
  const fullTextRef = useRef<FullTextState | null>(null);
  // The query those snippets answer: while a new query's search is in
  // flight they still belong to the previous one.
  const searchSnippetsQueryRef = useRef('');

  // Issue #146: order results by when the match happened instead of the
  // session's last activity. Off by default — "what was I just working on"
  // is the commoner question, and it wants last activity.
  const [sortByMatch, setSortByMatch] = useState(false);
  const sortByMatchRef = useRef(false);
  // Which of a session's hits the row shows, and whether its context
  // (the prompts before and after) is unfolded.
  const [hitIndex, setHitIndex] = useState<Record<string, number>>({});
  const [expandedHits, setExpandedHits] = useState<Set<string>>(new Set());

  const sessionSearchRef2 = useRef(''); // tracks current search value for use in closures
  const deepSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deepSearchSeqRef = useRef(0);
  // Bumped when a deep-search response lands, so the single filtering site
  // (the refresh effect) reruns with current state instead of a stale closure.
  const [deepSearchRev, setDeepSearchRev] = useState(0);
  const deepMatchesRef = useRef<ListViewSession[]>([]); // latest main-side full-prompt matches
  // Set true when a session is opened; on the next window show, clear the search so
  // returning to Sessions shows the full list. Toggling away without selecting keeps it.
  const clearSessionSearchOnShowRef = useRef(false);
  return {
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
  };
};

/** The debounced search in main, and the effect that filters the rows again when an answer or a late field arrives. */
export const useDeepSearch = (ctx: UseDeepSearchContext) => {
  const {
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
  } = ctx;

  // Debounced main-side search over ALL sessions × ALL user prompts.
  const scheduleDeepSearch = (query: string) => {
    if (deepSearchTimerRef.current) clearTimeout(deepSearchTimerRef.current);
    deepMatchesRef.current = [];
    const seq = ++deepSearchSeqRef.current;
    if (!query.trim()) {
      setSearchSnippets({});
      fullTextRef.current = null;
      setFullText(null);
      return;
    }
    if (hasFullText(parseQuery(query))) {
      // Full-text mode: one index search per pause in typing. The main side
      // kills a search still running when the next arrives, and the sequence
      // check drops any answer that is no longer for the current query.
      setSearchSnippets({});
      searchSnippetsRef.current = {};
      const pending = { query, pending: true, response: fullTextRef.current?.response ?? null };
      fullTextRef.current = pending;
      setFullText(pending);
      deepSearchTimerRef.current = setTimeout(async () => {
        const res = await window.electronAPI.searchTranscripts(query);
        if (seq !== deepSearchSeqRef.current || sessionSearchRef2.current !== query) return;
        if (res && res.ok === false && res.reason === 'cancelled') return;
        const next = { query, pending: false, response: res ?? null };
        fullTextRef.current = next;
        setFullText(next);
        setDeepSearchRev((r) => r + 1);
        if (res?.ok) {
          const loaded = new Set(allSessionsRef.current.map((s: any) => s.sessionId));
          const appended = res.sessions.filter((s: any) => !loaded.has(s.sessionId));
          if (appended.length > 0) {
            window.electronAPI.loadSessionEnrichment(appended).then(applyEnrichment);
          }
        }
      }, 250);
      return;
    }
    if (fullTextRef.current) {
      fullTextRef.current = null;
      setFullText(null);
    }
    deepSearchTimerRef.current = setTimeout(async () => {
      const res = await window.electronAPI.searchClaudeSessions(query);
      // Drop stale responses (query changed while this one was in flight)
      if (seq !== deepSearchSeqRef.current || sessionSearchRef2.current !== query) return;
      deepMatchesRef.current = res?.sessions || [];
      searchSnippetsRef.current = res?.snippets || {};
      searchSnippetsQueryRef.current = query;
      setSearchSnippets(res?.snippets || {});
      // Bump a revision instead of filtering here. This callback was created
      // ~180ms + one IPC round-trip ago and closes over the enrichment maps of
      // THAT render, so filtering now would overwrite fresher results with a
      // stale view. The refresh effect below owns the filtering; it runs from
      // a current render, and this is one of its dependencies.
      setDeepSearchRev((r) => r + 1);
      // Lazy-enrich deep matches that aren't in the loaded list. Bounded by
      // the deep-search result cap (100), same magnitude as the initial load.
      const loaded = new Set(
        allSessionsRef.current.map((s: any) => s.sessionId),
      );
      const appended = deepMatchesRef.current.filter(
        (s: any) => !loaded.has(s.sessionId),
      );
      if (appended.length > 0) {
        window.electronAPI.loadSessionEnrichment(appended).then(applyEnrichment);
        window.electronAPI.loadLastAssistantResponses(appended).then((responses: Record<string, string>) => {
          if (responses && Object.keys(responses).length > 0) {
            setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...responses }));
          }
        });
      }
    }, 180);
  };

  // `sessions` is a materialized filter result, so anything that arrives after
  // the query was typed is invisible to it: the by-id pin fetch, and the
  // title / branch / PR / last-reply enrichment those rows are matched on.
  // Without this, a row that matches only on a late-arriving field stays
  // missing until the next keystroke — and in pinned-only mode that reads as
  // "no pinned session matches" for a pin you can see while browsing.
  useEffect(() => {
    const search = sessionSearchRef2.current;
    if (!search.trim()) return;
    setSessions((prev: any[]) => {
      const next = applySearchFilter(allSessionsRef.current, search);
      // Identical rows in identical order → keep the old array. Some of the
      // deps below are refreshed by polling, and a fresh array every tick
      // would re-render the list for nothing.
      if (
        next.length === prev.length &&
        next.every((s: any, i: number) => s.sessionId === prev[i].sessionId)
      ) {
        return prev;
      }
      return next;
    });
  }, [
    deepSearchRev,
    customTitles,
    branches,
    prLinks,
    recaps,
    assistantResponses,
    terminalApps,
    extraPinnedSessions,
    extraScopeSessions,
    // `is:live` and `is:pinned` read these; a row must (dis)appear when
    // they change, not on the next keystroke. `is:waiting` / `working` /
    // `idle` read the status hook's state.
    liveReport,
    sessionMarks,
    sessionStatuses,
    // Sorting by match time reads the snippets and the toggle.
    searchSnippets,
    sortByMatch,
  ]);
  return { scheduleDeepSearch };
};
