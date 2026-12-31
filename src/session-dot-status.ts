import { PROGRAM_STATUS_SOURCE } from './program-status';

// A `working` status file that no hook has touched for this long is a
// session parked at a prompt Claude Code fires no hook for — the context-
// limit "new task? /clear …" prompt (issue #110) is the known case. Ten
// minutes is longer than any tool call this app has seen finish, and the
// cost of being wrong is one dot that is green a little early.
export const STALE_WORKING_SEC = 10 * 60;

/**
 * The dot colour for one status entry, with the stale-working rule applied.
 *
 * The rule is for hook entries only. A program-reported entry (OSC 7501,
 * the Term tab) is never stale: the program says when it stops working,
 * and the protocol has no heartbeat — a terminal must not require one
 * (spec, States). A ten-minute tool call is still working. Nor is one that
 * Claude Code itself confirms (`busy`, answered-status.ts).
 */
export const dotStatus = (
  v: { status?: string; timestamp?: number; source?: string; busy?: boolean } | string,
  nowSec: number = Date.now() / 1000,
): string => {
  if (typeof v !== 'object' || !v) return v as string;
  const status = v.status ?? '';
  if (
    status === 'working' &&
    !v.busy &&
    v.source !== PROGRAM_STATUS_SOURCE &&
    typeof v.timestamp === 'number' &&
    v.timestamp > 0 &&
    nowSec - v.timestamp > STALE_WORKING_SEC
  ) {
    return 'idle';
  }
  return status;
};

/** Every status entry through `dotStatus`. */
export const deriveDotStatuses = (raw: Record<string, any>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [id, v] of Object.entries(raw)) out[id] = dotStatus(v);
  return out;
};

export const sameStatuses = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};
