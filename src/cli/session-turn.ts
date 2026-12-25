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

import { completeEnd, MAX_PARSE_BYTES, scanBackwardFrom, scanForwardFrom } from './transcript-pages';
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

export type TurnState =
  /** A turn runs, since `startedAt` (epoch ms). */
  | { state: 'running'; startedAt: number }
  /** Claude Code waits at a prompt. */
  | { state: 'waiting' }
  /** Claude Code itself says that no turn runs. */
  | { state: 'none' }
  /** Nothing says anything reliable. */
  | { state: 'unknown' };

/**
 * What the registrations of a session's RUNNING processes say, else the
 * status hook's entry (`working` already checked for its age).
 */
export const turnState = (
  registrations: readonly TurnRegistration[],
  hook: { working: boolean; atMs: number } | null,
  turnStart: () => string | null,
): TurnState => {
  // Two processes can hold one session (a resumed copy): the newest speaks.
  const reg = [...registrations].filter(speaks).sort((a, b) => b.startedAt - a.startedAt)[0];
  if (reg && reg.status !== 'busy') return { state: reg.status === 'waiting' ? 'waiting' : 'none' };
  if (!reg && !hook?.working) return { state: 'unknown' };
  let start: string | null = null;
  try {
    start = turnStart();
  } catch {
    // the file moved: the times below still say roughly when
  }
  const at = start ? Date.parse(start) : NaN;
  // From before this process: a turn that died with the last one, without an end.
  const known = Number.isFinite(at) && !(reg && at < reg.startedAt - 5000);
  const startedAt = known ? at : reg ? reg.statusUpdatedAt : hook?.atMs;
  return startedAt ? { state: 'running', startedAt } : { state: 'unknown' };
};

/** VS Code and Claude Desktop are not known to keep the field right. */
export const speaks = (r: Pick<TurnRegistration, 'status' | 'entrypoint'>): boolean => !!r.status && (!r.entrypoint || r.entrypoint === 'cli');
