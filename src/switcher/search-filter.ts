/**
 * The Sessions search: which rows a query keeps, and in which order.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-phase2.ts (docs/refactor-split-plan.md,
 * phase 2). The statements inside the function are unchanged; they read
 * what they used to close over from `ctx`, which the component builds from
 * the same render.
 */
import type { MutableRefObject } from 'react';
import { groupKeyOf } from '../pin-groups';
import {
  compileQuery,
  effectiveStatus,
  hasFullText,
  isEmptyQuery,
  matchedInTitle,
  parseQuery,
  rendererOnlyQuery,
  sessionRepos,
  titleMatchesFirst,
} from '../session-search';
import { ListViewSession, mergeSessionsById } from '../session-list-view';
import type { SessionList, SessionListMember } from '../session-lists';
import type { FullTextState, LiveReport, SearchHit } from './types';

/** What the search filters read from SwitcherApp: state values of one render, and its refs. */
export interface SearchFilterContext {
  customTitles: Record<string, string>;
  branches: Record<string, string>;
  prLinks: Record<string, { prNumber: number; prUrl: string }>;
  assistantResponses: Record<string, string>;
  terminalApps: Record<string, string>;
  recaps: Record<string, { text: string; at: string }>;
  liveReport: LiveReport | null;
  sessionMarks: { pins: Record<string, { group?: string | null }> };
  sessionStatusesRef: MutableRefObject<Record<string, string>>;
  searchSnippetsRef: MutableRefObject<Record<string, SearchHit>>;
  fullTextRef: MutableRefObject<FullTextState | null>;
  searchSnippetsQueryRef: MutableRefObject<string>;
  sortByMatchRef: MutableRefObject<boolean>;
  extraPinnedSessionsRef: MutableRefObject<ListViewSession[]>;
  extraScopeSessionsRef: MutableRefObject<ListViewSession[]>;
  viewingListRef: MutableRefObject<SessionList | null>;
  activeStateRef: MutableRefObject<Record<string, number>>;
  deepMatchesRef: MutableRefObject<ListViewSession[]>;
  terminalGoneCacheRef: MutableRefObject<{ report: unknown; ids: Set<string> }>;
}

export const createSearchFilters = (ctx: SearchFilterContext) => {
  const {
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
  } = ctx;

  // Sessions the ps join saw running — the `is:live` answer, and the "not
  // running" side of opening a list. A registration-only fallback for the
  // moment before the first report lands.
  const liveSessionIds = () => {
    const ids = new Set<string>();
    for (const p of liveReport?.live ?? []) if (p.sessionId) ids.add(p.sessionId);
    if (!liveReport) for (const id of Object.keys(activeStateRef.current)) ids.add(id);
    return ids;
  };
  const terminalGoneIds = (): Set<string> => {
    if (terminalGoneCacheRef.current.report !== liveReport) {
      const gone = new Set<string>();
      const alive = new Set<string>();
      for (const p of liveReport?.live ?? []) {
        if (!p.sessionId) continue;
        (p.terminalGone ? gone : alive).add(p.sessionId);
      }
      for (const id of alive) gone.delete(id);
      terminalGoneCacheRef.current = { report: liveReport, ids: gone };
    }
    return terminalGoneCacheRef.current.ids;
  };
  const isRunning = (s: { sessionId: string; isActive?: boolean }, liveIds: Set<string>) =>
    liveIds.has(s.sessionId) || (!liveReport && !!s.isActive);

  // The SAME matcher the main-side search runs (session-search.ts), over
  // what this side has: first/last prompt, enrichment, a saved-list member's
  // captured fields, and the two things only this side can judge — `is:live`
  // (the ps join) and `is:pinned` (the pin store). The session id is
  // searchable too, by the prefix rule in matchesSessionId (#142).
  // The title a row is searched (and ranked) by: enrichment first, else what
  // a saved list captured for a member whose session is gone.
  const searchTitleOf = (s: any): string | undefined =>
    customTitles[s.sessionId] || (s.__listMember as SessionListMember | undefined)?.title;
  const filterSessionsLocally = (allItems: any[], query: string) => {
    const parsed = parseQuery(query);
    if (isEmptyQuery(parsed)) return allItems;
    const matcher = compileQuery(parsed);
    const liveIds = liveSessionIds();
    return allItems.filter((s) => {
      const id = s.sessionId;
      const prInfo = prLinks[id];
      const entrypoint = (s as any).entrypoint;
      const terminalBadge =
        terminalApps[id] ||
        (entrypoint === 'claude-vscode' ? 'vscode' : entrypoint === 'claude-desktop' ? 'desktop' : '');
      // A saved-list member whose session is gone has only what was captured;
      // search those fields too, or a query on its captured title drops it.
      const captured = s.__listMember as SessionListMember | undefined;
      const title = searchTitleOf(s);
      const branch = branches[id] || captured?.branch;
      const recap = recaps[id]?.text || captured?.recap?.text;
      const prompts = [s.firstUserMessage, s.lastUserMessage, captured?.lastUserMessage].filter(
        (p): p is string => !!p,
      );
      const text = [
        s.projectName,
        s.project,
        s.firstUserMessage,
        s.lastUserMessage,
        title,
        branch,
        prInfo ? `PR #${prInfo.prNumber} ${prInfo.prUrl}` : '',
        assistantResponses[id],
        terminalBadge,
        recap,
        captured?.lastAssistantMessage,
      ]
        .filter(Boolean)
        .join('\n');
      return matcher.test({
        sessionId: id,
        text,
        title,
        branch,
        project: `${s.projectName ?? ''} ${s.project ?? ''}`,
        account: s.accountLabel,
        recap,
        prompts,
        hasPr: !!prInfo,
        // This side has no mined references; the badge is the repo context.
        repos: sessionRepos(prInfo?.prUrl),
        isLive: isRunning(s, liveIds),
        isPinned: id in sessionMarks.pins,
        status: effectiveStatus(sessionStatusesRef.current[id], terminalGoneIds().has(id)),
        group: groupKeyOf(sessionMarks.pins[id]?.group) ?? undefined,
        lastTimestamp: s.lastTimestamp,
      });
    });
  };

  // Union of the local field filter and the latest main-side full-prompt search
  // results (issue #131). Deep matches outside the loaded list are appended,
  // then everything re-sorts into the usual recency order, title hits first.
  const applySearchFilter = (allItems: any[], query: string) => {
    // `text:` mode: the index decides which sessions and in what order; the
    // main side already applied every other term but `is:` and `group:`,
    // which only this side can judge (docs/transcript-search-design.md). Until the first
    // answer for a new query lands, the previous answer stays on screen.
    const parsedQ = parseQuery(query);
    if (hasFullText(parsedQ)) {
      const res = fullTextRef.current?.response;
      if (!res || res.ok === false) return [];
      const loaded = new Map(allItems.map((s: any) => [s.sessionId, s]));
      const liveIds = liveSessionIds();
      const restQuery = rendererOnlyQuery(parsedQ);
      const isMatcher = restQuery ? compileQuery(restQuery) : null;
      return res.sessions
        .map((s: any) => ({
          ...(loaded.get(s.sessionId) ?? s),
          isActive: s.sessionId in activeStateRef.current,
          activePid: activeStateRef.current[s.sessionId],
        }))
        .filter(
          (s: any) =>
            !isMatcher ||
            isMatcher.test({
              sessionId: s.sessionId,
              text: '',
              isLive: isRunning(s, liveIds),
              isPinned: s.sessionId in sessionMarks.pins,
              status: effectiveStatus(sessionStatusesRef.current[s.sessionId], terminalGoneIds().has(s.sessionId)),
              group: groupKeyOf(sessionMarks.pins[s.sessionId]?.group) ?? undefined,
            }),
        );
    }
    if (!query.trim()) return filterSessionsByQuery(allItems, query);
    // Title hits first, each group in the order below
    // produced (recency, or match time). A row counts as a title hit when
    // this side sees the query in its title, or the main side said so (it
    // knows titles of sessions this side has not enriched yet).
    const parsed = parsedQ;
    return titleMatchesFirst(
      filterSessionsByQuery(allItems, query),
      (s: any) =>
        matchedInTitle(searchTitleOf(s), parsed, sessionRepos(prLinks[s.sessionId]?.prUrl)) ||
        (searchSnippetsQueryRef.current === query &&
          !!searchSnippetsRef.current[s.sessionId]?.reasons?.includes('title')),
    );
  };
  const filterSessionsByQuery = (allItems: any[], query: string) => {
    // Pins outside the loaded window are only in the by-id fetch, and their
    // title / branch / PR live in renderer enrichment the main-side prompt
    // search cannot see — without widening the candidate set here, searching
    // for such a pin's title finds nothing, and in pinned-only mode that reads
    // as "no pinned session matches" for a pin that is visible while browsing.
    // Only while a query is live: this runs on every keystroke including the
    // one that empties the box, and widening the browse list is not this
    // function's job.
    // While viewing a saved list, members the by-id fetch could not resolve
    // exist only as captured records; give them a placeholder row here so a
    // query on a captured field keeps them, the way the list view itself
    // renders them. mergeSessionsById keeps the first occurrence, so resolved
    // members are untouched.
    const members = viewingListRef.current?.members ?? [];
    const listPlaceholders: ListViewSession[] = members.map((m) => ({
      sessionId: m.sessionId,
      project: m.project,
      projectName: m.projectName,
      firstUserMessage: '',
      lastUserMessage: m.lastUserMessage || '',
      lastTimestamp: m.lastTimestamp,
      messageCount: undefined,
      isActive: false,
      accountLabel: m.accountLabel,
      __listMember: m,
    }));
    // A member that DID resolve to a real row must search its captured
    // fields too (the list view shows the captured recap on that row), so
    // the captured record is attached to the resolved candidate as well.
    const memberById = new Map(members.map((m) => [m.sessionId, m]));
    const withCaptured = (rows: ListViewSession[]) =>
      memberById.size === 0
        ? rows
        : rows.map((s) =>
            memberById.has(s.sessionId) && !s.__listMember
              ? { ...s, __listMember: memberById.get(s.sessionId) }
              : s,
          );
    const candidates = query.trim()
      ? mergeSessionsById(
          withCaptured(
            mergeSessionsById(
              mergeSessionsById(allItems, extraPinnedSessionsRef.current),
              extraScopeSessionsRef.current,
            ),
          ),
          listPlaceholders,
        )
      : allItems;
    const base = filterSessionsLocally(candidates, query);
    if (!query.trim() || deepMatchesRef.current.length === 0) return base;
    const seen = new Set(base.map((s: any) => s.sessionId));
    // The main side judged every term it can see; `is:` and `group:` it
    // cannot (the ps join and the pin store live here), so a deep match still
    // has to pass those before it is appended.
    const restQuery = rendererOnlyQuery(parseQuery(query));
    const isMatcher = restQuery ? compileQuery(restQuery) : null;
    const liveIds = liveSessionIds();
    const extra = deepMatchesRef.current
      .filter((s: any) => !seen.has(s.sessionId))
      .map((s: any) => ({
        ...s,
        isActive: s.sessionId in activeStateRef.current,
        activePid: activeStateRef.current[s.sessionId],
      }))
      .filter(
        (s: any) =>
          !isMatcher ||
          isMatcher.test({
            sessionId: s.sessionId,
            text: '',
            isLive: isRunning(s, liveIds),
            isPinned: s.sessionId in sessionMarks.pins,
            status: effectiveStatus(sessionStatusesRef.current[s.sessionId], terminalGoneIds().has(s.sessionId)),
            group: groupKeyOf(sessionMarks.pins[s.sessionId]?.group) ?? undefined,
          }),
      );
    // Base rows arrive in timeline order; only a merge or a match-time sort
    // needs a re-sort. Match time falls back to last activity for a row whose
    // match was not in a prompt (title, branch, badge).
    if (extra.length === 0 && !sortByMatchRef.current) return base;
    const merged = extra.length === 0 ? [...base] : [...base, ...extra];
    const key = (s: any): number =>
      sortByMatchRef.current
        ? searchSnippetsRef.current[s.sessionId]?.matchedAt || s.lastTimestamp || 0
        : s.lastTimestamp || 0;
    merged.sort((a: any, b: any) => key(b) - key(a));
    return merged;
  };
  return {
    liveSessionIds,
    terminalGoneIds,
    isRunning,
    searchTitleOf,
    filterSessionsLocally,
    applySearchFilter,
    filterSessionsByQuery,
  };
};
