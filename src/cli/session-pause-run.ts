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

import { queueDir, QueueState, readQueue, Stopped, waitingFor } from './queue';
import { scheduleDir, writeJsonAtomic } from './scheduled-send';
import { programName } from './session-load';
import type { LoadFacts, RunPs } from './session-load-read';
import {
  ancestorsOf,
  parsePaused,
  parsePauseTable,
  PAUSE_LISTING_ARGS,
  PausedLook,
  PausedProcess,
  PausedRecord,
  PausePlan,
  PauseProcess,
  PauseTable,
  planPause,
  reconcile,
  stoppedIn,
  toContinue,
  toStop,
  withoutProcesses,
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
  registrations: () => Pick<Registration, 'pid' | 'procStart' | 'sessionId'>[];
  signal: (pid: number, signal: 'SIGSTOP' | 'SIGCONT') => void;
  /** ms since 1970. */
  now: () => number;
  /** This process, and its user. */
  self: number;
  uid: number;
  /** `codev queue` now; null when it cannot be read. */
  queue: () => Pick<QueueState, 'running' | 'waiting'> | null;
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
  queue: () => {
    try {
      return readQueue(queueDir(process.env, process.getuid()), Date.now());
    } catch {
      return null;
    }
  },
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
  /** Told to, and not there yet: at work in the system, which lets it stop only afterwards. */
  stopping: { pid: number; name: string }[];
  /** As in `PausedLook`. */
  queueWaits: number | null;
  plan: PausePlan;
}

/** How often to look for programs that were started while the others were being stopped. */
const EXTRA_ROUNDS = 3;
const LOCK_WAIT_MS = 30_000;
/** No pause takes this long: the owner's number is another process's by now. */
const LOCK_DEAD_MS = 5 * 60_000;
/** Older than this when the signals are due, a listing is taken again. */
const OLD_LISTING_MS = 2000;

interface Listing {
  table: PauseTable;
  /** Before and after `ps` ran. */
  takenAt: number;
  doneAt: number;
}
type Update = (change: (records: PausedRecord[]) => PausedRecord[]) => Promise<void>;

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
  const acquire = async (waitMs: number): Promise<string> => {
    for (let waited = 0; ; waited += 100) {
      const text = `${process.pid} ${deps.now()} ${crypto.randomBytes(8).toString('hex')}`;
      if (tryLock(text)) return text;
      clearDeadLock();
      if (waited >= waitMs) throw new Error('another pause or continue is still at work; try again in a moment');
      await deps.wait(100);
    }
  };
  const isOurs = (text: string): boolean => {
    try {
      return fs.readFileSync(lock, 'utf-8') === text;
    } catch {
      return false;
    }
  };
  /**
   * `update` is the only way to write. A run that was asleep for minutes (it
   * was stopped itself, or the Mac slept) is taken for dead, and another one
   * writes meanwhile. So each write first makes sure of the lock and then
   * changes what the file says at that moment, never what was read before.
   */
  const locked = async <T>(work: (update: Update) => Promise<T>, waitMs = LOCK_WAIT_MS): Promise<T> => {
    let text = await acquire(waitMs);
    try {
      return await work(async (change) => {
        if (!isOurs(text)) text = await acquire(LOCK_WAIT_MS);
        const before = read();
        const after = change(before);
        if (JSON.stringify(after) !== JSON.stringify(before)) writeJsonAtomic(deps.file, { version: 1, paused: after });
      });
    } finally {
      if (isOurs(text)) unlinkQuiet(lock);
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

  const listing = async (): Promise<Listing> => {
    const takenAt = deps.now();
    const table = parsePauseTable(await deps.ps(PAUSE_LISTING_ARGS));
    if (table.size === 0) throw new Error('ps listed no processes');
    return { table, takenAt, doneAt: deps.now() };
  };
  const startOf = (r: Pick<Registration, 'procStart'>): string => r.procStart.replace(/\s+/g, ' ').trim();
  /** To leave alone. A registration without a start time proves nothing, but may be this process's. */
  const registeredIn = (table: PauseTable): Set<number> =>
    new Set(deps.registrations().filter((r) => table.has(r.pid) && (!r.procStart || table.get(r.pid)?.start === startOf(r))).map((r) => r.pid));
  /** A process that ended in between is no failure. */
  const send = (pid: number, signal: 'SIGSTOP' | 'SIGCONT'): void => {
    try {
      deps.signal(pid, signal);
    } catch {
      // The listing afterwards says what is stopped and what is not.
    }
  };

  const queueWaits = (stopped: readonly Stopped[]): number | null => {
    const queue = stopped.length ? deps.queue() : null;
    return queue && waitingFor(queue, stopped);
  };

  return {
    /** What the file says, without asking whether it is still so. Throws when it cannot be read. */
    recorded: read,

    plan: (facts: LoadFacts, root: Pick<PauseRoot, 'pid'>): PausePlan => planPause(facts, root.pid, deps.self),

    /** Stops what `plan` names and what was started below it meanwhile. */
    pause: async (facts: LoadFacts, root: PauseRoot): Promise<PauseOutcome> => {
      const plan = planPause(facts, root.pid, deps.self);
      if (plan.processes.length === 0) return { stopped: [], stopping: [], queueWaits: null, plan };
      return locked(async (update) => {
        const planned = new Map(plan.processes.map((p) => [p.pid, p.start]));
        const names = new Map(plan.processes.map((p) => [p.pid, p.name]));
        const told = new Map<number, PauseProcess>();
        const noted: PausedProcess[] = [];
        const nameOf = (p: PauseProcess) => names.get(p.pid) ?? programName(p.comm);
        const named = (list: PauseProcess[]) => list.map((p) => ({ pid: p.pid, name: nameOf(p) }));
        let seen = await listing();
        for (let round = 0; round <= EXTRA_ROUNDS; round++) {
          const next = toStop(seen.table, planned, registeredIn(seen.table), deps.self, deps.uid, facts.services).filter((p) => told.get(p.pid)?.start !== p.start);
          if (next.length === 0) break;
          const at = deps.now();
          const { table: then } = seen;
          const notes = next.map((p) => ({ pid: p.pid, start: p.start, name: nameOf(p), at, above: ancestorsOf(then, p.pid) }));
          noted.push(...notes);
          await update((records) =>
            withPaused(records, {
              sessionId: root.sessionId,
              sessionPid: root.pid,
              sessionStart: root.start,
              pausedAt: at,
              processes: notes,
            }),
          );
          // Asleep in between, or waiting for the lock: the numbers can mean others by now.
          const { table } = deps.now() - seen.doneAt > OLD_LISTING_MS ? await listing() : seen;
          for (const p of next) {
            if (table.get(p.pid)?.start !== p.start) continue;
            send(p.pid, 'SIGSTOP');
            told.set(p.pid, p);
            // What it starts belongs to it, also in the next round.
            planned.set(p.pid, p.start);
          }
          try {
            seen = await listing();
          } catch {
            // They are written down: said as told, since nobody saw them stop.
            return { stopped: [], stopping: named([...told.values()]), queueWaits: queueWaits(noted), plan };
          }
        }
        await update((records) => reconcile(records, seen.table, seen.takenAt));
        const alive = [...told.values()].filter((p) => seen.table.get(p.pid)?.start === p.start);
        return {
          stopped: named(alive.filter((p) => stoppedIn(seen.table, p))),
          stopping: named(alive.filter((p) => !stoppedIn(seen.table, p))),
          queueWaits: queueWaits(noted.filter((n) => alive.some((p) => p.pid === n.pid && p.start === n.start))),
          plan,
        };
      });
    },

    /** Continues what these records name, and nothing else; what is still stopped afterwards stays written down. */
    unpause: async (chosen: readonly PausedRecord[]): Promise<{ continued: { pid: number; name: string }[]; stillStopped: number }> => {
      if (chosen.length === 0) return { continued: [], stillStopped: 0 };
      return locked(async (update) => {
        const { table } = await listing();
        // Still in the file: another CodeV may have continued it, and somebody else stopped it since.
        const written = new Map(read().flatMap((r) => r.processes).map((p) => [`${p.pid} ${p.start}`, p]));
        const mine = chosen.flatMap((r) => r.processes).flatMap((p) => written.get(`${p.pid} ${p.start}`) ?? []);
        const told = toContinue(table, mine, deps.uid);
        for (const p of told) send(p.pid, 'SIGCONT');
        if (told.length) await deps.wait(100); // the state in the listing follows a moment later
        const after = told.length ? (await listing()).table : table;
        const continued = told.filter((p) => !stoppedIn(after, p));
        const done = new Set(continued.map((p) => p.pid));
        await update((records) => withoutProcesses(records, mine.filter((p) => done.has(p.pid))));
        const names = new Map(mine.map((p) => [p.pid, p.name]));
        return { continued: continued.map((p) => ({ pid: p.pid, name: names.get(p.pid) ?? '' })), stillStopped: told.length - continued.length };
      });
    },

    /** What is paused now. Without a record nothing is started for it, not even `ps`. */
    paused: async (): Promise<PausedLook[]> => {
      if (read().length === 0) return [];
      const { table, takenAt } = await listing();
      const tidy = (records: readonly PausedRecord[]) => reconcile(records, table, takenAt);
      const count = (records: readonly PausedRecord[]) => records.reduce((n, r) => n + r.processes.length, 0);
      const records = read();
      const kept = tidy(records);
      if (count(kept) < count(records)) {
        // When nobody is at work on it; the next look does it otherwise.
        await locked((update) => update(tidy), 0).catch((): void => undefined);
      }
      const registrations = deps.registrations();
      return kept.map((r) => ({
        ...r,
        stopping: r.processes.filter((p) => !stoppedIn(table, p)).length,
        queueWaits: queueWaits(r.processes),
        sessionNow:
          table.get(r.sessionPid)?.start === r.sessionStart
            ? registrations.find((g) => g.pid === r.sessionPid && startOf(g) === r.sessionStart)?.sessionId ?? r.sessionId
            : null,
      }));
    },
  };
};

export type Pauser = ReturnType<typeof createPauser>;
