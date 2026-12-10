/**
 * Shared type aliases of the switcher window (IPC response shapes, the mode
 * union, the project option).
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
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

export type SwitcherMode = 'projects' | 'sessions' | 'terminal';

export interface SelectInputOptionInterface {
  readonly value: string;
  readonly label: string;
  isDisabled: boolean;
  isSelected: boolean;
}
