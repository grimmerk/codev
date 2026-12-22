/**
 * Shared type aliases of the switcher window (IPC response shapes, the mode
 * union, the project option).
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). `Enrichment` and `MarksState` are
 * later: names for shapes that SwitcherApp wrote inline.
 */
import type { SessionList } from '../session-lists';

export type LiveReport = Awaited<ReturnType<Window['electronAPI']['getLiveSessions']>>;
/** One session's search result detail: hits, their time, and which fields matched. */
export type SearchHit = Awaited<
  ReturnType<Window['electronAPI']['searchClaudeSessions']>
>['snippets'][string];
/** A `text:` search's answer, for the query that asked it. */
export type FullTextState = {
  query: string;
  pending: boolean;
  response: Awaited<ReturnType<Window['electronAPI']['searchTranscripts']>> | null;
};
export type ListsResponse = Awaited<ReturnType<Window['electronAPI']['getSessionLists']>>;
/** Shape every list mutation returns (save / delete / rename). */
export type ListsWriteResult = {
  ok: boolean;
  error?: string;
  lists?: { lists: SessionList[] };
};

/** What one enrichment read answers, by session id; every part is optional. */
export type Enrichment = {
  titles?: Record<string, string>;
  branches?: Record<string, string>;
  prLinks?: Record<string, { prNumber: number; prUrl: string }>;
  recaps?: Record<string, { text: string; at: string }>;
  expired?: Record<string, boolean>;
  archived?: Record<string, boolean>;
};

/** Pins and hides as the window holds them. */
export type MarksState = {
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

export type SwitcherMode = 'projects' | 'sessions' | 'terminal';

export interface SelectInputOptionInterface {
  readonly value: string;
  readonly label: string;
  isDisabled: boolean;
  isSelected: boolean;
}
