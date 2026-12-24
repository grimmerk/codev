/**
 * The stopped `/loop` of a saved-list member that is not running, and whether
 * reopening the member may start it again
 * (docs/session-auto-backup-design.md, "Restarting loops").
 *
 * Restarting means resuming the session with its own `/loop …` as the first
 * prompt: Claude Code runs that as the command it is, in a terminal and with
 * `--bg` alike (measured 2026-12-22 on 2.1.355, several lines and quotes
 * included). The prompt also says that the old wake-up is gone
 * (`restartPrompt`): the conversation still claims it is scheduled.
 *
 * Main process only: the rule reads the transcript. The renderer imports the
 * types alone.
 *
 * Used by: `claude-session-utility.ts` (the launches),
 * `main/ipc/session-actions.ts` (the marks).
 */

import {
  describeLoopReason,
  isOldLoop,
  loopState,
  readPendingLoop,
  restartPrompt,
} from './cli/pending-loop';

export interface MemberLoop {
  /** What starts it again: `/loop …`. */
  command: string;
  /** Why it stopped, as words. */
  reason: string;
  /** When the wake-up that never continued was due. Epoch ms. */
  dueAt: number;
  /**
   * Whether a reopen may start it: `old` was due over a week ago, and
   * `resume-scheduled`: a scheduled message will continue it.
   */
  restart: 'offered' | 'old' | 'resume-scheduled';
}

/** The stopped loop of a session that is NOT running; null when it has none. */
export const stoppedLoopOf = (
  sessionId: string,
  transcript: string | null,
  resumeScheduled: ReadonlySet<string>,
  now: number,
): MemberLoop | null => {
  const loop = transcript ? readPendingLoop(transcript) : null;
  if (!loop) return null;
  const scheduled =
    loopState(loop, sessionId, [], resumeScheduled) === 'resume-scheduled';
  return {
    command: loop.command,
    reason: describeLoopReason(loop.reason),
    dueAt: loop.dueAt,
    restart: scheduled
      ? 'resume-scheduled'
      : isOldLoop(loop, now)
        ? 'old'
        : 'offered',
  };
};

/**
 * What to do with the loop of a member about to be launched: the prompt to
 * resume it with, or why it is opened without one. Asked again right before
 * each launch, since the mark on screen can be minutes old: the loop may have
 * been restarted and closed again since. `confirmed` is the command the person
 * was shown; another one is not started in its place. Pure.
 */
export const loopLaunch = (
  loop: MemberLoop | null,
  confirmed: string,
  route: { background: boolean; terminalApp: string; inDesktop: boolean },
): { prompt: string } | { left: string } => {
  if (!loop) return { left: 'no longer stopped' };
  if (loop.command !== confirmed) return { left: 'its command changed' };
  if (loop.restart === 'old') return { left: 'due over a week ago' };
  if (loop.restart === 'resume-scheduled')
    return { left: 'a scheduled message resumes it' };
  if (!route.background) {
    if (route.inDesktop) return { left: 'Claude Desktop takes no command' };
    if (route.terminalApp === 'vscode')
      return { left: 'VS Code takes no command' };
  }
  return { prompt: restartPrompt(loop.command) };
};
