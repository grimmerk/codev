/**
 * The remote page's reply box goes through this one function, so wiring in
 * the real delivery is a change to this file only.
 *
 * TODO(session-reply): `src/session-reply.ts` (a parallel PR) exports
 * `deliverReply(target, text): Promise<{ ok: boolean; via: string; message: string }>`.
 * Once it is on this branch, import it here, map `RemoteReplyTarget` to its
 * target type, set `REPLY_AVAILABLE = true`, and return its result. Until
 * then the reply box renders disabled and this refuses.
 */

export interface RemoteReplyTarget {
  sessionId: string;
  /** The session's project directory. */
  project: string;
  accountLabel?: string;
  /** The running process, when the `ps` join found one. */
  pid?: number;
  tty?: string | null;
}

export interface RemoteReplyResult {
  ok: boolean;
  via: string;
  message: string;
}

export const REPLY_AVAILABLE = false;
export const REPLY_UNAVAILABLE_MESSAGE = 'reply needs the session-reply module';

export const deliverRemoteReply = async (
  _target: RemoteReplyTarget,
  _text: string,
): Promise<RemoteReplyResult> => ({
  ok: false,
  via: 'none',
  message: REPLY_UNAVAILABLE_MESSAGE,
});
