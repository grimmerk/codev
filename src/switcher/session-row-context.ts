/**
 * What the parts of a Sessions row read from the component: one typed object
 * for all of them.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 4). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { FullTextSessionMatch } from '../claude-session-utility';
import type { SessionTreeLoad } from '../cli/session-load';
import type { Checklist } from '../list-checklist';
import type { MemberLoop } from '../member-loops';
import type { RowDensity } from '../row-density';
import type { useSessionIdentityUi } from '../session-identity-ui';
import type { ListViewSession, LiveRowInfo } from '../session-list-view';
import type { SessionListMember } from '../session-lists';
import type { SessionPreviewSettings } from '../session-preview';
import type { ParsedQuery } from '../session-search';
import type { AwayPull } from '../away-view/away-view';
import type { PullMark } from '../pull-state/pull-mark';
import type { LimitStop } from '../usage-line/usage-line';
import type { WaitingItem } from '../waiting-view/waiting-view';
import type { SearchHit } from './types';

/** Built once per render of SwitcherApp. */
export interface SessionRowContext {
  identityUi: ReturnType<typeof useSessionIdentityUi>;
  customTitles: Record<string, string>;
  expiredSessions: Record<string, true>;
  liveBySession: Record<string, LiveRowInfo>;
  openSessionRowModified: (s: any, via: 'enter' | 'click') => void;
  openSessionRowByClick: (session: any) => void;
  /** Set while the side panel shows: a click selects the row, a double-click opens it. */
  selectRowForPanel?: (index: number) => void;
  selectedSessionIndex: number;
  hoverSelectRow: (
    e: { clientX: number; clientY: number },
    index: number,
  ) => void;
  checklist: Checklist<SessionListMember> | null;
  toggleMemberTick: (id: string) => void;
  /** Set while "Reply to several" is on: its box replaces the reopen box. */
  multiReply?: { has: (session: ListViewSession) => boolean; toggle: (session: ListViewSession) => void };
  isFullTextSearch: boolean;
  fullTextMatches: Record<string, FullTextSessionMatch>;
  expandedIndex: number;
  parsedSearch: ParsedQuery;
  jumpableMatches: Record<string, FullTextSessionMatch> | null;
  statusEntries: Record<string, any>;
  sessionStatuses: Record<string, string>;
  sessionMarks: {
    pins: Record<
      string,
      {
        pinnedAt: string;
        cwd: string;
        accountLabel?: string;
        group?: string | null;
      }
    >;
    hidden: string[];
  };
  hiddenSet: Set<string>;
  searchHighlightWords: string[];
  fitToRow: (text: string, max: number) => string;
  liveTitleDupes: Set<string>;
  branches: Record<string, string>;
  togglePin: (session: any) => void;
  toggleHide: (session: any) => void;
  backgroundPidOf: (s: any) => number | undefined;
  stoppedLoops: Record<string, MemberLoop>;
  archivedSessions: Record<string, true>;
  liveOnlyActive: boolean;
  liveStats: boolean;
  /** By pid, once measured (src/session-load); null while `stats` is off. */
  loadByPid?: ReadonlyMap<number, SessionTreeLoad> | null;
  isSearchingSessions: boolean;
  prLinks: Record<string, { prNumber: number; prUrl: string }>;
  terminalApps: Record<string, string>;
  terminalBadgesDiffer: boolean;
  searchWordsLower: string[];
  sessionPreview: SessionPreviewSettings;
  previewOpenFor: (session: any, index: number) => boolean;
  searchSnippets: Record<string, SearchHit>;
  hitIndex: Record<string, number>;
  expandedHits: Set<string>;
  setExpandedHits: Dispatch<SetStateAction<Set<string>>>;
  recaps: Record<string, { text: string; at: string }>;
  assistantResponses: Record<string, string>;
  /** Sessions that a usage limit has stopped (src/usage-line). */
  limitStops?: Record<string, LimitStop>;
  rowDensity: RowDensity;
  /** "Waiting for you": put an item away, or take it back. */
  setWaitingAway?: (item: WaitingItem, on: boolean) => void;
  /** "Since you were away": the pull requests, once GitHub has answered. */
  awayPulls?: AwayPull[] | null;
  /** The state of a pull request, when the setting is on and it is known (src/pull-state). */
  pullMarkOf?: (url: string | undefined) => PullMark | null;
}
