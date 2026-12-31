/**
 * Acting on a session row: open or resume it, open a list, launch a new
 * session, copy its command or identity.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { ipcMain } from 'electron';
import settings from 'electron-settings';
import { existsSync } from 'fs';
import {
  copyResumeCommand,
  getSessionIdentity,
  launchNewClaudeSession,
  lookUpSession,
  loadStoppedLoops,
  openSessionListMembers,
} from '../../claude-session-utility';
import { isLaunchTerminal } from '../../launch-terminals';

/** What main.ts passes in: constants it never reassigns. */
export interface SessionActionsIpcDeps {
  handleOpenClaudeSession: (
    sessionId: string,
    projectPath: string,
    isActive: boolean,
    activePid?: number,
    customTitle?: string,
    accountLabel?: string,
    stamp?: unknown,
    inTerminal?: boolean,
  ) => Promise<void>;
}

export const registerSessionActionsIpc = (deps: SessionActionsIpcDeps): void => {
  const { handleOpenClaudeSession } = deps;

  ipcMain.on(
    'open-claude-session',
    (
      _event,
      sessionId: string,
      projectPath: string,
      isActive: boolean,
      activePid?: number,
      customTitle?: string,
      accountLabel?: string,
      stamp?: unknown,
    ) =>
      void handleOpenClaudeSession(
        sessionId,
        projectPath,
        isActive,
        activePid,
        customTitle,
        accountLabel,
        stamp,
      ),
  );

  // ⌘↩ / ⌘-click on a Claude Desktop row, and the palette's "Resume in a
  // terminal" (issue #167): `claude --resume` in the configured terminal
  // instead of Desktop's deep link. `isActive` is passed so openSession can
  // refuse a session Desktop is running (two writers of one transcript).
  ipcMain.on(
    'resume-session-in-terminal',
    (
      _event,
      sessionId: string,
      projectPath: string,
      isActive: boolean,
      customTitle?: string,
      accountLabel?: string,
      stamp?: unknown,
    ) =>
      void handleOpenClaudeSession(
        sessionId,
        projectPath,
        !!isActive,
        undefined,
        customTitle,
        accountLabel,
        stamp,
        true,
      ),
  );

  // Resume every member of a saved list that is not running (issue #145).
  ipcMain.handle(
    'open-session-list-members',
    async (
      _event,
      members: {
        sessionId: string;
        project: string;
        accountLabel?: string;
        title?: string;
        background?: boolean;
        restartLoop?: string;
      }[],
    ) => {
      const terminalApp = ((await settings.get('session-terminal-app')) || 'iterm2') as string;
      const terminalMode = ((await settings.get('session-terminal-mode')) || 'tab') as string;
      // Background members need no terminal at all (`claude --bg --resume`).
      const needsTerminal =
        Array.isArray(members) && members.some((m) => m && m.background !== true);
      if (terminalApp === 'codev' && needsTerminal) {
        // The embedded terminal holds one session; "open twelve" has no meaning there.
        return {
          opened: [],
          skipped: [],
          loopsRestarted: [],
          loopsLeft: [],
          error: 'The embedded terminal holds one session — pick a terminal app in Settings first',
        };
      }
      const safe = Array.isArray(members)
        ? members.filter(
            (m) => m && typeof m.sessionId === 'string' && typeof m.project === 'string',
          )
        : [];
      return openSessionListMembers(safe, terminalApp, terminalMode);
    },
  );

  // The ⟳ marks of a list being viewed: which members' `/loop` stopped.
  ipcMain.handle(
    'load-stopped-loops',
    async (
      _event,
      members: { sessionId: string; project: string; accountLabel?: string }[],
    ) =>
      loadStoppedLoops(
        Array.isArray(members)
          ? members.filter(
              (m) => m && typeof m.sessionId === 'string' && typeof m.project === 'string',
            )
          : [],
      ),
  );

  ipcMain.on('launch-new-claude-session', async (_event, projectPath: string, accountLabel?: string, terminalOverride?: unknown) => {
    if (!existsSync(projectPath)) {
      console.log('[launch-new-claude-session] path does not exist:', projectPath);
      return;
    }
    // The command palette may name a terminal for this one launch; anything
    // not on the list falls back to the setting.
    const terminalApp = isLaunchTerminal(terminalOverride)
      ? terminalOverride
      : (((await settings.get('session-terminal-app')) || 'iterm2') as string);
    const terminalMode = ((await settings.get('session-terminal-mode')) || 'tab') as string;
    launchNewClaudeSession(projectPath, terminalApp, terminalMode, accountLabel);
  });

  ipcMain.on('launch-new-claude-session-in-codev', (_event, projectPath: string) => {
    if (!existsSync(projectPath)) {
      console.log('[launch-new-claude-session-in-codev] path does not exist:', projectPath);
      return;
    }
    launchNewClaudeSession(projectPath, 'codev', 'tab');
  });

  ipcMain.on(
    'copy-claude-session-command',
    (_event, sessionId: string, projectPath: string) => {
      copyResumeCommand(sessionId, projectPath).catch((error) =>
        console.error('[copy-claude-session-command]', error),
      );
    },
  );

  // Session identity (title, id, account, paths, resume command) for the
  // Sessions tab's copy menu and detail view — same resolver as `codev session`.
  ipcMain.handle(
    'get-session-identity',
    async (
      _event,
      sessionId: unknown,
      project: unknown,
      accountLabel?: unknown,
      fallbackTitle?: unknown,
      noCommand?: unknown,
    ) => {
      if (typeof sessionId !== 'string' || !sessionId) return null;
      const asked = [
        sessionId,
        typeof project === 'string' ? project : '',
        typeof accountLabel === 'string' ? accountLabel : undefined,
        typeof fallbackTitle === 'string' ? fallbackTitle : undefined,
      ] as const;
      try {
        if (noCommand === true)
          return { ...lookUpSession(...asked), resumeCommand: '' };
        return await getSessionIdentity(...asked);
      } catch (error) {
        console.error('[get-session-identity]', error);
        return null;
      }
    },
  );
};
