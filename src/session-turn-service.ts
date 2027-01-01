/** Whether a session's turn runs, for the app (cli/session-turn.ts has the rule). */
import { getScannableAccounts } from './accounts';
import { readAllRegistrations, RegisteredStart } from './cli/session-self';
import { createTurnStartReader, TurnState, turnState } from './cli/session-turn';
import { runningCheck } from './live-sessions';
import { dotStatus } from './session-dot-status';
import { readStatus } from './session-status-hooks';

const turnStart = createTurnStartReader();

const pidExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * A crashed session leaves its registration, and its pid can be another
 * program's now. The full rule (`isLive`) costs a `ps`, too much for every
 * poll: it is asked once per process, and after that only whether the pid
 * still exists.
 */
const verdicts = new Map<string, boolean>();
const isRunning = async (reg: RegisteredStart): Promise<boolean> => {
  if (!pidExists(reg.pid)) return false;
  const key = `${reg.pid}:${reg.procStart || reg.startedAt}`;
  const known = verdicts.get(key);
  if (known !== undefined) return known;
  const check = await runningCheck([reg.pid]);
  if (!check) return true; // `ps` could not answer: asked again next time
  if (verdicts.size > 500) verdicts.clear();
  verdicts.set(key, check(reg));
  return check(reg);
};

/** The registrations of this session's processes that run now. */
export const runningRegistrations = async (sessionId: string): Promise<ReturnType<typeof readAllRegistrations>> => {
  const mine = readAllRegistrations(getScannableAccounts()).filter((r) => r.sessionId === sessionId);
  const running = await Promise.all(mine.map(isRunning));
  return mine.filter((_, i) => running[i]);
};

export const readTurnState = async (sessionId: string, transcript: string): Promise<TurnState> => {
  const running = await runningRegistrations(sessionId);
  const entry = readStatus(sessionId);
  const hook = entry ? { working: dotStatus(entry) === 'working', atMs: entry.timestamp * 1000 } : null;
  return turnState(running, hook, () => turnStart(transcript));
};
