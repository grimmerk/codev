/**
 * Reading a transcript for the conversation view, and the memory changes a
 * session made (memsaga).
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { ipcMain, shell } from 'electron';
import {
  getSessionIdentity,
  locateSessionTranscript,
} from '../../claude-session-utility';
import {
  listSessionChanges,
  readSessionCommitDiff,
} from '../../cli/memsaga-changes';
import { isLiveTranscript } from '../../cli/session-identity';
import { materializeForView, viewCacheDir } from '../../cli/transcript-archive';
import { createQuestionsReader } from '../../open-questions-service';
import { readTurnState } from '../../session-turn-service';
import { sessionWork } from '../../session-work-service';
import {
  isReadableTranscriptFile,
  PANEL_PAGE,
  readTranscriptPage,
  readTranscriptTail,
} from '../../cli/transcript-pages';

/** What main.ts passes in: constants it never reassigns. */
export interface TranscriptsIpcDeps {
  transcriptAccountDirs: () => string[];
}

export const registerTranscriptsIpc = (deps: TranscriptsIpcDeps): void => {
  const { transcriptAccountDirs } = deps;
  const readQuestions = createQuestionsReader();

  ipcMain.handle(
    'transcript-open',
    async (_event, sessionId: unknown, project: unknown, accountLabel?: unknown, view?: unknown) => {
      if (typeof sessionId !== 'string' || !sessionId) return null;
      const forPanel = view === 'panel';
      try {
        // The side panel opens a session per step down the list. It needs
        // the file only: the identity also reads the title and the /branch
        // parent, a scan of the whole file when it was never named.
        const identity = forPanel
          ? null
          : await getSessionIdentity(
              sessionId,
              typeof project === 'string' ? project : '',
              typeof accountLabel === 'string' ? accountLabel : undefined,
            );
        let file = identity?.transcriptPath ?? null;
        let archived = false;
        if (!file) {
          // Gone, but maybe archived: read a decompressed copy in the
          // archive's view cache — nothing is restored for a read.
          const loc = locateSessionTranscript(
            sessionId,
            typeof project === 'string' ? project : '',
            typeof accountLabel === 'string' ? accountLabel : undefined,
          );
          if (forPanel && isLiveTranscript(loc)) {
            file = loc.path;
          } else if (loc && !isLiveTranscript(loc)) {
            file = materializeForView(loc);
            archived = true;
          }
        }
        if (!file || !isReadableTranscriptFile(file, transcriptAccountDirs(), [viewCacheDir()])) {
          return { path: null, page: null };
        }
        return { path: file, page: readTranscriptPage(file, forPanel ? PANEL_PAGE : {}), archived };
      } catch (error) {
        console.error('[transcript-open]', error);
        return null;
      }
    },
  );

  ipcMain.handle('transcript-earlier', (_event, file: unknown, before: unknown) => {
    if (!isReadableTranscriptFile(file, transcriptAccountDirs(), [viewCacheDir()])) return null;
    if (typeof before !== 'number' || !Number.isFinite(before) || before < 0) return null;
    try {
      return readTranscriptPage(file, { before });
    } catch (error) {
      console.error('[transcript-earlier]', error);
      return null;
    }
  });

  ipcMain.handle('transcript-tail', (_event, file: unknown, after: unknown, maxGap?: unknown) => {
    if (!isReadableTranscriptFile(file, transcriptAccountDirs(), [viewCacheDir()])) return null;
    if (typeof after !== 'number' || !Number.isFinite(after) || after < 0) return null;
    try {
      return readTranscriptTail(file, after, undefined, typeof maxGap === 'number' ? maxGap : undefined);
    } catch (error) {
      console.error('[transcript-tail]', error);
      return null;
    }
  });

  // Is a turn running, and since when: asked with each tail poll.
  ipcMain.handle('session-turn', async (_event, sessionId: unknown, file: unknown) => {
    if (typeof sessionId !== 'string') return null;
    if (!isReadableTranscriptFile(file, transcriptAccountDirs())) return null;
    try {
      return await readTurnState(sessionId, file);
    } catch (error) {
      console.error('[session-turn]', error);
      return null;
    }
  });

  // What the session asked since the user last wrote to it: asked when a view
  // opens and when something was said, not with each poll.
  ipcMain.handle('open-questions', async (_event, file: unknown) => {
    if (!isReadableTranscriptFile(file, transcriptAccountDirs())) return null;
    try {
      return await readQuestions(file);
    } catch (error) {
      console.error('[open-questions]', error);
      return null;
    }
  });

  // The session's background work and what it handed over: asked every few
  // seconds, answered from what was added to the transcript since.
  ipcMain.handle('session-work', async (_event, sessionId: unknown, file: unknown, steps: unknown) => {
    if (typeof sessionId !== 'string') return null;
    if (!isReadableTranscriptFile(file, transcriptAccountDirs())) return null;
    try {
      return await sessionWork.read(sessionId, file, steps === true);
    } catch (error) {
      console.error('[session-work]', error);
      return null;
    }
  });

  // One of them, on the person's click. Only what the list above holds; a
  // program or a script is shown in the Finder, never started.
  ipcMain.handle('session-work-open', async (_event, file: unknown, target: unknown) => {
    if (typeof target !== 'string' || !isReadableTranscriptFile(file, transcriptAccountDirs())) return 'gone';
    try {
      return await sessionWork.open(file, target, {
        open: (f) => shell.openPath(f),
        show: (f) => shell.showItemInFolder(f),
        browse: (url) => shell.openExternal(url),
      });
    } catch (error) {
      console.error('[session-work-open]', error);
      return 'failed';
    }
  });

  // ── Conversation view: memory changes (memsaga) ──────────────────────────
  // The commits memsaga made for one session, and one commit's diff. Both are
  // scoped to the session id (validated as a UUID in memsaga-changes.ts), and
  // a diff is only of a commit of that session. Null hides the tab. Nothing
  // here is logged: these are the user's private memory files.
  ipcMain.handle('memsaga-changes', async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string') return null;
    try {
      return await listSessionChanges(sessionId);
    } catch {
      return null;
    }
  });

  ipcMain.handle('memsaga-diff', async (_event, sessionId: unknown, sha: unknown) => {
    if (typeof sessionId !== 'string' || typeof sha !== 'string') return null;
    try {
      return await readSessionCommitDiff(sessionId, sha);
    } catch {
      return null;
    }
  });
};
