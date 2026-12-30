/**
 * What each process really takes of the memory: its footprint, which holds the
 * parts that macOS has compressed or moved out to the disk. `ps`'s resident
 * size leaves those out, and when memory runs short they are most of it.
 *
 * `top` prints it for every process, other users' too, at about 0.8 s of CPU:
 * taken when somebody asks or memory runs short, never every few seconds.
 */
import { execFile } from 'child_process';

/** Long: it is asked just when the Mac is at its slowest. At a load of 50 on 10 cores 20 s were not enough. */
const TOP_TIMEOUT_MS = 60_000;
export const FOOTPRINT_ARGS = ['-l', '1', '-stats', 'pid,mem'];

const KB: Record<string, number> = { B: 1 / 1024, K: 1, M: 1024, G: 1024 ** 2, T: 1024 ** 3 };

/** `top`'s rows: `97797  17M`; it can mark a number with `+` or `-` and a pid with `*`. kB by pid. */
export const parseFootprints = (out: string): Map<number, number> => {
  const found = new Map<number, number>();
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\*?\s+(\d+(?:\.\d+)?)([BKMGT])[+-]?\s*$/.exec(line);
    if (m) found.set(Number(m[1]), Number(m[2]) * KB[m[3]]);
  }
  return found;
};

export const runTop = (): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(
      'top',
      FOOTPRINT_ARGS,
      { encoding: 'utf-8', timeout: TOP_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } },
      (err, stdout) => (err ? reject(new Error(`top failed (${err.code ?? err.signal})`)) : resolve(stdout)),
    );
  });
