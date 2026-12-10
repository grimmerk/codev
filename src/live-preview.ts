/**
 * The Sessions row's reply line while a session is working (issue #105).
 *
 * The line used to be read when the list loaded and again when a session
 * went idle (the Stop hook), so during a long turn it showed the previous
 * turn's answer. Claude Code writes each finished assistant text block to
 * the transcript as the turn goes on; reading the last one every few
 * seconds, for the working sessions only, makes the row follow along.
 *
 * One timer for the whole list, not one per row; it asks for nothing while
 * no session is working. The read is `loadLastAssistantResponses`, the one
 * the list already uses: in-process and kept per file until the file's size
 * or modification time changes (last-assistant.ts, PR #219), so an
 * unchanged transcript costs one `stat`.
 *
 * Pure (no Electron, no React), so it runs under vitest.
 */
import { dotStatus } from './session-dot-status';

/** How often the working sessions' reply lines are re-read. */
export const LIVE_PREVIEW_INTERVAL_MS = 4000;
/** At most this many sessions per read, newest first. */
export const LIVE_PREVIEW_MAX_SESSIONS = 25;

export interface PreviewSession {
  sessionId: string;
  project?: string;
  accountDir?: string;
}

/**
 * The sessions whose reply line to re-read now: in the list, with a project
 * to find the transcript by, and working by the dot's rule (so a `working`
 * file no hook has touched for ten minutes, which the dot shows as idle, is
 * not polled either). Keeps the list's order; at most `max`.
 */
export const workingSessionsToRefresh = (
  rawStatuses: Record<string, any>,
  sessions: readonly PreviewSession[],
  nowSec: number = Date.now() / 1000,
  max: number = LIVE_PREVIEW_MAX_SESSIONS,
): PreviewSession[] => {
  const out: PreviewSession[] = [];
  const seen = new Set<string>();
  for (const s of sessions) {
    if (out.length >= max) break;
    if (!s?.sessionId || !s.project || seen.has(s.sessionId)) continue;
    const raw = rawStatuses[s.sessionId];
    if (raw === undefined || dotStatus(raw, nowSec) !== 'working') continue;
    seen.add(s.sessionId);
    out.push({ sessionId: s.sessionId, project: s.project, accountDir: s.accountDir });
  }
  return out;
};

/**
 * `prev` with `fresh` laid over it — the same object when nothing changed,
 * so React skips the re-render of a hundred rows. An empty answer never
 * replaces a line: a transcript whose last assistant record is a tool call
 * has no text to show, and the previous text is still the latest.
 */
export const mergeChangedResponses = (
  prev: Record<string, string>,
  fresh: Record<string, string> | null | undefined,
): Record<string, string> => {
  if (!fresh) return prev;
  let next: Record<string, string> | null = null;
  for (const [id, text] of Object.entries(fresh)) {
    if (!text || prev[id] === text) continue;
    if (!next) next = { ...prev };
    next[id] = text;
  }
  return next ?? prev;
};
