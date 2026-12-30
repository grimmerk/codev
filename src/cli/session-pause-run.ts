/**
 * Pauses and continues what a session started, and remembers it: the signals
 * and the file behind session-pause.ts.
 *
 * Paused programs do not go on by themselves, whatever happens to CodeV. So
 * they are written down BEFORE the signal, in one file that the app and the
 * command share, and leave it only after the listing shows that they run
 * again or are gone. Whoever changes the file holds its lock for the whole of
 * the work: a reader that tidied up between the note and the signal would
 * forget programs that are about to stop.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { scheduleDir, writeJsonAtomic } from './scheduled-send';
import { programName } from './session-load';
import type { LoadFacts, RunPs } from './session-load-read';
import {
  isStopped,
  parsePaused,
  parsePauseTable,
  PAUSE_LISTING_ARGS,
  PausedRecord,
  PausePlan,
  PauseProcess,
  PauseTable,
  planPause,
  reconcile,
  toContinue,
  toStop,
  withPaused,
} from './session-pause';
import type { Registration } from './session-self';

/** Beside the other stores: `~/.config/codev`, a test instance's own (CODEV_INSTANCE) otherwise. */
export const pausedFile = (env: Record<string, string | undefined> = process.env, home: string = os.homedir()): string =>
  path.join(path.dirname(scheduleDir({ CODEV_INSTANCE: env.CODEV_INSTANCE }, home)), 'paused-programs.json');

export interface PauseDeps {
  file: string;
  ps: RunPs;
  /** Every registration file of every account, as for the load. */
  registrations: () => Pick<Registration, 'pid' | 'procStart'>[];
  signal: (pid: number, signal: 'SIGSTOP' | 'SIGCONT') => void;
  /** ms since 1970. */
  now: () => number;
  /** This process, and its user. */
  self: number;
  uid: number;
  wait: (ms: number) => Promise<void>;
}

export const realPauseDeps = (ps: RunPs, registrations: PauseDeps['registrations']): PauseDeps => ({
  file: pausedFile(),
  ps,
  registrations,
  signal: (pid, signal) => {
    process.kill(pid, signal);
  },
  now: () => Date.now(),
  self: process.pid,
  uid: process.getuid?.() ?? -1,
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
});

export interface PauseRoot {
  pid: number;
  start: string;
  sessionId: string;
}

export interface PauseOutcome {
  /** What is stopped now of what this call told to stop. */
  stopped: { pid: number; name: string }[];
  plan: PausePlan;
}

/** How often to look for programs that were started while the others were being stopped. */
const EXTRA_ROUNDS = 3;
const LOCK_WAIT_MS = 30_000;
/** No pause takes this long: the owner's number is another process's by now. */
const LOCK_DEAD_MS = 5 * 60_000;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0); // asks only, sends nothing
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const unlinkQuiet = (file: string): void => {
  try {
    fs.unlinkSync(file);
  } catch {
    // already gone
  }
};

export const createPauser = (deps: PauseDeps) => {
  const lock = `${deps.file}.lock`;

  /** Links a complete file into place, so that nobody ever reads an empty lock. */
  const tryLock = (text: string): boolean => {
    const own = `${lock}.${crypto.randomBytes(4).toString('hex')}`;
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(own, text, { flag: 'wx', mode: 0o600 });
    try {
      fs.linkSync(own, lock);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      return false;
    } finally {
      unlinkQuiet(own);
    }
  };
  /** Takes away the lock of a run that died. Two can find it dead at once: only one rename moves it, and a fresh one is put back. */
  const clearDeadLock = (): void => {
    let seen: string;
    try {
      seen = fs.readFileSync(lock, 'utf-8');
    } catch {
      return;
    }
    const [pid, at] = seen.split(' ').map(Number);
    if (isAlive(pid) && deps.now() - at < LOCK_DEAD_MS) return;
    const aside = `${lock}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.renameSync(lock, aside);
      if (fs.readFileSync(aside, 'utf-8') !== seen) fs.linkSync(aside, lock);
    } catch {
      // another run was first
    }
    unlinkQuiet(aside);
  };
  const locked = async <T>(work: () => Promise<T>, waitMs = LOCK_WAIT_MS): Promise<T> => {
    const text = `${process.pid} ${deps.now()} ${crypto.randomBytes(8).toString('hex')}`;
    for (let waited = 0; !tryLock(text); waited += 100) {
      clearDeadLock();
      if (waited >= waitMs) throw new Error('another pause or continue is still at work; try again in a moment');
      await deps.wait(100);
    }
    try {
      return await work();
    } finally {
      try {
        if (fs.readFileSync(lock, 'utf-8') === text) fs.unlinkSync(lock);
      } catch {
        // already gone
      }
    }
  };

  const read = (): PausedRecord[] => {
    let text: string;
    try {
      text = fs.readFileSync(deps.file, 'utf-8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error(`cannot read ${deps.file} (${(e as NodeJS.ErrnoException).code})`);
    }
    let records: PausedRecord[] | null = null;
    try {
      records = parsePaused(JSON.parse(text));
    } catch {
      // said below
    }
    if (!records) throw new Error(`cannot understand ${deps.file}: it says which programs are paused, so nothing is changed`);
    return records;
  };
  const write = (records: PausedRecord[]): void => writeJsonAtomic(deps.file, { version: 1, paused: records });

  const listing = async (): Promise<PauseTable> => {
    const table = parsePauseTable(await deps.ps(PAUSE_LISTING_ARGS));
    if (table.size === 0) throw new Error('ps listed no processes');
    return table;
  };
  const registeredIn = (table: PauseTable): Set<number> =>
    new Set(deps.registrations().filter((r) => table.get(r.pid)?.start === r.procStart.replace(/\s+/g, ' ').trim()).map((r) => r.pid));
  /** A process that ended in between is no failure. */
  const send = (pid: number, signal: 'SIGSTOP' | 'SIGCONT'): void => {
    try {
      deps.signal(pid, signal);
    } catch {
      // The listing afterwards says what is stopped and what is not.
    }
  };

  return {
    /** What the file says, without asking whether it is still so. Throws when it cannot be read. */
    recorded: read,

    plan: (facts: LoadFacts, root: Pick<PauseRoot, 'pid'>): PausePlan => planPause(facts, root.pid, deps.self),

    /** Stops what `plan` names and what was started below it meanwhile. */
    pause: async (facts: LoadFacts, root: PauseRoot): Promise<PauseOutcome> => {
      const plan = planPause(facts, root.pid, deps.self);
      if (plan.processes.length === 0) return { stopped: [], plan };
      return locked(async () => {
        const planned = new Map(plan.processes.map((p) => [p.pid, p.start]));
        const names = new Map(plan.processes.map((p) => [p.pid, p.name]));
        const told = new Map<number, PauseProcess>();
        const nameOf = (p: PauseProcess) => names.get(p.pid) ?? programName(p.comm);
        let table = await listing();
        let records = reconcile(read(), table, deps.now()).keep;
        for (let round = 0; round <= EXTRA_ROUNDS; round++) {
          const next = toStop(table, planned, registeredIn(table), deps.self, deps.uid).filter((p) => told.get(p.pid)?.start !== p.start);
          if (next.length === 0) break;
          records = withPaused(records, {
            sessionId: root.sessionId,
            sessionPid: root.pid,
            sessionStart: root.start,
            pausedAt: deps.now(),
            processes: next.map((p) => ({ pid: p.pid, start: p.start, name: nameOf(p), at: deps.now() })),
          });
          write(records);
          for (const p of next) {
            send(p.pid, 'SIGSTOP');
            told.set(p.pid, p);
            // What it starts belongs to it, also in the next round.
            planned.set(p.pid, p.start);
          }
          try {
            table = await listing();
          } catch {
            // They are stopped and written down: said as told, not as seen.
            return { stopped: [...told.values()].map((p) => ({ pid: p.pid, name: nameOf(p) })), plan };
          }
        }
        write(reconcile(records, table, deps.now()).keep);
        const stopped = [...told.values()].filter((p) => {
          const q = table.get(p.pid);
          return q?.start === p.start && isStopped(q);
        });
        return { stopped: stopped.map((p) => ({ pid: p.pid, name: nameOf(p) })), plan };
      });
    },

    /** Continues what the chosen records name; what is still stopped afterwards stays written down. */
    unpause: async (which: (r: PausedRecord) => boolean): Promise<{ continued: { pid: number; name: string }[]; stillStopped: number }> =>
      locked(async () => {
        const table = await listing();
        const records = reconcile(read(), table, deps.now()).keep;
        const names = new Map(records.flatMap((r) => r.processes).map((p) => [p.pid, p.name]));
        const told = toContinue(table, records.filter(which), deps.uid);
        for (const p of told) send(p.pid, 'SIGCONT');
        if (told.length) await deps.wait(100); // the state in the listing follows a moment later
        const after = told.length ? await listing() : table;
        const stopped = new Set(told.filter((p) => after.get(p.pid)?.start === p.start && isStopped(after.get(p.pid) ?? p)).map((p) => p.pid));
        const toldPids = new Set(told.map((p) => p.pid));
        write(
          records
            .map((r) => ({ ...r, processes: r.processes.filter((p) => !toldPids.has(p.pid) || stopped.has(p.pid)) }))
            .filter((r) => r.processes.length > 0),
        );
        return {
          continued: told.filter((p) => !stopped.has(p.pid)).map((p) => ({ pid: p.pid, name: names.get(p.pid) ?? '' })),
          stillStopped: stopped.size,
        };
      }),

    /** What is paused now. Without a record nothing is started for it, not even `ps`. */
    paused: async (): Promise<PausedRecord[]> => {
      if (read().length === 0) return [];
      const table = await listing();
      const seen = reconcile(read(), table, deps.now());
      if (seen.keep.length < read().length) {
        // Tidied up when nobody is at work on it; the next look does it otherwise.
        await locked(async () => write(reconcile(read(), await listing(), deps.now()).keep), 0).catch((): void => undefined);
      }
      return seen.shown;
    },
  };
};

export type Pauser = ReturnType<typeof createPauser>;
