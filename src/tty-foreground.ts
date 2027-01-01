/**
 * Who owns a terminal's keyboard right now — checked immediately before
 * CodeV types into a terminal, because typing goes to the terminal's
 * FOREGROUND process group, not to the process CodeV looked up.
 *
 * A terminal holding a claude session can also hold a shell: Ctrl-Z
 * suspends claude (state `T`) and gives the foreground back to the shell,
 * and when claude exits the shell is foreground again. The session's status
 * file still says `idle` in both cases, so without this check a reply would
 * be pasted into the shell and the Enter would run it — every line of it.
 *
 * One `ps -t <tty> -o pid=,stat=,tpgid=,pgid=,comm=` answers it: a process
 * is in the foreground when its process group (`pgid`) is the terminal's
 * foreground group (`tpgid`). Measured 2026-12-10 on macOS (ps from
 * Darwin 27): a running claude reads `S+` with pgid == tpgid == its pid; its
 * login shell on the same tty has its own pgid; a job suspended with Ctrl-Z
 * reads `T` and tpgid is the shell's pgid.
 *
 * The verdicts are pure; `readTtyProcs` is the one call to the OS.
 */
import { execFile } from 'child_process';

export interface TtyProc {
  pid: number;
  /** `ps` STAT, e.g. `S+`, `T`, `Ss`. */
  stat: string;
  /** The terminal's foreground process group. */
  tpgid: number;
  pgid: number;
  comm: string;
}

/** Output of `ps -t <tty> -o pid=,stat=,tpgid=,pgid=,comm=`. Pure. */
export const parseTtyPs = (out: string): TtyProc[] => {
  const procs: TtyProc[] = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\S+)\s+(-?\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    procs.push({
      pid: Number(m[1]),
      stat: m[2],
      tpgid: Number(m[3]),
      pgid: Number(m[4]),
      comm: m[5].trim(),
    });
  }
  return procs;
};

export type ForegroundVerdict =
  | { ok: true }
  | { ok: false; reason: 'gone' | 'stopped' | 'background'; message: string };

const isStopped = (stat: string): boolean => /[TZ]/.test(stat);

/** What holds the foreground, for a message: `zsh`, `vim`. */
export const foregroundName = (procs: TtyProc[]): string => {
  const fg = procs.find((p) => p.pgid === p.tpgid && p.tpgid > 0);
  if (!fg) return '';
  const base = fg.comm.split('/').pop() || fg.comm;
  return base.replace(/^-/, '');
};

/**
 * May text typed into this terminal reach the process `pid`? Only when it
 * is on the terminal, not stopped, and in the foreground group. Pure.
 */
export const foregroundVerdict = (procs: TtyProc[], pid: number): ForegroundVerdict => {
  const p = procs.find((x) => x.pid === pid);
  if (!p) {
    return { ok: false, reason: 'gone', message: 'The session’s process is no longer on its terminal (it exited); nothing was sent.' };
  }
  if (isStopped(p.stat)) {
    return {
      ok: false,
      reason: 'stopped',
      message: 'The session is suspended (Ctrl-Z), so its terminal is at a shell prompt that would run the text as commands; nothing was sent.',
    };
  }
  if (p.pgid !== p.tpgid) {
    const fg = foregroundName(procs);
    return {
      ok: false,
      reason: 'background',
      message: `Something else${fg ? ` (${fg})` : ''} has the keyboard of the session’s terminal, so the text would go there; nothing was sent.`,
    };
  }
  return { ok: true };
};

/** `ttys012` and `/dev/ttys012` → `ttys012`, which is what `ps -t` takes. */
const bareTty = (tty: string): string => tty.replace(/^\/dev\//, '');

/**
 * The processes on `tty`. Rejects when `ps` fails or times out; an empty
 * list means nothing is on the terminal (ps exits 1 and prints nothing).
 */
export const readTtyProcs = (tty: string, timeoutMs = 3000): Promise<TtyProc[]> =>
  new Promise((resolve, reject) => {
    const name = bareTty(tty);
    if (!/^tty[a-z0-9]+$/.test(name)) {
      reject(new Error(`not a terminal name: ${tty}`));
      return;
    }
    execFile(
      'ps',
      ['-t', name, '-o', 'pid=,stat=,tpgid=,pgid=,comm='],
      { encoding: 'utf-8', timeout: timeoutMs },
      (err, stdout) => {
        // `ps -t` with no matching process exits 1 with empty output: a real
        // answer ("nobody there"). Anything else that failed is not.
        if (err && (stdout || '').trim() === '' && (err as unknown as { code?: unknown }).code === 1) {
          resolve([]);
          return;
        }
        if (err) {
          reject(err);
          return;
        }
        resolve(parseTtyPs(stdout || ''));
      },
    );
  });
