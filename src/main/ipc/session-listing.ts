/**
 * Reading Claude Code sessions for the Sessions tab: the list, search,
 * full-text search and lookup by id.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { ipcMain } from 'electron';
import {
  getSessionsByIds,
  readClaudeSessions,
  searchClaudeSessions,
  searchTranscriptSessions,
} from '../../claude-session-utility';
import {
  searchTranscriptIndex,
  transcriptIndexStatus,
} from '../../transcript-index-service';

export const registerSessionListingIpc = (): void => {
  // Claude Code session handlers
  ipcMain.handle('get-claude-sessions', (_event, limit?: number) => {
    return readClaudeSessions(limit);
  });

  ipcMain.handle('search-claude-sessions', (_event, query: string) => {
    return searchClaudeSessions(query);
  });

  // `text:` queries: the full-text index proposes and orders the sessions, the
  // rest of the query filters them (claude-session-utility.ts).
  ipcMain.handle('search-transcripts', (_event, query: string) => {
    if (typeof query !== 'string') {
      return { ok: false, reason: 'error', message: 'bad query' };
    }
    return searchTranscriptSessions(query, searchTranscriptIndex);
  });

  ipcMain.handle('get-transcript-index-status', () => transcriptIndexStatus());

  ipcMain.handle('get-sessions-by-ids', (_event, ids: string[]) => {
    if (!Array.isArray(ids)) return [];
    return getSessionsByIds(
      ids.filter((x: unknown): x is string => typeof x === 'string'),
    );
  });
};
