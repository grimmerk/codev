/**
 * Is the process that has a registration's number still the one that
 * wrote it? A session that crashed leaves its file, and its number goes to
 * another program: soon on a busy Mac, and at once after a restart. What the
 * file says (`waiting` at a prompt) is then said by nobody.
 *
 * The full rule (`isLive`) costs a `ps`, too much for a poll. So it is asked
 * once per registration, and after that only whether the number is in use. One
 * that was not in use once has ended, whoever gets the number afterwards.
 */
import { readProcessesAsync, RegisteredStart, runProcessListing } from './cli/session-self';
import { runningCheck } from './live-sessions';
import { pidAlive } from './term-program-status';

export interface RegisteredProcessDeps {
  alive: (pid: number) => boolean;
  /** `isLive` over a new listing; null when `ps` gave no answer. */
  check: (pids: number[]) => Promise<((reg: RegisteredStart) => boolean) | null>;
}

const REMEMBERED = 500;

export const createRegisteredProcess = ({ alive, check }: RegisteredProcessDeps) => {
  const verdicts = new Map<string, boolean>();
  const asked = new Map<string, Promise<void>>();
  /** Those that wait for the next question: one `ps` for all of a scan. */
  let batch: Map<string, RegisteredStart> | null = null;
  let answer: Promise<void> = Promise.resolve();

  const keep = (key: string, is: boolean): void => {
    if (verdicts.size > REMEMBERED) verdicts.clear();
    verdicts.set(key, is);
  };
  const keyOf = (r: RegisteredStart): string => `${r.pid}:${r.procStart || r.startedAt}`;

  const ask = (key: string, reg: RegisteredStart): Promise<void> => {
    const under = asked.get(key);
    if (under) return under;
    if (!batch) {
      const mine = new Map<string, RegisteredStart>();
      batch = mine;
      answer = Promise.resolve()
        .then(() => {
          batch = null;
          return check([...mine.values()].map((r) => r.pid));
        })
        .then(
          (isOwn) => mine.forEach((r, k) => isOwn && keep(k, isOwn(r))),
          () => undefined, // asked again at the next look
        )
        .then(() => mine.forEach((_, k) => asked.delete(k)));
    }
    batch.set(key, reg);
    asked.set(key, answer);
    return answer;
  };

  /** What is known now: undefined until `ps` has answered. */
  const known = (reg: RegisteredStart): boolean | undefined => {
    const key = keyOf(reg);
    if (verdicts.get(key) !== false && !alive(reg.pid)) keep(key, false);
    return verdicts.get(key);
  };

  return {
    /** For a poll that cannot wait: yes until `ps` has answered, since nearly every file is its process's own. */
    mayRun: (reg: RegisteredStart): boolean => {
      const is = known(reg);
      if (is === undefined) void ask(keyOf(reg), reg);
      return is ?? true;
    },
    runs: async (reg: RegisteredStart): Promise<boolean> => {
      if (known(reg) === undefined) await ask(keyOf(reg), reg);
      return known(reg) ?? true;
    },
  };
};

/** The app's one memory of it. */
export const registeredProcess = createRegisteredProcess({
  alive: pidAlive,
  // A listing of its own: a shared one can be older than a process that has just registered.
  check: (pids) => runningCheck(pids, (p) => readProcessesAsync(p, undefined, { listing: runProcessListing })),
});
