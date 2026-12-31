/**
 * One heavy command at a time on this Mac, or some together while there is
 * room (queue-room.ts): the rules and the files of `codev queue`. The program
 * that waits and runs is queue-run.ts, the command line is queue-cli.ts; why
 * it is built this way: docs/queue-design.md.
 *
 * There is no daemon. One folder holds everything:
 *
 *   <time>-<pid>-<random>.job  one file per job, waiting or running, locked by
 *                              its `codev queue run` for as long as it lives.
 *                              Lines of JSON: the job; then, when its turn
 *                              comes, {"runsSince"}; then {"commandPid","at"}.
 *   place-1 … place-8          locked while a job runs, one each.
 *   mutex                      locked for the moment in which a place is taken.
 *   turns.json                 when each class had its last turn.
 *   readings.json              what the first in line last saw of memory and CPU.
 *   <name>.hold                a pause, with its end.
 *   bell                       touched when something changed: waiters watch it.
 *
 * What counts is always the kernel's lock (kernel-lock.ts), never what a file
 * says: a job whose process is gone is not locked any more.
 */
import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { isLocked, tryLock, unlock } from './kernel-lock';
import {
  isReading,
  NoRoom,
  noRoomNow,
  Reading,
  withReading,
} from './queue-room';

export const QUEUE_DIR_ENV = 'CODEV_QUEUE_DIR';
export const MAX_SLOTS = 8;

export interface Job {
  id: string;
  /** Who: the folder, unless `--name` said otherwise. */
  name: string;
  /** Whose turn it is goes round the classes: the repository, unless `--class`. */
  class: string;
  /** The program only. Its arguments may hold a password, and nobody needs them here. */
  program: string;
  cwd: string;
  /** The `codev queue run` itself. */
  pid: number;
  /** The Claude Code session or the Codex thread that asked, when one did. */
  session?: string;
  /** Epoch ms. Not when it began to run: that is `runsSince`. */
  waitsSince: number;
  /** How long it means to run at most; counted from `runsSince`. */
  maxMs?: number;
  /** It may run beside this many others, itself included. 1: alone. */
  slots: number;
  /** Beside others only while the Mac has room for one more. */
  room?: boolean;
  /** Asks to go before the others; gets at most every second turn. */
  first?: boolean;
}

export interface Ticket extends Job {
  file: string;
  /** Epoch ms; undefined while it waits. */
  runsSince?: number;
  commandPid?: number;
  /** Its `codev queue run` was killed, the command goes on. */
  orphan?: boolean;
}

export interface Hold {
  name: string;
  /** Only this class pauses; undefined: everybody. */
  class?: string;
  reason: string;
  since: number;
  until: number;
  file: string;
}

export interface Turns {
  /** Class → epoch ms of its last turn. */
  classes: Record<string, number>;
  /** The same for turns that `first` jobs had. Apart, or a class that keeps sending those would keep its own other jobs waiting. */
  firsts?: Record<string, number>;
  lastWasFirst?: boolean;
}

export interface QueueState {
  running: Ticket[];
  /** By arrival, not by turn: see `inTurn`. */
  waiting: Ticket[];
  holds: Hold[];
  turns: Turns;
  /** The last looks at the Mac, by whoever waits for room. */
  readings: Reading[];
  /** Places in use by a job whose file says nothing (a full disk): each counts as one that runs alone. */
  unknown: number;
  /** Files that say nothing, one sentence each. */
  warnings: string[];
}

// ---------------------------------------------------------------- the rules

/**
 * The order in which the waiting jobs would start if nobody else came. Pure.
 *
 * - The next turn goes to the class that has waited longest: since its last
 *   turn, or since its oldest job came, whichever is later. So three jobs of
 *   one project do not stand behind thirty of another, and no class can be
 *   passed for ever: a class that has just had a turn is behind every one
 *   that waits now.
 * - Within a class, the oldest first.
 * - Jobs marked `first` go before the others, but never twice in a row while
 *   another one waits.
 */
export const inTurn = <
  T extends Pick<Job, 'id' | 'class' | 'waitsSince' | 'first'>,
>(
  waiting: readonly T[],
  turns: Turns,
  now: number,
): T[] => {
  const left = [...waiting].sort(
    (a, b) => a.waitsSince - b.waitsSince || (a.id < b.id ? -1 : 1),
  );
  // A clock that was set back must not keep a class away.
  const until = (of: Record<string, number> = {}) =>
    new Map(Object.entries(of).map(([c, at]) => [c, Math.min(at, now)]));
  const [ordinary, firsts] = [until(turns.classes), until(turns.firsts)];
  let lastWasFirst = Boolean(turns.lastWasFirst);
  let clock = Math.max(now, ...left.map((j) => j.waitsSince));
  const order: T[] = [];
  while (left.length) {
    const wanted =
      left.some((j) => j.first) &&
      (!lastWasFirst || left.every((j) => j.first));
    const served = wanted ? firsts : ordinary;
    let best: T | undefined;
    let bestSince = 0;
    const seen = new Set<string>();
    for (const j of left) {
      if (Boolean(j.first) !== wanted || seen.has(j.class)) continue;
      seen.add(j.class); // sorted: the first one seen is the oldest of its class
      const since = Math.max(served.get(j.class) ?? 0, j.waitsSince);
      if (!best || since < bestSince) [best, bestSince] = [j, since];
    }
    order.push(best);
    left.splice(left.indexOf(best), 1);
    served.set(best.class, ++clock);
    lastWasFirst = wanted;
  }
  return order;
};

/** May a job start beside those that run? Each side's `--slots` counts, so one that runs alone stays alone. Pure. */
export const mayStart = (slots: number, running: readonly number[]): boolean =>
  running.length + 1 <= Math.min(slots, ...running);

export const slotsInUse = (
  s: Pick<QueueState, 'running' | 'unknown'>,
): number[] => [
  ...s.running.map((r) => r.slots),
  ...Array<number>(s.unknown).fill(1),
];

/** A process that was stopped, as far as it matters to a job. */
export interface Stopped {
  pid: number;
  /** The processes it ran in, as far up as was listed. */
  above?: readonly number[];
  /** Epoch ms. */
  at: number;
}

/**
 * Was it stopped as a part of this job: the job itself, or anything below it?
 * The shell of a job that also runs a `claude` is never stopped, and waits all
 * the same for what is. One stopped before the job came ran in another process
 * that had the number. Pure.
 */
export const isInJob = (
  t: Pick<Ticket, 'pid' | 'commandPid' | 'waitsSince'>,
  p: Stopped,
): boolean =>
  p.at >= t.waitsSince &&
  [p.pid, ...(p.above ?? [])].some(
    (pid) => pid === t.pid || pid === t.commandPid,
  );

/** How many jobs wait while one of these processes keeps a turn; null when none of them has one. Pure. */
export const waitingFor = (
  s: Pick<QueueState, 'running' | 'waiting'>,
  stopped: readonly Stopped[],
): number | null =>
  s.running.some((t) => stopped.some((p) => isInJob(t, p)))
    ? s.waiting.length
    : null;

/** The hold that keeps a job of this class waiting, the one that ends last; undefined when none does. Pure. */
export const holdFor = (
  cls: string,
  holds: readonly Hold[],
  now: number,
): Hold | undefined =>
  holds
    .filter((h) => h.until > now && (h.class === undefined || h.class === cls))
    .sort((a, b) => b.until - a.until)[0];

export interface Outlook {
  /** The jobs that go before this one. */
  before: Ticket[];
  hold?: Hold;
  /** There is a place for it and for every job before it, but no room on the Mac: why. */
  noRoom?: NoRoom;
  /** It, and every job before it, could start now: only the turn decides. */
  free: boolean;
}

/** What the job `id` waits for. Pure. */
export const outlook = (s: QueueState, me: Job, now: number): Outlook => {
  const waiting: Job[] = s.waiting.some((t) => t.id === me.id)
    ? s.waiting
    : [...s.waiting, me];
  const hold = holdFor(me.class, s.holds, now);
  const order = inTurn(
    waiting.filter((t) => t.id === me.id || !holdFor(t.class, s.holds, now)),
    s.turns,
    now,
  );
  const before = order.slice(
    0,
    order.findIndex((t) => t.id === me.id),
  ) as Ticket[];
  const used = slotsInUse(s);
  // Those before it count too: a job that asks for less must not slip past them.
  const upToMe = [...before, me];
  const places = !hold && upToMe.every((t) => mayStart(t.slots, used));
  // As with `--slots`, each side's `--room` counts: one that runs agreed to company only while there is room.
  const noRoom =
    places && [...upToMe, ...s.running].some((j) => j.room)
      ? noRoomNow(s.readings, s.running, now)
      : undefined;
  return { before, hold, noRoom, free: places && !noRoom };
};

// ---------------------------------------------------------------- the files

/**
 * One folder for this user, in /tmp and not in the home: a sandbox that keeps
 * a program out of the home (Codex's `workspace-write`) lets it write there,
 * and $TMPDIR is another one in some of them.
 */
export const queueDir = (
  env: Record<string, string | undefined>,
  uid: number,
): string => {
  const dir = path.resolve(env[QUEUE_DIR_ENV] || `/tmp/codev-queue-${uid}`);
  // /tmp and /private/tmp are one folder, and a job must know its own queue by
  // either name. Not the last part: a link there is refused (checkQueueDir).
  try {
    return path.join(fs.realpathSync(path.dirname(dir)), path.basename(dir));
  } catch {
    return dir;
  }
};

/**
 * /tmp is everybody's, and a folder with this name could be there before us,
 * with another user's words in it. Throws when it is not safely ours.
 */
const checkQueueDir = (dir: string, uid: number): void => {
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`${dir} is not a folder`);
  if (st.uid !== uid) throw new Error(`${dir} belongs to another user`);
  if (st.mode & 0o022) throw new Error(`others may write in ${dir}`);
};

/** Make the folder, or make sure that it is ours. Throws when it is not. */
export const openQueueDir = (dir: string, uid: number): void => {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  checkQueueDir(dir, uid);
};

const JOB = '.job';
/** Only what `newJobId` names is ours to remove: $CODEV_QUEUE_DIR can be any folder. */
const JOB_FILE = /^\d+-\d+-[0-9a-f]{6}\.job$/;
const HOLD = '.hold';
export const placeFile = (dir: string, n: number): string =>
  path.join(dir, `place-${n}`);
export const mutexFile = (dir: string): string => path.join(dir, 'mutex');
export const bellFile = (dir: string): string => path.join(dir, 'bell');
const turnsFile = (dir: string): string => path.join(dir, 'turns.json');
const readingsFile = (dir: string): string => path.join(dir, 'readings.json');

/** Wake those who wait. They look by themselves after a while too, so a failure costs only time. */
export const ring = (dir: string): void => {
  try {
    const now = new Date();
    try {
      fs.utimesSync(bellFile(dir), now, now);
    } catch {
      fs.closeSync(fs.openSync(bellFile(dir), 'a', 0o600));
    }
  } catch {
    // a full or read-only disk
  }
};

const replaceFile = (file: string, text: string): void => {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return undefined; // missing, or half written
  }
};

/** A job file's lines as one ticket; null when its first line is not a job. Pure. */
export const parseTicket = (text: string, file: string): Ticket | null => {
  const lines = text.split('\n').slice(0, -1); // the last piece has no line end: not finished
  const parts = lines.map((l) => {
    try {
      return JSON.parse(l) as unknown;
    } catch {
      return null;
    }
  });
  const job = parts[0];
  if (
    !isObject(job) ||
    typeof job.id !== 'string' ||
    typeof job.class !== 'string'
  )
    return null;
  if (typeof job.waitsSince !== 'number' || typeof job.slots !== 'number')
    return null;
  return Object.assign({ file }, ...parts.filter(isObject)) as Ticket;
};

/**
 * Is the process `pid` still the command started at that time, and not
 * another program that was given its number later? Asks `ps`, so only for a
 * command whose `codev queue run` was killed. Where `ps` may not run (a
 * sandbox) the number alone must do.
 */
const isThatCommand = (pid: number, runsSince: number, at: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  let started: number;
  try {
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf-8',
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    started = Date.parse(out.trim());
  } catch (e) {
    return (e as { status?: number | null }).status !== 1; // 1: no such process any more
  }
  return (
    Number.isNaN(started) ||
    (started >= runsSince - 2000 && started <= at + 2000)
  );
};

const orphans = new Map<string, boolean>();

/** The command of a killed `codev queue run`: the answer of `ps` holds until the process is gone. */
const orphanRuns = (t: Ticket & { at?: number }): boolean => {
  if (!t.runsSince || !t.commandPid) return false;
  if (orphans.get(t.id) && !processExists(t.commandPid))
    orphans.set(t.id, false);
  if (!orphans.has(t.id))
    orphans.set(
      t.id,
      isThatCommand(t.commandPid, t.runsSince, t.at ?? t.runsSince),
    );
  return orphans.get(t.id);
};

export const processExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const readHold = (file: string): Hold | null => {
  const h = readJson(file);
  if (!isObject(h) || typeof h.name !== 'string' || typeof h.until !== 'number')
    return null;
  return { ...(h as unknown as Hold), file };
};

const readTurns = (dir: string): Turns => {
  const t = readJson(turnsFile(dir));
  if (!isObject(t)) return { classes: {} };
  const times = (v: unknown): Record<string, number> =>
    Object.fromEntries(
      Object.entries(isObject(v) ? v : {}).filter(
        (e): e is [string, number] => typeof e[1] === 'number',
      ),
    );
  return {
    classes: times(t.classes),
    firsts: times(t.firsts),
    lastWasFirst: t.lastWasFirst === true,
  };
};

const readReadings = (dir: string): Reading[] => {
  const r = readJson(readingsFile(dir));
  return Array.isArray(r) ? r.filter(isReading) : [];
};

/** Tell the others what was seen, so that one look serves all. Where it cannot be written nobody finds room, and one runs at a time. */
export const noteReading = (dir: string, reading: Reading): void => {
  try {
    const all = withReading(readReadings(dir), reading);
    replaceFile(readingsFile(dir), JSON.stringify(all));
  } catch {
    // a full disk
  }
};

/**
 * What the folder says now. With `sweep`, the files of jobs that are gone and
 * of holds that ended are removed on the way. A folder that is not there is
 * an empty queue; one that cannot be read, or is not safely ours, throws.
 */
export const readQueue = (
  dir: string,
  now: number,
  sweep = false,
): QueueState => {
  const state: QueueState = {
    running: [],
    waiting: [],
    holds: [],
    turns: { classes: {} },
    readings: [],
    unknown: 0,
    warnings: [],
  };
  let names: string[];
  try {
    checkQueueDir(dir, process.getuid());
    names = fs.readdirSync(dir).sort();
    state.turns = readTurns(dir);
    state.readings = readReadings(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return state;
    throw e;
  }
  const remove = (file: string) => {
    if (sweep) fs.rmSync(file, { force: true });
  };
  let locked = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    if (name.endsWith(HOLD)) {
      const hold = readHold(file);
      if (!hold)
        state.warnings.push(`${name} cannot be read, so it holds nothing`);
      else if (hold.until > now) state.holds.push(hold);
      // Not at once: the same name may just now get a new end.
      else if (hold.until < now - 3600_000) remove(file);
    } else if (/^place-\d+$/.test(name)) {
      if (isLocked(file)) locked++;
    } else if (JOB_FILE.test(name)) {
      const held = isLocked(file);
      let text: string;
      try {
        text = fs.readFileSync(file, 'utf-8');
      } catch {
        continue; // finished between the two looks
      }
      const ticket = parseTicket(text, file);
      if (held && ticket)
        (ticket.runsSince ? state.running : state.waiting).push(ticket);
      else if (!held && ticket && orphanRuns(ticket))
        state.running.push({ ...ticket, orphan: true });
      else if (!held) remove(file);
    }
  }
  state.unknown = Math.max(
    0,
    locked - state.running.filter((r) => !r.orphan).length,
  );
  return state;
};

export const newJobId = (now: number): string =>
  `${now}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

/** Get in line: the job's file, locked before anybody can see it. Throws when it cannot be written. */
export const enter = (dir: string, job: Job): { file: string; fd: number } => {
  const file = path.join(dir, `${job.id}${JOB}`);
  const hidden = `${file}.new`;
  const fd = tryLock(hidden);
  if (fd === null) throw new Error(`${hidden} is locked`);
  try {
    fs.writeSync(fd, `${JSON.stringify(job)}\n`);
    fs.renameSync(hidden, file);
  } catch (e) {
    unlock(fd);
    fs.rmSync(hidden, { force: true });
    throw e;
  }
  return { file, fd };
};

/** One more line in the job's own file. False when the disk is full: the locks still hold. */
export const note = (
  fd: number,
  line: Partial<Ticket> & { at?: number },
): boolean => {
  try {
    fs.writeSync(fd, `${JSON.stringify(line)}\n`);
    return true;
  } catch {
    return false;
  }
};

/**
 * Take a place, if the rules still say so at this moment: a descriptor that
 * holds it, or null. `overtake` is how many jobs before this one may be passed
 * because they did not take their turn (a stopped process keeps its lock, but
 * does not move).
 */
export const takePlace = (
  dir: string,
  me: Job,
  fd: number | undefined,
  overtake: number,
): number | null => {
  const mutex = tryLock(mutexFile(dir));
  if (mutex === null) return null;
  try {
    const now = Date.now();
    const state = readQueue(dir, now, true);
    const { free, before } = outlook(state, me, now);
    if (!free || before.length > overtake) return null;
    let place: number | null = null;
    for (let n = 1; place === null && n <= MAX_SLOTS; n++)
      place = tryLock(placeFile(dir, n));
    if (place === null) return null;
    if (fd !== undefined) note(fd, { runsSince: now });
    const { classes, firsts } = state.turns;
    const recent = (of: Record<string, number>) =>
      Object.fromEntries(
        Object.entries(of).filter(([, at]) => at > now - 24 * 3600_000),
      );
    const mine = { [me.class]: now };
    try {
      const turns: Turns = {
        classes: { ...recent(classes), ...(me.first ? {} : mine) },
        firsts: { ...recent(firsts ?? {}), ...(me.first ? mine : {}) },
        lastWasFirst: Boolean(me.first),
      };
      replaceFile(turnsFile(dir), JSON.stringify(turns));
    } catch {
      // A full disk: the next turn is decided on older facts.
    }
    return place;
  } finally {
    unlock(mutex);
  }
};

// ---------------------------------------------------------------- holds

/**
 * A hold's file: any name must do, also one with a slash. With a hash of the
 * exact name, since `Team` and `team` are one file on most Macs, and long
 * names are cut.
 */
const holdFile = (dir: string, name: string): string => {
  const hash = crypto.createHash('sha256').update(name).digest('hex');
  return path.join(
    dir,
    `${encodeURIComponent(name).slice(0, 80)}-${hash.slice(0, 12)}${HOLD}`,
  );
};

/** Pause: nothing new starts until `until`. The same name again replaces the earlier one. */
export const setHold = (dir: string, hold: Omit<Hold, 'file'>): void => {
  replaceFile(holdFile(dir, hold.name), JSON.stringify(hold));
  ring(dir);
};

export const removeHold = (dir: string, hold: Hold): void => {
  fs.rmSync(hold.file, { force: true });
  ring(dir);
};

// ---------------------------------------------------------------- the default class

/**
 * The repository a folder belongs to, by name; all worktrees of one are the
 * same. Reads the files git itself reads, because a `git` for every job is a
 * process more. Outside a repository, the folder's own name.
 */
export const repositoryName = (cwd: string): string => {
  for (let d = cwd; ; d = path.dirname(d)) {
    const dotGit = path.join(d, '.git');
    try {
      if (fs.statSync(dotGit).isDirectory()) return path.basename(d);
      const gitDir = path.resolve(
        d,
        /^gitdir: (.*)$/m.exec(fs.readFileSync(dotGit, 'utf-8'))[1].trim(),
      );
      try {
        const common = path.resolve(
          gitDir,
          fs.readFileSync(path.join(gitDir, 'commondir'), 'utf-8').trim(),
        );
        return path.basename(
          path.basename(common) === '.git' ? path.dirname(common) : common,
        );
      } catch {
        return path.basename(d); // a submodule: a repository of its own
      }
    } catch {
      // not here
    }
    if (path.dirname(d) === d) return path.basename(cwd) || '/';
  }
};
