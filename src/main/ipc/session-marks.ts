/**
 * Session pins: read the marks, pin, unpin, and restore pins.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { ipcMain } from 'electron';
import {
  mutateSessionMarks,
  readSessionMarksResult,
  restoreSessionPins,
  unpinManySessionMarks,
  withoutPin,
  withPin,
  withPinGroup,
} from '../../session-marks';

/** What main.ts passes in: constants it never reassigns. */
export interface SessionMarksIpcDeps {
  ensureMarksWatcher: () => void;
}

export const registerSessionMarksIpc = (deps: SessionMarksIpcDeps): void => {
  const { ensureMarksWatcher } = deps;

  ipcMain.handle('get-session-marks', () => {
    ensureMarksWatcher();
    // `known` travels with the marks: an unreadable store yields empty marks
    // that must not be mistaken for "this user has no pins" (see MarksRead).
    const read = readSessionMarksResult();
    return { ...read.marks, known: read.known };
  });

  ipcMain.handle('pin-session', (_event, sessionId: string, info: { cwd?: string; accountLabel?: string; group?: string }) => {
    if (!sessionId || typeof sessionId !== 'string') {
      return { ok: false, error: 'invalid sessionId' };
    }
    const res = mutateSessionMarks((prev) => {
      const pinned = withPin(prev, sessionId, {
        pinnedAt: new Date().toISOString(),
        cwd: typeof info?.cwd === 'string' ? info.cwd : '',
        accountLabel:
          typeof info?.accountLabel === 'string'
            ? info.accountLabel
            : undefined,
      });
      // Pin straight into a group (⌘G on an unpinned row): one write, so a
      // refusal cannot leave the session pinned but ungrouped.
      return info?.group === undefined
        ? pinned
        : withPinGroup(pinned, [sessionId], info.group);
    });
    if (!res.known) {
      // The store exists but could not be read. Writing now would overwrite it
      // with an empty set plus this one change, erasing every other mark.
      console.warn('[session-marks] pin refused: store unreadable', sessionId);
      return { ok: false, error: 'marks store unreadable' };
    }
    const marks = res.marks;
    // Audit trail for the lost-pin reports (visible in Console.app / stdout)
    console.log('[session-marks] pin', sessionId, 'pins:', Object.keys(marks.pins).length);
    return { ok: true, marks };
  });

  ipcMain.handle('unpin-session', (_event, sessionId: string) => {
    if (!sessionId || typeof sessionId !== 'string') {
      return { ok: false, error: 'invalid sessionId' };
    }
    const res = mutateSessionMarks((prev) => withoutPin(prev, sessionId));
    if (!res.known) {
      // The store exists but could not be read. Writing now would overwrite it
      // with an empty set plus this one change, erasing every other mark.
      console.warn('[session-marks] unpin refused: store unreadable', sessionId);
      return { ok: false, error: 'marks store unreadable' };
    }
    const marks = res.marks;
    console.log('[session-marks] unpin', sessionId, 'pins:', Object.keys(marks.pins).length);
    return { ok: true, marks };
  });

  // "Unpin all": the renderer sends the ids it showed when the user confirmed,
  // and gets back the removed records, which it holds for the undo.
  ipcMain.handle('unpin-sessions', (_event, sessionIds: unknown) => {
    if (
      !Array.isArray(sessionIds) ||
      !sessionIds.every((id) => typeof id === 'string' && id.length > 0)
    ) {
      return { ok: false, error: 'invalid sessionIds' };
    }
    const res = unpinManySessionMarks(sessionIds as string[]);
    if (!res.known) {
      console.warn('[session-marks] unpin-all refused: store unreadable', sessionIds.length);
      return { ok: false, error: 'marks store unreadable' };
    }
    console.log(
      '[session-marks] unpin-all',
      Object.keys(res.removed).length,
      'of',
      sessionIds.length,
      'pins left:',
      Object.keys(res.marks.pins).length,
    );
    return { ok: true, marks: res.marks, removed: res.removed };
  });

  ipcMain.handle('restore-pins', (_event, removed: unknown) => {
    const res = restoreSessionPins(removed);
    if (!res.known) {
      console.warn('[session-marks] restore-pins refused: store unreadable');
      return { ok: false, error: 'marks store unreadable' };
    }
    console.log('[session-marks] restore-pins', 'pins:', Object.keys(res.marks.pins).length);
    return { ok: true, marks: res.marks };
  });
};
