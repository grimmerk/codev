/** Codex threads in the Sessions tab: the rows, and opening one (src/codex-open.ts). */
import { ipcMain } from 'electron';
import settings from 'electron-settings';

import { isSafeLaunchPath, runCommandInTerminal, switchToTabOf } from '../../claude-session-utility';
import { takesAttachCommand, ViewerOpenGuard } from '../../background-session';
import { reachableCodexHomes } from '../../cli/codev-session';
import { isFolder } from '../../cli/codex-session-cli';
import { readRunningCodexThreads } from '../../cli/codex-running';
import { readCodexSessions } from '../../cli/codex-sessions';
import { cdAndResume } from '../../cli/session-identity';
import type { CodexRowData } from '../../codex-rows';
import { CodexTabDeps, listCodexRows, openCodexThread, readCodexTuis } from '../../codex-open';
import { noteSwitchNotice } from '../../switch-notice';

export const registerCodexSessionsIpc = (): void => {
  /** A double click must not start a thread twice. */
  const opens = new ViewerOpenGuard(() => Date.now());
  const deps: Omit<CodexTabDeps, 'mayLaunch'> = {
    homes: () => reachableCodexHomes((m) => console.warn('[codex-sessions]', m)),
    read: (homes) => readCodexSessions(homes),
    running: readRunningCodexThreads,
    tuis: readCodexTuis,
    switchTo: switchToTabOf,
    launch: async (command, cwd) => {
      const app = String((await settings.get('session-terminal-app')) || 'iterm2');
      const mode = String((await settings.get('session-terminal-mode')) || 'tab');
      // VS Code and CodeV's own Term tab take no command, as for `claude attach`.
      await runCommandInTerminal(cdAndResume(cwd, command), command, cwd, takesAttachCommand(app) ? app : 'iterm2', mode);
    },
    safePath: isSafeLaunchPath,
    isFolder,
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
    // The guard is for a second START only, so it is claimed right before one:
    // a session that is open by now is gone to, however short ago that was.
    let mine = false;
    const mayLaunch = (id: string) => (mine = opens.claim(id));
    const problem = await openCodexThread(sessionId, home, { ...deps, mayLaunch }).catch((err) => `Not opened: ${(err as Error).message}`);
    const key = String(sessionId);
    // A new tab needs time to show up as running, and one may be opening.
    if (problem === 'opened' || problem === 'maybe') {
      opens.launched(key);
      return;
    }
    // Seen open: a call that read "stopped" before that must still find the claim.
    if (problem === 'switched') {
      if (mine) opens.launched(key); // there was no launch after all
      opens.seen(key);
    } else if (mine) opens.release(key);
    if (problem !== 'switched') noteSwitchNotice(problem, { late: true });
  });
};
