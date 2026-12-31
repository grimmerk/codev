/**
 * `codev queue run`: wait for a turn, run the command, give its exit status
 * back. The rules and the files are in queue.ts.
 *
 * The command is a child in the same process group, with this process's own
 * stdin, stdout and stderr: nothing of its output passes through here, and
 * Ctrl-C or a `kill` of the group reaches it as it would without the queue.
 */
import { ChildProcess, execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isatty } from 'tty';

import { childEnv } from './child-env';
import { isLocked, unlock } from './kernel-lock';
import {
  bellFile,
  enter,
  Hold,
  Job,
  MAX_SLOTS,
  mayStart,
  mutexFile,
  note,
  noteReading,
  openQueueDir,
  Outlook,
  outlook,
  placeFile,
  processExists,
  QueueState,
  readQueue,
  ring,
  slotsInUse,
  takePlace,
  Ticket,
} from './queue';
import { continueWith, PauseOfJob, pauseOf, readPaused } from './queue-paused';
import { nextReadingIn, readMac, ROOM } from './queue-room';
import type { PausedRecord } from './session-pause';
import { formatDuration } from './turn-lines';

/** Set for the command: the job it runs in. A `codev queue run` inside it goes on at once, or it would wait for itself. */
export const INSIDE_ENV = 'CODEV_QUEUE_JOB';

/** `lockf`, `flock -E 75` and sysexits.h: temporary failure, try again later. */
export const GAVE_UP = 75;
/** As `timeout(1)`. */
export const OVER_TIME = 124;

export interface RunOptions {
  dir: string;
  uid: number;
  job: Job;
  command: string[];
  /** Give up when no turn came in this time. */
  waitMs?: number;
  /** Stop the command when it runs longer than `job.maxMs`. */
  kill?: boolean;
  /** Give way to other programs. */
  nice?: boolean;
  quiet?: boolean;
}

export type Ended = { code: number } | { signal: NodeJS.Signals };

/** How often a waiter looks whether those it waits for are still there. Only `kill -9` needs it: everything else rings. */
const LOOK_MS = 5000;
/** How long a job whose turn it is may take before the next one goes. */
export const GRACE_MS = 3000;
/** How long the queue's folder may fail before a job stops waiting for it. */
const PATIENCE_MS = 10_000;

const FORWARDED: NodeJS.Signals[] = [
  'SIGINT',
  'SIGTERM',
  'SIGHUP',
  'SIGQUIT',
  'SIGUSR1',
  'SIGUSR2',
];

const mono = (): number => Number(process.hrtime.bigint() / BigInt(1_000_000));

const say = (o: RunOptions, line: string): void => {
  if (o.quiet) return;
  try {
    fs.writeSync(2, `codev queue: ${line}\n`);
  } catch {
    // nobody reads it
  }
};

const who = (t: { name: string; program: string }): string =>
  `${t.name} (${t.program})`;

const pausedText = (t: Ticket, p: PauseOfJob, now: number): string => {
  const since = formatDuration(now - p.since);
  return p.part
    ? `programs that ${who(t)} started have been paused for ${since}, and it keeps its turn (to continue them: ${continueWith(p)})`
    : `${who(t)} has been paused for ${since} and keeps its turn (to continue it: ${continueWith(p)})`;
};

/** The first line a waiter prints: who runs, and how many go first. Pure. */
export const waitingLine = (
  s: QueueState,
  { before, hold, noRoom }: Omit<Outlook, 'free'>,
  now: number,
  paused: readonly PausedRecord[] = [],
): string => {
  const why: string[] = [];
  if (hold)
    why.push(
      `${hold.name} asked for a pause, at most ${formatDuration(hold.until - now)} more${hold.reason ? `: ${hold.reason}` : ''}`,
    );
  for (const r of s.running) {
    const p = pauseOf(r, paused);
    why.push(
      p
        ? pausedText(r, p, now)
        : `${who(r)} has run for ${formatDuration(now - r.runsSince)}`,
    );
  }
  if (s.unknown)
    why.push(`${s.unknown} more ${s.unknown === 1 ? 'runs' : 'run'}`);
  const ahead = before.length;
  if (ahead > 0)
    why.push(`${ahead} ${ahead === 1 ? 'job goes' : 'jobs go'} first`);
  if (noRoom) why.push(noRoom);
  return `waiting for a turn${why.length ? `; ${why.join('; ')}` : ''}`;
};

/** Sleeps that the bell, or a signal, can end. */
const alarm = (dir: string) => {
  let wake: () => void = () => undefined;
  let rung = false;
  let watcher: fs.FSWatcher | undefined;
  const ringNow = () => {
    rung = true;
    wake();
  };
  const watch = () => {
    watcher?.close();
    watcher = undefined;
    try {
      watcher = fs.watch(bellFile(dir), (event) => {
        ringNow();
        if (event === 'rename') watch(); // the file was replaced
      });
      watcher.on('error', () => undefined);
    } catch {
      // Not watched: the look every LOOK_MS finds everything, a little later.
    }
  };
  watch();
  return {
    ringNow,
    /** The file is a new one. */
    watch,
    /** True when it was woken early. */
    sleep: (ms: number): Promise<boolean> =>
      new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = () => undefined;
          const early = rung;
          rung = false;
          resolve(early);
        };
        const timer = setTimeout(done, ms);
        wake = done;
        if (rung) done();
      }),
    close: () => watcher?.close(),
  };
};

/** Cheap questions, one small system call each: is what we wait for still there? */
const blockers = (
  dir: string,
  s: QueueState,
  { hold, before }: Outlook,
  me: Job,
): (() => boolean)[] => {
  if (hold) return [() => Date.now() < hold.until && fs.existsSync(hold.file)];
  const still = s.running.map((r) =>
    r.orphan ? () => processExists(r.commandPid) : () => isLocked(r.file),
  );
  // There is room for this one, but not for one before it: that one may go away as well.
  if (mayStart(me.slots, slotsInUse(s)))
    still.push(...before.map((t) => () => isLocked(t.file)));
  if (!s.unknown) return still;
  const places = Array.from({ length: MAX_SLOTS }, (_, i) =>
    placeFile(dir, i + 1),
  ).filter(isLocked);
  return [...still, ...places.map((p) => () => isLocked(p))];
};

const common = (dir: string): string[] => [
  mutexFile(dir),
  bellFile(dir),
  ...Array.from({ length: MAX_SLOTS }, (_, i) => placeFile(dir, i + 1)),
];

/** The folder with all that every job needs. With the files there, a disk that fills up later stops nobody. */
const prepare = (o: RunOptions): void => {
  openQueueDir(o.dir, o.uid);
  for (const f of common(o.dir)) fs.closeSync(fs.openSync(f, 'a', 0o600));
};

interface Turn {
  place?: number;
  ticket?: { file: string; fd: number };
}

/** Wait for a place. 'stopped': a signal came or the time is up. */
const waitForTurn = async (
  o: RunOptions,
  turn: Turn,
  bell: ReturnType<typeof alarm>,
  stopped: () => boolean,
): Promise<'mine' | 'stopped'> => {
  const { dir, job } = o;
  const began = mono();
  let freeSince: number | undefined;
  let lastFree = 0;
  let tries = 0;
  let told = false;
  let toldNoFile = false;
  /** Pauses that were said, of the jobs that run. */
  const toldPauses = new Set<string>();
  let failingSince: number | undefined;
  let readAgainAt = 0;
  const leftToWait = () =>
    o.waitMs === undefined ? Infinity : o.waitMs - (mono() - began);

  /** Sleep because all is as it should be: an error before it is over. */
  const nap = (ms: number): Promise<boolean> => {
    failingSince = undefined;
    return bell.sleep(Math.min(leftToWait(), ms));
  };

  /** Have a file in line. Where none can be written the job waits all the same, and tries again. */
  const getInLine = () => {
    if (turn.ticket && fs.existsSync(turn.ticket.file)) return;
    // Someone emptied the folder, or a cleaner did: in line again, as old as before.
    if (turn.ticket) unlock(turn.ticket.fd);
    turn.ticket = undefined;
    if (!fs.existsSync(mutexFile(dir))) {
      prepare(o);
      bell.watch();
    }
    try {
      turn.ticket = enter(dir, job);
    } catch (e) {
      if (!toldNoFile)
        say(
          o,
          `cannot get in line (${reason(e)}); one at a time still holds, the order does not`,
        );
      toldNoFile = true;
    }
  };

  const lookAround = () => {
    const now = Date.now();
    const state = readQueue(dir, now, true);
    const seen = outlook(state, job, now);
    const readIn = seen.noRoom
      ? nextReadingIn(state.readings, state.running, seen.before.length, now)
      : Infinity;
    return { now, state, seen, readIn };
  };

  /** Those that began after the first line: each is said once. */
  const newPauses = ({ running }: QueueState, paused: PausedRecord[]) =>
    running.flatMap((r) => {
      const p = pauseOf(r, paused);
      const key = `${r.id} ${p?.since}`;
      if (!p || toldPauses.has(key)) return [];
      toldPauses.add(key);
      return [pausedText(r, p, Date.now())];
    });

  /** One look, and the sleep after it. True: the place is ours. */
  const look = async (): Promise<boolean> => {
    getInLine();
    let around = lookAround();
    if (!around.readIn && mono() >= readAgainAt) {
      const reading = await readMac();
      if (reading) noteReading(dir, reading);
      if (stopped()) return false;
      around = lookAround();
      // It cannot be read, or not be written down: not again at every look.
      if (!around.readIn) readAgainAt = mono() + ROOM.readEveryMs;
    }
    const { now, state, seen, readIn } = around;
    const { hold, free } = seen;
    const ahead = seen.before.length;
    if (free) {
      const t = mono();
      // A gap means that this process itself stood still (a stopped job, a closed lid): count again.
      if (freeSince === undefined || t - lastFree > 2 * GRACE_MS) freeSince = t;
      lastFree = t;
      const place =
        ahead <= (t - freeSince) / GRACE_MS
          ? takePlace(dir, job, turn.ticket?.fd, ahead)
          : null;
      if (place !== null) {
        turn.place = place;
        if (told) say(o, `your turn after ${formatDuration(mono() - began)}`);
        return true;
      }
    } else {
      freeSince = undefined;
      tries = 0;
    }
    if (leftToWait() <= 0) return false;
    if (!told && (!free || ahead > 0)) {
      told = true;
      const paused = readPaused();
      say(o, waitingLine(state, seen, now, paused));
      newPauses(state, paused);
    }
    if (free) {
      // Ours, but somebody was looking at the same moment: again, further and further apart.
      // Not ours: whoever is first takes it, or stands still, and then we may.
      const pause = ahead
        ? GRACE_MS - ((mono() - freeSince) % GRACE_MS) + 50
        : Math.min(1000, (20 + Math.random() * 20) * 2 ** tries++);
      await nap(pause);
      return false;
    }
    const still = blockers(dir, state, seen, job);
    // For room nobody rings: look again when the next reading is due.
    const again = readIn ? mono() + readIn : readAgainAt;
    let woken = false;
    while (
      !woken &&
      !stopped() &&
      leftToWait() > 0 &&
      mono() < again &&
      still.length &&
      still.every((there) => there())
    ) {
      newPauses(state, readPaused()).forEach((text) => say(o, text));
      woken = await nap(
        Math.max(
          1,
          Math.min(
            LOOK_MS,
            again - mono(),
            hold ? hold.until - Date.now() : Infinity,
          ),
        ),
      );
    }
    return false;
  };

  while (!stopped()) {
    try {
      if (await look()) return 'mine';
    } catch (e) {
      // A very busy Mac runs out of open files for a moment. Not a reason to run beside another job.
      failingSince ??= mono();
      if (mono() - failingSince > PATIENCE_MS) throw e;
      await bell.sleep(500);
    }
    if (leftToWait() <= 0) return 'stopped';
  }
  return 'stopped';
};

interface Process {
  pid: number;
  ppid: number;
  /** With the number, which process it is: a number is given again later. */
  start: string;
}

const processes = (): Process[] => {
  try {
    const out = execFileSync('ps', ['-axo', 'pid=,ppid=,lstart='], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return [...out.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/gm)].map((m) => ({
      pid: +m[1],
      ppid: +m[2],
      start: m[3],
    }));
  } catch {
    return []; // no `ps` in a sandbox
  }
};

/** `pid` and everything it started, as far as `ps` shows. Pure. */
export const treeOf = (pid: number, all: readonly Process[]): Process[] => {
  const below = new Set([pid]);
  for (let size = 0; size !== below.size; ) {
    size = below.size;
    for (const p of all) if (below.has(p.ppid)) below.add(p.pid);
  }
  const tree = all.filter((p) => below.has(p.pid));
  return tree.length ? tree : [{ pid, ppid: 0, start: '' }];
};

const signalAll = (tree: readonly Process[], signal: NodeJS.Signals): void => {
  for (const { pid } of tree) {
    try {
      process.kill(pid, signal);
    } catch {
      // gone
    }
  }
};

/** Ask the command and all it started to end; force what is left after `patienceMs`. */
const stopTree = async (
  child: ChildProcess,
  patienceMs = 10_000,
): Promise<void> => {
  const tree = treeOf(child.pid, processes());
  signalAll(tree, 'SIGTERM');
  const end = mono() + patienceMs;
  const left = () => tree.filter((p) => processExists(p.pid));
  while (left().length && mono() < end)
    await new Promise((r) => setTimeout(r, 200));
  // The command itself is certain, also when `ps` does not answer: Node knows whether it ended.
  child.kill('SIGKILL');
  if (!left().length) return;
  const now = new Map(processes().map((p) => [p.pid, p.start]));
  signalAll(
    left().filter((p) => p.start && now.get(p.pid) === p.start),
    'SIGKILL',
  );
};

const onPath = (program: string): boolean =>
  (program.includes('/')
    ? [program]
    : (process.env.PATH ?? '/usr/bin:/bin')
        .split(':')
        .map((d) => path.join(d || '.', program))
  ).some((f) => {
    try {
      fs.accessSync(f, fs.constants.X_OK);
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  });

const commandEnv = (inside: string | undefined): NodeJS.ProcessEnv => {
  const env = childEnv();
  if (inside) env[INSIDE_ENV] = inside;
  return env;
};

/**
 * Call `then` after `ms` in which this process could run. Node's clock goes on
 * while the Mac sleeps, and a job must not be stopped for a closed lid: one
 * step counts for two seconds at most. Returns how to call it off.
 */
const afterAwake = (ms: number, then: () => void): (() => void) => {
  let left = ms;
  let last = mono();
  let timer: NodeJS.Timeout;
  const step = () => {
    const now = mono();
    left -= Math.min(now - last, 2000);
    last = now;
    if (left <= 0) then();
    else timer = setTimeout(step, Math.min(left, 1000));
  };
  timer = setTimeout(step, Math.min(left, 1000));
  return () => clearTimeout(timer);
};

type Forward = (signal: NodeJS.Signals) => void;

/** Run the command to its end. */
const runCommand = (
  o: RunOptions,
  turn: Turn | undefined,
  setForward: (f: Forward) => void,
): Promise<Ended> =>
  new Promise((resolve) => {
    let [program, ...args] = o.command;
    // A program that is not there keeps its own error, not taskpolicy's.
    const clamp = o.nice && process.platform === 'darwin' && onPath(program);
    if (clamp)
      [program, args] = [
        '/usr/sbin/taskpolicy',
        ['-c', 'utility', ...o.command],
      ];
    const inside = turn
      ? `${process.pid}:${turn.ticket?.file ?? ''}`
      : undefined;
    let child: ChildProcess;
    const failed = (e: NodeJS.ErrnoException) => {
      // What a shell answers: not found, or found but not a program.
      const missing = e.code === 'ENOENT';
      say(
        { ...o, quiet: false },
        `${o.command[0]}: ${missing ? 'no such program' : e.message}`,
      );
      if (missing && o.command.length === 1 && /\s/.test(o.command[0]))
        say(
          o,
          `for a whole shell line: codev queue run -- sh -c '${o.command[0]}'`,
        );
      resolve({ code: missing ? 127 : 126 });
    };
    try {
      child = spawn(program, args, {
        stdio: 'inherit',
        env: commandEnv(inside),
      });
    } catch (e) {
      return failed(e as NodeJS.ErrnoException);
    }
    child.on('error', (e) => {
      if (child.pid === undefined) failed(e);
    });
    if (child.pid === undefined) return;
    if (o.nice && !clamp) {
      try {
        os.setPriority(child.pid, 10);
      } catch {
        // over already
      }
    }
    if (turn?.ticket)
      note(turn.ticket.fd, { commandPid: child.pid, at: Date.now() });

    let stopping: Promise<void> | undefined;
    const stopWatching = o.job.maxMs
      ? afterAwake(o.job.maxMs, () => {
          say(
            o,
            `this has run for ${formatDuration(o.job.maxMs)}, its --max${o.kill ? ': stopping it' : '; it goes on'}`,
          );
          if (o.kill) stopping = stopTree(child);
        })
      : undefined;
    // On a terminal, Ctrl-C and Ctrl-\ go to the whole group: the command has it
    // already, and many programs take a second one for "at once".
    const terminal = [0, 1, 2].some(isatty);
    setForward((signal) => {
      if (terminal && (signal === 'SIGINT' || signal === 'SIGQUIT')) return;
      child.kill(signal);
    });
    child.on('exit', (code, signal) => {
      stopWatching?.();
      if (stopping) void stopping.then(() => resolve({ code: OVER_TIME }));
      else resolve(signal ? { signal } : { code });
    });
  });

/** Is this process part of a job that has its turn already? */
export const insideJob = (dir: string, value: string | undefined): boolean => {
  const [, pid, file] = /^(\d+):(.*)$/.exec(value ?? '') ?? [];
  if (!pid) return false;
  // No file: it was a full disk, and the process that waited is all there is to ask.
  if (!file) return processExists(Number(pid));
  if (path.dirname(file) !== dir) return false;
  // Nothing runs in a job that still waits, so its lock is enough: whether the
  // file could say that it runs is another question (a full disk).
  return (
    isLocked(file) ||
    readQueue(dir, Date.now()).running.some((t) => t.file === file)
  );
};

/** Too many open files, in this process or on the whole Mac, is over in a moment. */
const patiently = async (
  work: () => void,
  stopped: () => boolean,
): Promise<void> => {
  const end = mono() + PATIENCE_MS;
  for (;;) {
    try {
      return work();
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      if (!['EMFILE', 'ENFILE'].includes(code) || mono() > end || stopped())
        throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
};

const reason = (e: unknown): string =>
  (e as Error).message.replace(/^E[A-Z]+: /, '');

/**
 * Wait, run, leave. The queue is a help, never a reason why work stops: where
 * it cannot be used (a read-only sandbox, a folder of somebody else), the
 * command runs at once, and a line says so.
 */
export const runInTurn = async (o: RunOptions): Promise<Ended> => {
  let forward: Forward | undefined;
  let caught: NodeJS.Signals | undefined;
  let bell: ReturnType<typeof alarm> | undefined;
  const handlers = FORWARDED.map((signal) => {
    const on = () => {
      if (forward) return forward(signal);
      caught ??= signal;
      bell?.ringNow();
    };
    process.on(signal, on);
    return () => process.off(signal, on);
  });
  const done = <T>(v: T): T => {
    handlers.forEach((off) => off());
    return v;
  };
  const setForward = (f: Forward) => {
    forward = f;
  };
  /** A signal that came before the command is for the wait: then there is no command. */
  const runNow = async (withTurn?: Turn): Promise<Ended> =>
    done(
      caught ? { signal: caught } : await runCommand(o, withTurn, setForward),
    );
  const turn: Turn = {};
  const leave = () => {
    if (turn.ticket) {
      try {
        fs.unlinkSync(turn.ticket.file);
      } catch {
        // A disk so full that not even this works: without its lock the file means nothing.
      }
      unlock(turn.ticket.fd);
    }
    if (turn.place !== undefined) unlock(turn.place);
    if (turn.ticket || turn.place !== undefined) ring(o.dir);
    turn.ticket = turn.place = undefined;
  };

  let touching: NodeJS.Timeout | undefined;
  try {
    // No such program: it says so now, not after an hour in line. A path may
    // be what a job before this one is making.
    if (
      (!o.command[0].includes('/') && !onPath(o.command[0])) ||
      insideJob(o.dir, process.env[INSIDE_ENV])
    )
      return await runNow();
    await patiently(
      () => prepare(o),
      () => caught !== undefined,
    );
  } catch (e) {
    if (caught) return done({ signal: caught });
    say(
      { ...o, quiet: false },
      `no queue here (${reason(e)}); running without a turn`,
    );
    return await runNow();
  }
  try {
    bell = alarm(o.dir);
    // macOS removes files from /tmp that nobody touched for three days.
    touching = setInterval(() => {
      const now = new Date();
      for (const f of [turn.ticket?.file, ...common(o.dir)])
        if (f) fs.utimes(f, now, now, () => undefined);
    }, 6 * 3600_000);
    touching.unref();
    let result: 'mine' | 'stopped';
    try {
      result = await waitForTurn(o, turn, bell, () => caught !== undefined);
    } catch (e) {
      if (caught) return done({ signal: caught });
      say(
        { ...o, quiet: false },
        `the queue broke (${reason(e)}); running without a turn`,
      );
      leave();
      return await runNow();
    }
    bell.close();
    if (result === 'stopped') {
      leave();
      if (caught) return done({ signal: caught });
      say(
        { ...o, quiet: false },
        `no turn in ${formatDuration(o.waitMs)}; the command did not run`,
      );
      return done({ code: GAVE_UP });
    }
    // `await`, or `finally` gives the place back while the command runs.
    return await runNow(turn);
  } finally {
    clearInterval(touching);
    bell?.close();
    leave();
  }
};

/** End as the command ended, so that whoever started us cannot tell the difference. */
export const endLike = (ended: Ended): void => {
  if ('code' in ended) process.exit(ended.code);
  const status = 128 + os.constants.signals[ended.signal];
  // Only these: others would write a crash report about this program, or mean something else to Node.
  if (!['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGKILL'].includes(ended.signal))
    process.exit(status);
  process.kill(process.pid, ended.signal);
  setTimeout(() => process.exit(status), 500);
};
