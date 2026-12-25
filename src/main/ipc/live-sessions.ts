/**
 * Running sessions: keep a list, the live list, background sessions,
 * terminal-gone sessions, and detecting sessions and terminal apps.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { dialog, ipcMain } from 'electron';
import settings from 'electron-settings';
import {
  attachBackgroundSession,
  detectActiveSessions,
  scanClosedVSCodeSessions,
} from '../../claude-session-utility';
import { getScannableAccounts } from '../../accounts';
import { readAllRegistrations } from '../../cli/session-self';
import { speaks } from '../../cli/session-turn';
import { registeredNames } from '../../live-names';
import { collectLiveSessions } from '../../live-sessions';
import {
  combineLists,
  keptManualList,
  mutateAutoLists,
  readAutoListsResult,
  withKeptAutoList,
  withKeptManualList,
} from '../../session-auto-backup';
import { mutateSessionLists } from '../../session-lists';
import { readVSCodeIndex } from '../../session-status-hooks';
import { noteLiveReport } from '../../switch-timing-log';
import { detectTerminals } from '../../terminal-detect';
import { pidAlive } from '../../term-program-status';
import { stopTerminalGoneSession } from '../../terminal-gone';
import type { BrowserWindow } from 'electron';

/** What main.ts passes in: constants it never reassigns. */
export interface LiveSessionsIpcDeps {
  getSwitcherWindow: () => BrowserWindow;
}

export const registerLiveSessionsIpc = (deps: LiveSessionsIpcDeps): void => {
  const { getSwitcherWindow } = deps;

  // "Keep": an auto list moves into session-lists.json as an ordinary list,
  // with only the fields older builds know, out of rotation's reach. The manual
  // store is written first: if the second write fails, the list shows once (as
  // the manual one, see combineLists) and nothing is lost.
  ipcMain.handle('keep-session-list', (_event, id: unknown) => {
    if (!id || typeof id !== 'string') return { ok: false, error: 'invalid id' };
    const autoRead = readAutoListsResult();
    if (!autoRead.known) return { ok: false, error: 'auto backups store unreadable' };
    const auto = autoRead.value.lists.find((l) => l.id === id);
    const kept = auto ? keptManualList(auto) : null;
    if (!kept) return { ok: false, error: 'not an auto backup' };
    const manual = mutateSessionLists((prev) => withKeptManualList(prev, kept));
    if (!manual.known) {
      console.warn('[session-lists] keep refused: store unreadable', id);
      return { ok: false, error: 'lists store unreadable' };
    }
    const after = mutateAutoLists((prev) => withKeptAutoList(prev, id));
    if (!after.known) console.warn('[auto-backup] keep: auto store unreadable, left in place', id);
    console.log('[session-lists] keep', id, 'members:', kept.members.length);
    return { ok: true, lists: combineLists(manual.value, after.known ? after.value : autoRead.value) };
  });

  // --- Live claude processes (issue #94) ---

  ipcMain.handle('get-live-sessions', async () => {
    try {
      const report = await collectLiveSessions();
      noteLiveReport(report); // the process count and ttys the switch timing log reuses
      // A background session's row names the terminal its `claude attach`
      // viewer runs in (its own process is under the daemon: `unknown`). The
      // badge path reuses the shared process listing, so no extra `ps`.
      const viewed = report.live.filter((s) => s.viewer);
      if (viewed.length > 0) {
        const terminals = await detectTerminals(
          viewed.map((s) => s.viewer!.pid),
          'badge',
        );
        for (const s of viewed) s.viewer!.terminal = terminals.get(s.viewer!.pid);
      }
      return report;
    } catch (err) {
      // null, not an empty report: "we could not look" must never render as
      // "nothing is running" — the renderer keeps its last good report.
      console.error('[live-sessions] collect failed:', err);
      return null;
    }
  });

  // What each session is called now, for a /rename while the list is on screen.
  ipcMain.handle('get-session-names', () => {
    try {
      // With the status only where the "Working" line believes it too, and
      // not that of a process that died with its file left behind.
      return registeredNames(readAllRegistrations(getScannableAccounts()).map((r) => (speaks(r) && pidAlive(r.pid) ? r : { ...r, status: '' })));
    } catch (err) {
      console.error('[live-sessions] names failed:', err);
      return {};
    }
  });

  // A background session (`claude --bg`): attach it in a new tab of the launch
  // terminal. Main re-reads its registration; the renderer's word is not enough.
  ipcMain.handle('attach-background-session', async (_event, sessionId: unknown, pid: unknown) => {
    if (typeof sessionId !== 'string' || !Number.isInteger(pid) || (pid as number) <= 0) {
      return { ok: false, reason: 'not-background', message: 'No such background session.' };
    }
    const terminalApp = ((await settings.get('session-terminal-app')) || 'iterm2') as string;
    const terminalMode = ((await settings.get('session-terminal-mode')) || 'tab') as string;
    return attachBackgroundSession(sessionId, pid as number, terminalApp, terminalMode);
  });

  // A session whose terminal is gone (#94): stop its process, only after an
  // explicit "Stop" in a dialog, and only if a fresh report still says so
  // before and after the question (src/terminal-gone.ts).
  ipcMain.handle('stop-terminal-gone-session', async (_event, pid: unknown, sessionId: unknown, title: unknown) =>
    stopTerminalGoneSession(pid, sessionId, {
      collect: () => collectLiveSessions(),
      confirm: async (target) => {
        const label = typeof title === 'string' && title.trim() ? `"${title.trim().slice(0, 80)}"` : `in ${target.cwd || 'an unknown folder'}`;
        const options = {
          type: 'warning' as const,
          buttons: ['Cancel', 'Stop process'],
          defaultId: 0,
          cancelId: 0,
          message: `Stop the Claude Code process ${target.pid}?`,
          detail:
            `The session ${label} is running, but the terminal it was started in is closed, so nothing can type into it. ` +
            'Stopping it sends SIGTERM, as closing a terminal does. The transcript is kept: you can resume the session afterwards.',
        };
        const window = getSwitcherWindow();
        const { response } = window
          ? await dialog.showMessageBox(window, options)
          : await dialog.showMessageBox(options);
        return response === 1;
      },
      kill: (pid) => {
        process.kill(pid, 'SIGTERM');
      },
    }),
  );

  ipcMain.handle('detect-active-sessions', async () => {
    const { activeMap, vscodeSessions, entrypoints } = await detectActiveSessions();
    return {
      activeMap: Object.fromEntries(activeMap),
      vscodeSessions,
      entrypoints: Object.fromEntries(entrypoints),
    };
  });

  ipcMain.handle('detect-terminal-apps', async (_event, pidMap: Record<string, number>, entrypointMap: Record<string, string>) => {
    const results: Record<string, string> = {};
    const toWalk: [string, number][] = [];
    for (const [sessionId, pid] of Object.entries(pidMap || {})) {
      // VS Code sessions: return 'vscode' directly without process tree walk
      if (entrypointMap && entrypointMap[sessionId] === 'claude-vscode') {
        results[sessionId] = 'vscode';
        continue;
      }
      // Claude Desktop's Code tab: its process tree holds no terminal
      if (entrypointMap && entrypointMap[sessionId] === 'claude-desktop') {
        results[sessionId] = 'desktop';
        continue;
      }
      toWalk.push([sessionId, pid]);
    }
    // One process listing for every badge; each answer found is remembered
    // for the switch to that session (terminal-detect.ts).
    const terminals = await detectTerminals(toWalk.map(([, pid]) => pid), 'badge');
    for (const [sessionId, pid] of toWalk) {
      results[sessionId] = terminals.get(pid) ?? 'unknown';
    }
    return results;
  });

  ipcMain.handle('scan-closed-vscode-sessions', async (_event, activeSessionIds: string[]) => {
    const vsCodeIndex = readVSCodeIndex();
    return scanClosedVSCodeSessions(new Set(activeSessionIds), vsCodeIndex);
  });
};
