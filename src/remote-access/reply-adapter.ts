/**
 * The remote page's reply box goes through this one function. It hands the
 * reply to `deliverReply` (src/session-reply.ts) — the same function, with
 * the same dependencies main.ts installed, as the Sessions tab's
 * conversation view — so a reply from a phone follows exactly the rules of
 * a reply typed in CodeV: the session's terminal is found by its tty only,
 * a session that is not waiting for input needs a second confirmation
 * (`confirm-busy`), and a session that is not running is resumed only after
 * one (`confirm-resume`). One rule is the page's own: text starting with
 * `!` or `/` (a shell or slash command in Claude Code) needs the second tap
 * too (`confirmCommands`) — whoever holds a paired device's cookie can
 * otherwise run shell commands in a session with one request.
 *
 * The two confirmations are the PAGE's second tap: the first POST carries
 * neither flag, `deliverReply` refuses with `confirm-busy` (with the
 * `confirmKey` of the state it saw) or `confirm-resume` and a sentence that
 * names the risk, the page shows it with a button, and only that button
 * sends the same text again with `confirm: 'busy', state: <confirmKey>` or
 * `confirm: 'resume'` (server.ts parses it). A `busy` confirmation covers
 * the state it names only.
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
  /**
   * The page says that nothing long came into its box at once, so the text is
   * the person's own words (`ReplyTarget.foreign`). A page from before says
   * nothing: Claude Code then marks a long text as pasted.
   */
  typed?: boolean;
}

/** What the person confirmed with the page's second tap. */
export interface RemoteReplyConfirm {
  /** The `confirmKey` of the state the person was warned about and accepted. */
  busy?: string;
  /** The session is not running: resume it with this text as its first prompt. */
  resume?: boolean;
}

export type RemoteReplyResult = ReplyResult;

export const REPLY_AVAILABLE = true;

/**
 * The target `deliverReply` acts on. Pure. Only a string (a confirmKey)
 * confirms a busy state, only `true` a resume; the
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
  confirmBusy: typeof confirm.busy === 'string' && confirm.busy ? confirm.busy : undefined,
  resumeIfNotRunning: confirm.resume === true,
  confirmCommands: true,
  ...(target.typed ? { foreign: [] } : {}),
});

export const deliverRemoteReply = (
  target: RemoteReplyTarget,
  text: string,
  confirm: RemoteReplyConfirm = {},
  deliver: (t: ReplyTarget, text: string) => Promise<ReplyResult> = deliverReply,
): Promise<RemoteReplyResult> => deliver(toReplyTarget(target, confirm), text);
