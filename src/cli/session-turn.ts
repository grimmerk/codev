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
 * `statusUpdatedAt` starts again after every permission prompt. So do the
 * number of tool calls and the one that runs now. Claude Code writes a call
 * itself up to 3 s after it began (measured on 2.1.358), but for many calls a
 * `call-started` line at once: that line is used where there is one.
 */
import * as fs from 'fs';

import { completeEnd, MAX_PARSE_BYTES, scanBackwardFrom, scanForwardFrom, toolSummary } from './transcript-pages';
import { NO_TURN, TurnClock, turnClock } from './transcript-record';

/** How far back the start of a running turn is looked for. */
export const MAX_START_SCAN_BYTES = 32 * 1024 * 1024;

/** A line that can move the clock; tool results, most of the bytes, cannot. */
const mayMoveClock = (line: string): boolean =>
  (line.includes('"type":"user"') && !line.includes('"type":"tool_result"')) ||
  line.includes('"turn_duration"') ||
  line.includes('"local_command"');

const json = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** A tool call that has begun and has no result yet. */
export interface RunningCall {
  name: string;
  /** What it does, on one line (`toolSummary`); '' when unknown. */
  what: string;
  /** Epoch ms. */
  since: number;
}

/** What the transcript says about the running turn. */
export interface TurnFacts {
  /** When it began; null between turns, or when no start was found. */
  startedAt: string | null;
  /** Its tool calls so far. */
  tools: number;
  /** The newest call that still runs. */
  call: RunningCall | null;
}

/** The ids of the results in a raw line. Results are most of a transcript's bytes, so they are not parsed. */
const RESULT_ID = '"tool_use_id":"';
const resultIds = (text: string): string[] => {
  const ids: string[] = [];
  for (let at = text.indexOf(RESULT_ID); at >= 0; at = text.indexOf(RESULT_ID, at + 1)) {
    const from = at + RESULT_ID.length;
    ids.push(text.slice(from, text.indexOf('"', from)));
  }
  return ids;
};

const CALL = /"type":"tool_use","id":"([^"\\]+)","name":"([^"\\]+)"/g;

/** The calls in a raw line; `isDone` spares the parse of one whose result is known. */
const callsIn = (text: string, isDone: (id: string) => boolean): (RunningCall & { id: string })[] => {
  if (text.includes('"isSidechain":true')) return []; // a sub-agent's
  const started = text.includes('"type":"call-started"');
  if (!started && !(text.includes('"type":"tool_use"') && text.includes('"type":"assistant"'))) return [];
  const seen = [...text.matchAll(CALL)].map((m) => ({ id: m[1], name: m[2], what: '', since: NaN }));
  if (seen.length && seen.every((c) => isDone(c.id))) return seen;
  const r = json(text);
  if (!r) return seen; // too long to parse: only its beginning is here
  const since = Date.parse(r.timestamp);
  const blocks: any[] = started && r.type === 'call-started'
    ? [{ id: r.toolUseId, name: r.name, input: r.input }]
    : r.type === 'assistant' && Array.isArray(r.message?.content)
      ? r.message.content.filter((b: any) => b?.type === 'tool_use')
      : [];
  return blocks
    .filter((b) => typeof b.id === 'string' && typeof b.name === 'string')
    .map((b) => ({ id: b.id, name: b.name, what: toolSummary(b.name, b.input), since }));
};

/** The calls of one turn, as the lines come in. */
class TurnCalls {
  private readonly ids = new Set<string>();
  private readonly open = new Map<string, RunningCall>();

  began({ id, ...call }: RunningCall & { id: string }): void {
    // The `call-started` line came first and has the real time.
    if (this.ids.has(id)) return;
    this.ids.add(id);
    this.open.set(id, call);
  }

  ended(id: string): void {
    this.open.delete(id);
  }

  get count(): number {
    return this.ids.size;
  }

  get newest(): RunningCall | null {
    const last = [...this.open.values()].pop();
    return last && Number.isFinite(last.since) ? last : null;
  }
}

/** One line as what it says about a turn; null for one that says nothing. */
type Said = { record: unknown; calls: (RunningCall & { id: string })[]; results: string[] };
const said = (line: Buffer, length: number, isDone: (id: string) => boolean): Said | null => {
  const text = line.toString('utf-8');
  const record = length <= MAX_PARSE_BYTES && mayMoveClock(text) ? json(text) : null;
  const results = text.includes('"type":"user"') ? resultIds(text) : [];
  const calls = callsIn(text, isDone);
  return record || results.length || calls.length ? { record, calls, results } : null;
};

/**
 * Reads what the transcript says about the running turn. It is asked every
 * second or two about a growing file, so it remembers the newest few files
 * and then reads only what was added.
 */
export const createTurnReader = (maxBytes = MAX_START_SCAN_BYTES, keep = 8) => {
  const known = new Map<string, { ino: number; end: number; clock: TurnClock; calls: TurnCalls }>();
  return (file: string): TurnFacts => {
    const fd = fs.openSync(file, 'r');
    try {
      const { size, ino } = fs.fstatSync(fd);
      const had = known.get(file);
      let clock: TurnClock;
      let calls: TurnCalls;
      let end: number;
      const add = (s: Said) => {
        const after = s.record ? turnClock(clock, s.record) : clock;
        // Another turn: its calls are counted from nothing.
        if (after.startedAt !== clock.startedAt) calls = new TurnCalls();
        clock = after;
        s.calls.forEach((c) => calls.began(c));
        s.results.forEach((id) => calls.ended(id));
      };
      if (had && had.ino === ino && had.end <= size) {
        ({ clock, calls } = had);
        end = scanForwardFrom(fd, had.end, size, (line, _start, length) => {
          const s = said(line, length, () => false);
          if (s) add(s);
        });
      } else {
        end = completeEnd(fd, size);
        const later: Said[] = [];
        const done = new Set<string>();
        // Back to a record that settles it alone: a prompt, or a turn's end.
        clock = NO_TURN;
        calls = new TurnCalls();
        scanBackwardFrom(fd, end, (line, start, length) => {
          const s = said(line, length, (id) => done.has(id));
          if (s) {
            const running: TurnClock = { startedAt: 'earlier', byCommand: false };
            const after = s.record ? turnClock(running, s.record) : running;
            if (after !== running) {
              clock = after;
              return true;
            }
            s.results.forEach((id) => done.add(id));
            later.push(s);
          }
          return end - start >= maxBytes;
        });
        later.reverse().forEach(add);
      }
      known.delete(file);
      known.set(file, { ino, end, clock, calls });
      if (known.size > keep) known.delete(known.keys().next().value as string);
      return { startedAt: clock.startedAt, tools: calls.count, call: calls.newest };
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
  /** A turn runs, since `startedAt` (epoch ms). `tools`, `call`: only when the transcript shows this turn from its start. */
  | { state: 'running'; startedAt: number; tools?: number; call?: RunningCall }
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
  readTurn: () => TurnFacts,
): TurnState => {
  // Two processes can hold one session (a resumed copy): the newest speaks.
  const reg = [...registrations].filter(speaks).sort((a, b) => b.startedAt - a.startedAt)[0];
  if (reg && reg.status !== 'busy') return { state: reg.status === 'waiting' ? 'waiting' : 'none' };
  if (!reg && !hook?.working) return { state: 'unknown' };
  let turn: TurnFacts = { startedAt: null, tools: 0, call: null };
  try {
    turn = readTurn();
  } catch {
    // the file moved: the times below still say roughly when
  }
  const at = turn.startedAt ? Date.parse(turn.startedAt) : NaN;
  // From before this process: a turn that died with the last one, without an end.
  const known = Number.isFinite(at) && !(reg && at < reg.startedAt - 5000);
  if (known) return { state: 'running', startedAt: at, tools: turn.tools, ...(turn.call ? { call: turn.call } : {}) };
  const startedAt = reg ? reg.statusUpdatedAt : hook?.atMs;
  return startedAt ? { state: 'running', startedAt } : { state: 'unknown' };
};

/** VS Code and Claude Desktop are not known to keep the field right. */
export const speaks = (r: Pick<TurnRegistration, 'status' | 'entrypoint'>): boolean => !!r.status && (!r.entrypoint || r.entrypoint === 'cli');
