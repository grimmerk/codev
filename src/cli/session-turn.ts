/**
 * Is a session in the middle of a turn, and since when? For the "Working"
 * line of the conversation view, the side panel, the phone page and
 * `codev session view`.
 *
 * Claude Code's own word comes first: the `status` in the session's
 * registration. The status hook's file is the fallback, because it can be
 * wrong for long: nothing writes it when a turn ends without a hook, and the
 * dot takes a `working` older than ten minutes for idle, which is a long turn
 * as often as a parked session.
 *
 * The time comes from the transcript (`turnClock`): a registration's
 * `statusUpdatedAt` starts again after every permission prompt.
 */
import * as fs from 'fs';

import { completeEnd, MAX_PARSE_BYTES, scanBackwardFrom, scanForwardFrom } from '../transcript-pages';
import { NO_TURN, TurnClock, turnClock } from './transcript-record';

/** How far back the start of a running turn is looked for. */
export const MAX_START_SCAN_BYTES = 32 * 1024 * 1024;

/** A line that can move the clock; tool results, most of the bytes, cannot. */
const mayMoveClock = (line: string): boolean =>
  (line.includes('"type":"user"') && !line.includes('"type":"tool_result"')) ||
  line.includes('"turn_duration"') ||
  line.includes('"local_command"');

const parsed = (line: Buffer, length: number): unknown => {
  if (length > MAX_PARSE_BYTES) return null;
  const text = line.toString('utf-8');
  if (!mayMoveClock(text)) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * Reads when the running turn began. It is asked every second or two about a
 * growing file, so it remembers the newest few files and then reads only what
 * was added.
 */
export const createTurnStartReader = (maxBytes = MAX_START_SCAN_BYTES, keep = 8) => {
  const known = new Map<string, { ino: number; end: number; clock: TurnClock }>();
  return (file: string): string | null => {
    const fd = fs.openSync(file, 'r');
    try {
      const { size, ino } = fs.fstatSync(fd);
      const had = known.get(file);
      let clock: TurnClock;
      let end: number;
      if (had && had.ino === ino && had.end <= size) {
        clock = had.clock;
        end = scanForwardFrom(fd, had.end, size, (line, _start, length) => {
          clock = turnClock(clock, parsed(line, length));
        });
      } else {
        end = completeEnd(fd, size);
        const later: unknown[] = [];
        // Back to a record that settles it alone: a prompt, or a turn's end.
        clock = NO_TURN;
        scanBackwardFrom(fd, end, (line, start, length) => {
          const record = parsed(line, length);
          if (record) {
            const running: TurnClock = { startedAt: 'earlier', byCommand: false };
            const after = turnClock(running, record);
            if (after !== running) {
              clock = after;
              return true;
            }
            later.push(record);
          }
          return end - start >= maxBytes;
        });
        for (const record of later.reverse()) clock = turnClock(clock, record);
      }
      known.delete(file);
      known.set(file, { ino, end, clock });
      if (known.size > keep) known.delete(known.keys().next().value as string);
      return clock.startedAt;
    } finally {
      fs.closeSync(fd);
    }
  };
};

export interface TurnRegistration {
  pid: number;
  sessionId: string;
  status: string;
  entrypoint: string;
  startedAt: number;
  statusUpdatedAt?: number;
}

/** A turn that is running. */
export interface RunningTurn {
  /** Epoch ms. */
  startedAt: number;
}

/**
 * The running turn of a session, or null. `hook` is the status hook's entry
 * (`working` already checked for age), used only when no registration says.
 */
export const runningTurn = (
  sessionId: string,
  registrations: readonly TurnRegistration[],
  hook: { working: boolean; atMs: number } | null,
  turnStart: () => string | null,
  isAlive: (pid: number) => boolean,
): RunningTurn | null => {
  // Two processes can hold one session (a resumed copy): the newest speaks.
  // VS Code and Claude Desktop are not known to keep the field right.
  const reg = registrations
    .filter((r) => r.sessionId === sessionId && r.status && (!r.entrypoint || r.entrypoint === 'cli') && isAlive(r.pid))
    .sort((a, b) => b.startedAt - a.startedAt)[0];
  if (reg ? reg.status !== 'busy' : !hook?.working) return null;
  let start: string | null = null;
  try {
    start = turnStart();
  } catch {
    // the file moved: the times below still say roughly when
  }
  const at = start ? Date.parse(start) : NaN;
  const startedAt = Number.isFinite(at) ? at : reg ? reg.statusUpdatedAt : hook?.atMs;
  return startedAt ? { startedAt } : null;
};

export const pidIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};
