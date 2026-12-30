/**
 * Is there room on this Mac for one more heavy command beside those that run?
 * For `codev queue run --room`; what is measured and why: docs/queue-design.md,
 * "While there is room".
 *
 * `noRoomNow` is the whole rule and is pure, so that another part of CodeV can
 * ask the same question with readings of its own.
 */
import { execFile } from 'child_process';
import * as os from 'os';

import { parseMemoryPressure } from './memory-pressure';
import { formatDuration } from './turn-lines';

/** One look at the whole Mac. */
export interface Reading {
  /** Epoch ms. */
  at: number;
  swapUsedMb: number;
  physicalMb: number;
  /** macOS's own level: 1 normal, 2 warning, 4 critical. */
  level: number;
  /** Load average of the last minute. */
  load: number;
  cores: number;
}

/** The one place for every limit. Shares are of the physical memory. */
export const ROOM = {
  /** Swap in use: below this there is room. */
  freeBelow: 0.25,
  /** From here on there is none. Between the two: when macOS is content and swap does not grow. */
  fullFrom: 0.4,
  /** Counts only between the two: on a busy Mac the level is 2 more than half of the time. */
  warnLevel: 2,
  criticalLevel: 4,
  /** Swap that grew by this much within a minute: something that runs is still getting bigger. */
  growing: 0.01,
  growthOverMs: 60_000,
  /** Two readings closer together than this say nothing about growth. */
  growthAfterMs: 10_000,
  /** What a heavy command is taken for. So many must be idle for one more, and no more run together than that allows. */
  coresEach: 3,
  /** A build needs about a minute to show its size: until then it counts as heavy, and nothing starts beside it. */
  settleMs: 60_000,
  /** One waiter reads for all, this often. */
  readEveryMs: 15_000,
  /** Each waiter further back reads so much later: only when those before it do not. */
  readLaterMs: 5_000,
  /** An older reading says nothing about now. */
  freshMs: 30_000,
} as const;

/** The most that run together with `--room`. */
export const mostTogether = (cores: number): number =>
  Math.max(2, Math.floor(cores / ROOM.coresEach));

/** A command that runs, as far as it matters here. */
export interface Runs {
  name: string;
  program: string;
  runsSince?: number;
}

/** Why nothing may start beside what runs: a sentence without its subject. */
export type NoRoom = string;

const size = (mb: number): string =>
  mb >= 10 * 1024
    ? `${Math.round(mb / 1024)} GB`
    : mb >= 1024
      ? `${(mb / 1024).toFixed(1)} GB`
      : `${Math.round(mb)} MB`;

/** By time; those from the future (a clock that was set back) left out. */
const upTo = (readings: readonly Reading[], now: number): Reading[] =>
  readings.filter((r) => r.at <= now).sort((a, b) => a.at - b.at);

/** What the last of these readings says is short; undefined when nothing is. */
const shortOf = (readings: readonly Reading[]): NoRoom | undefined => {
  const last = readings[readings.length - 1];
  const out = `${size(last.swapUsedMb)} swapped out`;
  const share = last.swapUsedMb / last.physicalMb;
  if (last.level >= ROOM.criticalLevel)
    return `waits for memory: macOS calls it critical, ${out}`;
  if (share >= ROOM.fullFrom) return `waits for memory: ${out}`;

  const before = readings.find(
    (r) =>
      r.at >= last.at - ROOM.growthOverMs &&
      r.at <= last.at - ROOM.growthAfterMs,
  );
  const grew = before && last.swapUsedMb - before.swapUsedMb;
  if (grew > ROOM.growing * last.physicalMb)
    return `waits for memory: ${out}, ${size(grew)} of it in the last ${formatDuration(last.at - before.at)}`;
  if (share >= ROOM.freeBelow) {
    if (last.level >= ROOM.warnLevel)
      return `waits for memory: ${out}, and macOS warns`;
    if (!before) return `waits for memory: ${out}; looking whether it grows`;
  }
  if (last.load > last.cores - ROOM.coresEach)
    return `waits for CPU: load average ${last.load.toFixed(1)} on ${last.cores} cores`;
  return undefined;
};

/** When all that runs has shown its size. */
const settledAt = (running: readonly Runs[]): number =>
  Math.max(...running.map((r) => r.runsSince ?? 0)) + ROOM.settleMs;

/**
 * Why no other command may start beside those that run now; undefined: there is
 * room. Without a fresh reading, taken after the newest command had time to
 * show its size, there is none: not to know is no reason to start. Pure.
 */
export const noRoomNow = (
  readings: readonly Reading[],
  running: readonly Runs[],
  now: number,
): NoRoom | undefined => {
  // Beside nobody there always is, or a Mac short of memory would never run anything again.
  if (!running.length) return undefined;
  const seen = upTo(readings, now);
  const last = seen[seen.length - 1];
  const fresh = last !== undefined && now - last.at <= ROOM.freshMs;
  const short = fresh ? shortOf(seen) : undefined;
  if (short) return short;
  const settled = settledAt(running);
  if (now < settled) {
    const newest = running.find(
      (r) => (r.runsSince ?? 0) + ROOM.settleMs === settled,
    );
    return `waits to see what ${newest.name} (${newest.program}) needs, started ${formatDuration(now - newest.runsSince)} ago`;
  }
  return fresh && last.at >= settled
    ? undefined
    : 'waits for a look at the memory';
};

/**
 * In how many ms a waiter that finds no room should take a reading, 0 for now;
 * `ahead`: how many wait before it. The first one reads for all. Pure.
 */
export const nextReadingIn = (
  readings: readonly Reading[],
  running: readonly Runs[],
  ahead: number,
  now: number,
): number => {
  const seen = upTo(readings, now);
  const last = seen[seen.length - 1];
  if (!last || !running.length) return 0;
  const settled = settledAt(running);
  const due = Math.min(
    last.at + ROOM.readEveryMs,
    last.at < settled ? settled : Infinity,
  );
  return Math.max(0, due + ahead * ROOM.readLaterMs - now);
};

/** The readings to keep: what `noRoomNow` can still use. Pure. */
export const withReading = (
  readings: readonly Reading[],
  reading: Reading,
): Reading[] => [
  ...upTo(readings, reading.at).filter(
    (r) => r.at > reading.at - 2 * ROOM.growthOverMs,
  ),
  reading,
];

export const isReading = (v: unknown): v is Reading =>
  typeof v === 'object' &&
  v !== null &&
  ['at', 'swapUsedMb', 'physicalMb', 'level', 'load', 'cores'].every((k) =>
    Number.isFinite((v as Record<string, unknown>)[k]),
  );

/**
 * Look at the Mac: one short `sysctl`. Undefined where that cannot be done
 * (another system, a sandbox), and never an error.
 */
export const readMac = (): Promise<Reading | undefined> =>
  new Promise((resolve) => {
    try {
      execFile(
        '/usr/sbin/sysctl',
        ['-n', 'vm.swapusage', 'kern.memorystatus_vm_pressure_level'],
        { encoding: 'utf-8', timeout: 5000 },
        // Any other system does not know these names, and answers nothing.
        (_error, out) => {
          const memory = parseMemoryPressure(out ?? '');
          resolve(
            memory
              ? {
                  at: Date.now(),
                  swapUsedMb: memory.swapUsedMb,
                  physicalMb: os.totalmem() / 1024 / 1024,
                  level: memory.level,
                  load: os.loadavg()[0],
                  cores: os.cpus().length,
                }
              : undefined,
          );
        },
      );
    } catch {
      resolve(undefined); // a sandbox can refuse the start itself
    }
  });
