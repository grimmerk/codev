/**
 * Did a session's `/loop` stop without anybody ending it? Read from the
 * session's own transcript: no hook and no running CodeV needed.
 *
 * A dynamic `/loop` lives from one ScheduleWakeup call to the next, and that
 * wake-up exists only inside the Claude Code process that armed it (measured
 * 2026-12-19 on 2.1.353: it does not fire after a kill and `--resume`). So a
 * loop has died when
 *   - its last wake-up came due after the process had ended
 *     (`died-before-wake`), or
 *   - the wake-up fired and that turn ended in an API error, usually the
 *     usage limit, and nothing armed another one (`wake-failed:<error>`).
 *
 * Never reported:
 *   - CronCreate loops: Claude Code restores those itself on `--resume`, so a
 *     restart would run them twice. A CronCreate does not cancel a waiting
 *     wake-up (measured 2026-12-22 on 2.1.355), so it hides no loop either;
 *   - a loop somebody ended: ScheduleWakeup `stop`, a woken turn that
 *     finished without arming another, or a prompt after the wake-up was due;
 *   - a ScheduleWakeup that was refused (a hook, a permission rule, the
 *     classifier): it never armed anything, so the call before it counts;
 *   - a wake-up set outside a `/loop` (`outsideLoop`).
 *
 * The transcript cannot tell a dead loop from one whose process is still
 * waiting; `loopState` adds that from the session's registration.
 *
 * Used by `codev session loops` and by the reopen checklist
 * (claude-session-utility.ts). Imports nothing outside src/cli.
 */

import { listUnsent } from './scheduled-send';
import { scanLinesBackward } from './session-transcript';

export interface PendingLoop {
  /** `died-before-wake` or `wake-failed:<api error>`. */
  reason: string;
  /** What starts it again: `/loop …`, as first given. */
  command: string;
  armedAt: number;
  /** When the wake-up that never continued was due. Epoch ms, like `armedAt`. */
  dueAt: number;
}

/** A scheduled prompt this close before the due time counts as the wake-up. */
const SLACK_MS = 60 * 1000;
/**
 * No wake-up is due later than this after it was armed. Claude Code clamps
 * the delay to one hour; the second hour is margin.
 */
const LONGEST_WAIT_MS = 2 * 60 * 60 * 1000;
/**
 * A loop due longer ago than this is shown but not offered for a restart: a
 * week covers a holiday or a long weekend after a reboot, and by then whoever
 * wanted the loop has restarted it or no longer needs it.
 */
export const OLD_LOOP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Added to the command when a loop is restarted. The conversation still says
 * that a wake-up is scheduled, and without this a model can take the command
 * for a repeat and arm nothing ("already scheduled for 21:28"). Measured
 * 2026-12-22 on Haiku 5.5, on forks of a session that had declined once: 0 of
 * 9 armed a wake-up without the note, 0 of 9 with the same said through
 * `--append-system-prompt`, 6 of 6 with this. Worded to stay true later: the
 * model may carry it into the loop's next prompts (1 of 12 did).
 */
export const RESTART_NOTE =
  "(Restarted by CodeV after the session's process ended. Wake-ups armed before" +
  ' the restart are gone; only one armed after it counts.)';

/** The command that starts the loop again, from the wake-up's own prompt. Pure. */
export const loopCommand = (prompt: unknown): string => {
  const p = (typeof prompt === 'string' ? prompt : '')
    .split(RESTART_NOTE)
    .join('')
    .trim();
  if (!p || p === '<<autonomous-loop-dynamic>>' || p === '<<autonomous-loop>>')
    return '/loop';
  return /^\/loop(\s|$)/.test(p) ? p : `/loop ${p}`;
};

/**
 * What to submit to start the loop again: its command and the note above. A
 * bare `/loop` goes alone, since any text after it would become its task. Pure.
 */
export const restartPrompt = (command: string): string =>
  command === '/loop' ? command : `${command}\n\n${RESTART_NOTE}`;

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

const msOf = (r: Json): number => {
  const t = typeof r?.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/**
 * The rule as a visitor for lines handed over from the LAST one back;
 * `visit` returns true once the answer is known. Pure.
 */
export const createLoopVisitor = () => {
  let answer: PendingLoop | null = null;
  /** Error of the newest reply: null when it was a normal one, undefined before any. */
  let lastError: string | null | undefined;
  let newestPrompt = 0;
  /** Newest prompt that Claude Code did not submit by itself on a schedule. */
  let newestUnscheduled = 0;
  /**
   * When scheduled prompts came in, newest first: wake-ups, and CronCreate's.
   * A restart by CodeV stands in for the wake-up that never came, so one that
   * hits the usage limit leaves the loop to be offered again.
   */
  const fired: number[] = [];
  /** Newest reply that ended a turn normally. */
  let completedAt = 0;
  const results = new Map<string, { refused: boolean; detail: Json }>();

  const settle = (call: Json, armedAt: number): boolean => {
    const input = call.input ?? {};
    const detail = results.get(call.id)?.detail;
    if (input.stop || detail?.stopped || detail?.outsideLoop === true)
      return true;
    // What Claude Code answered it had scheduled, else the delay asked for.
    const dueAt =
      typeof detail?.scheduledFor === 'number' && detail.scheduledFor > 0
        ? detail.scheduledFor
        : armedAt + (Number(input.delaySeconds) || 0) * 1000;
    const loop = { command: loopCommand(input.prompt), armedAt, dueAt };
    // The oldest one: a later one is a CronCreate job's, not this wake-up.
    const wokeAt = fired.filter((t) => t >= dueAt - SLACK_MS).pop();
    if (wokeAt === undefined) {
      // A prompt while it waited changes nothing; one after it was due does.
      if (newestUnscheduled < dueAt) {
        answer = { reason: 'died-before-wake', ...loop };
      }
    } else if (lastError && completedAt < wokeAt) {
      answer = { reason: `wake-failed:${lastError}`, ...loop };
    }
    return true;
  };

  const visit = (line: string): boolean => {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"'))
      return false;
    let r: Json;
    try {
      r = JSON.parse(line);
    } catch {
      return false;
    }
    // A subagent's records are not this session's loop.
    if (!r || r.isSidechain) return false;
    const at = msOf(r);
    const content = r.message?.content;
    const parts: Json[] = Array.isArray(content) ? content : [];
    if (r.type === 'user') {
      const answers = parts.filter((x) => x?.type === 'tool_result');
      for (const x of answers) {
        results.set(x.tool_use_id, {
          refused: x.is_error === true,
          detail: r.toolUseResult,
        });
      }
      if (answers.length === 0) {
        newestPrompt = Math.max(newestPrompt, at);
        const isRestart = (
          typeof content === 'string' ? [content] : parts.map((x) => x?.text)
        ).some((t) => typeof t === 'string' && t.includes(RESTART_NOTE));
        if (r.turnOrigin === 'scheduled' || isRestart) fired.push(at);
        else newestUnscheduled = Math.max(newestUnscheduled, at);
      }
    } else if (r.type === 'assistant') {
      if (lastError === undefined) {
        lastError = r.isApiErrorMessage
          ? String(r.apiError || r.error || 'unknown')
          : null;
      }
      if (!r.isApiErrorMessage && r.message?.stop_reason === 'end_turn') {
        completedAt = Math.max(completedAt, at);
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        const x = parts[i];
        if (x?.type !== 'tool_use' || x.name !== 'ScheduleWakeup') continue;
        if (results.get(x.id)?.refused) continue;
        return settle(x, at);
      }
    }
    // Any wake-up armed before this was due before the newest prompt, so its
    // loop went on or was ended. Only a failed last reply needs a look
    // further back. This is what keeps the scan to a transcript's end.
    return lastError === null && at > 0 && at < newestPrompt - LONGEST_WAIT_MS;
  };

  return { visit, result: () => answer };
};

/** The loop this transcript ends with, dead or still waiting; null when there is none. */
export const readPendingLoop = (
  file: string,
  chunkBytes?: number,
): PendingLoop | null => {
  const v = createLoopVisitor();
  try {
    scanLinesBackward(file, v.visit, chunkBytes);
  } catch {
    return null;
  }
  return v.result();
};

/**
 * - `waiting`: the running process armed the wake-up, so the loop is alive;
 * - `resume-scheduled`: another program has scheduled a message that will
 *   continue the session (`RESUME_KEY`, `codev session scheduled`), and a
 *   restart as well would run the work twice;
 * - `pending`: it stopped, and nothing will continue it.
 */
export type LoopState = 'pending' | 'waiting' | 'resume-scheduled';

/**
 * `live` is every running registration of the session, none when it is not
 * running: two processes can have resumed one session, and any of them may
 * hold the wake-up.
 * Compared with the registration's `startedAt`, not the process's start: a
 * background session can run in a process forked long before (measured
 * 2026-12-22: 1 h 38 min). A file without `startedAt` (0) counts as waiting — a
 * wrong "waiting" costs a click, a wrong "pending" a second loop. Pure.
 */
export const loopState = (
  loop: PendingLoop,
  sessionId: string,
  live: { startedAt: number }[],
  resumeScheduled: ReadonlySet<string>,
): LoopState => {
  if (resumeScheduled.has(sessionId)) return 'resume-scheduled';
  if (
    loop.reason === 'died-before-wake' &&
    live.some((r) => loop.armedAt >= r.startedAt)
  ) {
    return 'waiting';
  }
  return 'pending';
};

/**
 * The key of a scheduled send that continues a session:
 * `codev session send --at <time> --key resume:<session id> …`. Any program
 * may set it (a hook that pauses sessions, a script); CodeV then leaves that
 * session's loop to the message.
 */
export const RESUME_KEY = 'resume:';
/** What the first program that did this used, before the key was documented (until 1.0.105). */
const RESUME_KEYS = [RESUME_KEY, 'quiet-guard:'];

/** Sessions with a scheduled resume that is still to be sent. */
export const scheduledResumes = (scheduleDir: string, now: Date): Set<string> =>
  new Set(
    listUnsent(scheduleDir, now)
      .map((e) => e.key ?? '')
      .flatMap((k) => RESUME_KEYS.filter((p) => k.startsWith(p)).map((p) => k.slice(p.length))),
  );

export const isOldLoop = (
  loop: Pick<PendingLoop, 'dueAt'>,
  now: number,
): boolean => now - loop.dueAt > OLD_LOOP_MS;

/** `the usage limit was reached`-style wording for a reason. Pure. */
export const describeLoopReason = (reason: string): string =>
  reason.startsWith('wake-failed:')
    ? `its wake-up failed (${reason.slice('wake-failed:'.length)})`
    : 'the session ended before its next wake-up';
