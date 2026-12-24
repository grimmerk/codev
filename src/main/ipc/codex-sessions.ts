/** Codex threads in the Sessions tab: the rows, and opening one (src/codex-open.ts). */
import { ipcMain } from 'electron';
import settings from 'electron-settings';
import * as fs from 'fs';

import { isSafeLaunchPath, runCommandInTerminal, switchToTabOf } from '../../claude-session-utility';
import { takesAttachCommand, ViewerOpenGuard } from '../../background-session';
import { reachableCodexHomes } from '../../cli/codev-session';
import { readRunningCodexThreads } from '../../cli/codex-running';
import { readCodexSessions } from '../../cli/codex-sessions';
import type { CodexRowData } from '../../codex-rows';
import { CodexTabDeps, listCodexRows, openCodexThread, readCodexTuis } from '../../codex-open';
import { noteSwitchNotice } from '../../switch-notice';

export const registerCodexSessionsIpc = (): void => {
  /** A double click must not start a thread twice. */
  const opens = new ViewerOpenGuard(() => Date.now());
  const deps: CodexTabDeps = {
    homes: () => reachableCodexHomes((m) => console.warn('[codex-sessions]', m)),
    read: (homes) => readCodexSessions(homes),
    running: readRunningCodexThreads,
    tuis: readCodexTuis,
    switchTo: async (pid, project) => (await switchToTabOf(pid, project)) === 'switched',
    launch: async (command, cwd) => {
      const app = String((await settings.get('session-terminal-app')) || 'iterm2');
      const mode = String((await settings.get('session-terminal-mode')) || 'tab');
      // VS Code and CodeV's own Term tab take no command, as for `claude attach`.
      await runCommandInTerminal(`cd "${cwd}" && ${command}`, command, cwd, takesAttachCommand(app) ? app : 'iterm2', mode);
    },
    safePath: isSafeLaunchPath,
    exists: fs.existsSync,
  };

  /** One reading at a time: a home without its table starts a Codex server for it. */
  let reading: Promise<CodexRowData[]> | null = null;
  const readRows = async (): Promise<CodexRowData[]> => {
    try {
      const { rows, warnings } = await listCodexRows(deps);
      for (const w of warnings) console.warn('[codex-sessions]', w);
      return rows;
    } catch (err) {
      console.error('[codex-sessions] failed:', err);
      return [];
    } finally {
      reading = null;
    }
  };
  ipcMain.handle('codex-sessions', () => (reading ??= readRows()));

  // What went wrong is a banner, or a notification when the window is hidden by then.
  ipcMain.on('open-codex-session', async (_event, sessionId: unknown, home: unknown) => {
    const key = String(sessionId);
    if (!opens.claim(key)) {
      noteSwitchNotice('That Codex session was opened a moment ago; its tab may still be starting.');
      return;
    }
    const problem = await openCodexThread(sessionId, home, deps).catch((err) => `Not opened: ${(err as Error).message}`);
    // A new tab needs time to show up as running, and one may be opening.
    if (problem === 'opened' || problem === 'maybe') return;
    opens.release(key);
    if (problem !== 'switched') noteSwitchNotice(problem, { late: true });
  });
};
