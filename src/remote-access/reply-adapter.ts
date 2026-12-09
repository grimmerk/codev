/**
 * The remote page's reply box goes through this one function. It hands the
 * reply to `deliverReply` (src/session-reply.ts) — the same function, with
 * the same dependencies main.ts installed, as the Sessions tab's
 * conversation view — so a reply from a phone follows exactly the rules of
 * a reply typed in CodeV: the session's terminal is found by its tty only,
 * a session that is not waiting for input needs a second confirmation
 * (`confirm-busy`), and a session that is not running is resumed only after
 * one (`confirm-resume`).
 *
 * The two confirmations are the PAGE's second tap: the first POST carries
 * neither flag, `deliverReply` refuses with `confirm-busy` /
 * `confirm-resume` and a sentence that names the risk, the page shows it
 * with a button, and only that button sends the same text again with
 * `confirm: 'busy'` or `confirm: 'resume'` (server.ts parses it).
 */
import { isSafeLaunchPath } from '../claude-session-utility';
import { deliverReply, ReplyResult, ReplyTarget } from '../session-reply';

export interface RemoteReplyTarget {
  sessionId: string;
  /** The session's project directory. */
  project: string;
  accountLabel?: string;
  /** The running process, when the `ps` join found one. */
  pid?: number;
  tty?: string | null;
}

/** What the person confirmed with the page's second tap. */
export interface RemoteReplyConfirm {
  /** The session is working, at a prompt, or of unknown state: send anyway. */
  busy?: boolean;
  /** The session is not running: resume it with this text as its first prompt. */
  resume?: boolean;
}

export type RemoteReplyResult = ReplyResult;

export const REPLY_AVAILABLE = true;

/**
 * The target `deliverReply` acts on. Pure. Only `true` confirms; the
 * project is dropped when it could break out of a launch command (the
 * resume path embeds it), as the Sessions tab's IPC handler does. The
 * pid and tty are not passed: `deliverReply` looks the process up itself,
 * at the moment of sending, rather than trust a join that may be 8 s old.
 */
export const toReplyTarget = (
  target: RemoteReplyTarget,
  confirm: RemoteReplyConfirm = {},
): ReplyTarget => ({
  sessionId: target.sessionId,
  project: target.project && isSafeLaunchPath(target.project) ? target.project : undefined,
  accountLabel: target.accountLabel || undefined,
  confirmBusy: confirm.busy === true,
  resumeIfNotRunning: confirm.resume === true,
});

export const deliverRemoteReply = (
  target: RemoteReplyTarget,
  text: string,
  confirm: RemoteReplyConfirm = {},
  deliver: (t: ReplyTarget, text: string) => Promise<ReplyResult> = deliverReply,
): Promise<RemoteReplyResult> => deliver(toReplyTarget(target, confirm), text);
