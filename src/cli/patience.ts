/**
 * How long to wait for a program before giving up on it: longer on a busy
 * Mac. A fixed limit that is generous on a quiet one (a second for git, which
 * needs 20 ms) stops healthy programs when 200 others want the ten cores, and
 * what they would have said is then missing.
 */
import * as os from 'os';

/** A program that hangs must still be given up on. */
const MOST = 8;

/**
 * `ms` on a Mac with nothing to do; more by as many times as there is more to
 * run than cores. The highest of the three averages: after a storm programs
 * still start slowly, their memory having been swapped out (a `head | head`
 * took 5 to 11 s with a load of 27 in the last minute and 76 in the last 15).
 */
export const patience = (ms: number, load = Math.max(...os.loadavg()), cores = os.cpus().length): number =>
  Math.round(ms * Math.min(MOST, Math.max(1, load / Math.max(1, cores))));

/**
 * What a program said: its output, '' for one that ended with an error status
 * (grep finds nothing, git is in no repository), and null when it gave no
 * answer at all: stopped at the time limit, killed, never started, or cut off
 * at the buffer's size. Null is not "nothing found": keep what was known.
 */
export const answerOf = (error: unknown, stdout: unknown): string | null => {
  if (!error) return typeof stdout === 'string' ? stdout : '';
  const { killed, signal, code } = error as { killed?: unknown; signal?: unknown; code?: unknown };
  return !killed && !signal && typeof code === 'number' ? '' : null;
};

/**
 * A shell line's answer, waited for with patience. From 126 on it is the shell
 * that speaks: it found no such program, or could not start one.
 */
export const shellAnswer = (line: string, ms: number, maxBuffer = 1024 * 1024): Promise<string | null> =>
  new Promise((resolve) => {
    // Looked up at the call, as its callers did: tests put their own `exec` there.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('child_process').exec(line, { encoding: 'utf-8', timeout: patience(ms), maxBuffer }, (error: unknown, stdout: unknown) =>
      resolve(Number((error as { code?: unknown } | null)?.code) >= 126 ? null : answerOf(error, stdout)),
    );
  });
