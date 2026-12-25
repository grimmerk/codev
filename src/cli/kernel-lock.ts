/**
 * The kernel's own file lock (`flock(2)`), from plain Node.
 *
 * Why this and not a lock file with a process id in it: the kernel frees the
 * lock at the moment its process ends, however it ends (`kill -9`, a crash, a
 * reboot), and it never belongs to a process that was given an old id again.
 *
 * Node has no `flock`. macOS (and the BSDs) can open a file and lock it in one
 * step, with a flag for `open(2)` that Node hands on as it is: no process, no
 * native module, about 0.1 ms. Linux has no such flag. There `flock(1)`, part
 * of every distribution, locks the descriptor it is given; the lock belongs to
 * the open file, so it stays with us when `flock` ends. Whether somebody else
 * holds one is read from /proc/locks.
 *
 * A lock is freed by closing its descriptor. Node opens files close-on-exec,
 * so no program started from here inherits one: a server left behind by a
 * command cannot keep the lock.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';

const { O_RDONLY, O_RDWR, O_CREAT, O_NONBLOCK, O_NOFOLLOW } = fs.constants;
// <fcntl.h> of macOS, FreeBSD, NetBSD and OpenBSD. Not in fs.constants.
const O_SHLOCK = 0x10;
const O_EXLOCK = 0x20;

const byOpen = process.platform !== 'linux';

const isTaken = (e: unknown): boolean => {
  const code = (e as NodeJS.ErrnoException).code;
  return code === 'EAGAIN' || code === 'EWOULDBLOCK';
};

/** Is `fd` still the file at `file`? A cleaner of /tmp may have removed it, and a lock on a removed file guards nothing. */
const stillAt = (fd: number, file: string): boolean => {
  try {
    const [a, b] = [fs.fstatSync(fd), fs.lstatSync(file)];
    return a.ino === b.ino && a.dev === b.dev;
  } catch {
    return false;
  }
};

const openLocked = (file: string): number | null => {
  const flags = O_RDWR | O_CREAT | O_NOFOLLOW;
  if (byOpen) {
    try {
      return fs.openSync(file, flags | O_NONBLOCK | O_EXLOCK, 0o600);
    } catch (e) {
      if (isTaken(e)) return null;
      throw e;
    }
  }
  const fd = fs.openSync(file, flags, 0o600);
  const run = spawnSync('flock', ['-n', '-x', '3'], {
    stdio: ['ignore', 'ignore', 'ignore', fd],
  });
  if (run.status === 0) return fd;
  fs.closeSync(fd);
  if (run.status === 1) return null;
  throw run.error ?? new Error(`flock: status ${run.status}`);
};

/**
 * Take the lock on `file` (made when missing) without waiting: a descriptor
 * that holds it, or null when another process does. Throws when the file
 * cannot be opened at all.
 */
export const tryLock = (file: string): number | null => {
  for (let i = 0; i < 5; i++) {
    const fd = openLocked(file);
    if (fd === null || stillAt(fd, file)) return fd;
    fs.closeSync(fd);
  }
  return null;
};

export const unlock = (fd: number): void => fs.closeSync(fd);

/** `major:minor:inode` of every lock in /proc/locks. Pure. */
export const lockedInodes = (procLocks: string): Set<number> =>
  new Set(
    [
      ...procLocks.matchAll(/^\d+: FLOCK .*?\s[0-9a-f]+:[0-9a-f]+:(\d+)\s/gm),
    ].map((m) => Number(m[1])),
  );

/** Throws when it is not there (a chroot): "cannot look" must not read as "not locked". */
const readProcLocks = (): string => {
  try {
    return fs.readFileSync('/proc/locks', 'utf-8');
  } catch (e) {
    throw new Error(`cannot see who holds a lock: ${(e as Error).message}`);
  }
};

/** Does any process hold the lock on `file`? False when there is no such file. */
export const isLocked = (file: string): boolean => {
  try {
    if (!byOpen) {
      const { ino } = fs.statSync(file);
      return lockedInodes(readProcLocks()).has(ino);
    }
    // Shared, so that two processes looking at the same moment do not take each other for the holder.
    fs.closeSync(
      fs.openSync(file, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_SHLOCK),
    );
    return false;
  } catch (e) {
    if (isTaken(e)) return true;
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
};
