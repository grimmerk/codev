/**
 * Replies, row enrichment and previews, project branches, and the active IDE
 * projects.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { ipcMain } from 'electron';
import {
  isSafeLaunchPath,
  loadLastAssistantResponses,
  loadSessionEnrichment,
  refreshSessionPreview,
} from '../../claude-session-utility';
import { deliverReply } from '../../session-reply';
import { detectActiveIDEProjects } from '../../vscode-based-ide-utility';

export const registerSessionExtrasIpc = (): void => {
  ipcMain.handle('deliver-reply', async (_event, target: unknown, text: unknown) => {
    if (!target || typeof target !== 'object') {
      return { ok: false, via: 'error', message: 'No session.' };
    }
    const t = target as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const project = str(t.project);
    return deliverReply(
      {
        sessionId: str(t.sessionId) ?? '',
        // The resume path embeds it in launch commands (see isSafeLaunchPath).
        project: project && isSafeLaunchPath(project) ? project : undefined,
        accountLabel: str(t.accountLabel),
        // The state the person confirmed (a confirmKey), never a bare `true`.
        confirmBusy: str(t.confirmBusy),
        resumeIfNotRunning: t.resumeIfNotRunning === true,
      },
      typeof text === 'string' ? text : '',
    );
  });

  ipcMain.handle('load-session-enrichment', async (_event, sessions: any[]) => {
    const { titles, branches, prLinks, recaps, expired, archived } = await loadSessionEnrichment(sessions);
    return {
      titles: Object.fromEntries(titles),
      branches: Object.fromEntries(branches),
      prLinks: Object.fromEntries(prLinks),
      recaps: Object.fromEntries(recaps),
      expired: Object.fromEntries(expired),
      archived: Object.fromEntries(archived),
    };
  });

  ipcMain.handle('load-last-assistant-responses', async (_event, sessions: any[]) => {
    const responseMap = await loadLastAssistantResponses(sessions);
    return Object.fromEntries(responseMap);
  });

  ipcMain.handle('refresh-session-preview', async (_event, sessions: any[]) => {
    const previewMap = await refreshSessionPreview(sessions);
    const result: Record<string, any> = {};
    previewMap.forEach((v, k) => { result[k] = v; });
    return result;
  });

  ipcMain.handle('load-project-branches', async (_event, paths: string[]) => {
    const { exec } = require('child_process');
    const execPromise = (cmd: string): Promise<string> =>
      new Promise((resolve) => {
        exec(cmd, { encoding: 'utf-8', timeout: 2000 }, (_e: any, out: string) => resolve(out || ''));
      });

    const results: Record<string, string> = {};
    await Promise.all(
      paths.map(async (p: string) => {
        try {
          const branch = (await execPromise(`git -C "${p}" branch --show-current 2>/dev/null`)).trim();
          if (branch && branch !== 'HEAD') {
            results[p] = branch;
          }
        } catch {}
      }),
    );
    return results;
  });

  ipcMain.handle('detect-active-ide-projects', async () => {
    const folderNames = await detectActiveIDEProjects();
    return Array.from(folderNames);
  });
};
