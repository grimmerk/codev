/**
 * Replies, row enrichment and previews, project branches, and the active IDE
 * projects.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4); main.ts calls this once, where
 * they were registered before. Changed since the move: load-project-branches
 * runs git without a shell (#275).
 */
import { ipcMain } from 'electron';
import {
  isSafeLaunchPath,
  loadLastAssistantResponses,
  loadSessionEnrichment,
  locateSessionTranscript,
  refreshSessionPreview,
} from '../../claude-session-utility';
import { coldTokensOf } from '../../cli/read-engine';
import { isLiveTranscript } from '../../cli/session-identity';
import { whatWentAlong } from '../../reply-went-along';
import { deliverReply, previewReply, ReplyTarget } from '../../session-reply';
import { detectActiveIDEProjects } from '../../vscode-based-ide-utility';
import type { Span } from '../../written-text';
import { loadProjectBranches } from '../project-branches';

const isSpan = (s: unknown): s is Span => Array.isArray(s) && s.length === 2 && s.every(Number.isInteger);

export const registerSessionExtrasIpc = (): void => {
  const replyTargetOf = (target: unknown): ReplyTarget | null => {
    if (!target || typeof target !== 'object') return null;
    const t = target as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const project = str(t.project);
    return {
      sessionId: str(t.sessionId) ?? '',
      // The resume path embeds it in launch commands (see isSafeLaunchPath).
      project: project && isSafeLaunchPath(project) ? project : undefined,
      accountLabel: str(t.accountLabel),
      exactAccount: t.exactAccount === true,
      // The state the person confirmed (a confirmKey), never a bare `true`.
      confirmBusy: str(t.confirmBusy),
      resumeIfNotRunning: t.resumeIfNotRunning === true,
      foreign: Array.isArray(t.foreign) && t.foreign.every(isSpan) ? t.foreign : undefined,
    };
  };
  // The same target, checked the same way: what a reply would meet, and the reply.
  for (const [channel, act] of [
    ['deliver-reply', deliverReply],
    ['preview-reply', previewReply],
  ] as const) {
    ipcMain.handle(channel, async (_event, target: unknown, text: unknown) => {
      const t = replyTargetOf(target);
      if (!t) return { ok: false, via: 'error', message: 'No session.' };
      const result = await act(t, typeof text === 'string' ? text : '');
      if (channel !== 'preview-reply') return result;
      const loc = locateSessionTranscript(t.sessionId, t.project ?? '', t.accountLabel);
      const cold = isLiveTranscript(loc) ? coldTokensOf(loc.path, Date.now()) : null;
      return cold === null ? result : { ...result, coldTokens: cold };
    });
  }

  // After a reply that was typed: did text waiting in the input box go along?
  // Answers when the transcript shows the message, which can take a while.
  ipcMain.handle('reply-went-along', async (_event, target: unknown, text: unknown, sentAt: unknown) => {
    const t = replyTargetOf(target);
    if (!t || typeof text !== 'string' || typeof sentAt !== 'number') return null;
    try {
      const loc = locateSessionTranscript(t.sessionId, t.project ?? '', t.accountLabel);
      if (!isLiveTranscript(loc)) return null;
      return await whatWentAlong(loc.path, text, sentAt, { sleep: (ms) => new Promise((done) => setTimeout(done, ms)), now: Date.now });
    } catch (error) {
      console.error('[reply-went-along]', error);
      return null;
    }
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

  // No shell: the folder is passed to git as one argument (#275).
  ipcMain.handle('load-project-branches', async (_event, paths: string[]) =>
    loadProjectBranches(paths),
  );

  ipcMain.handle('detect-active-ide-projects', async () => {
    const folderNames = await detectActiveIDEProjects();
    return Array.from(folderNames);
  });
};
