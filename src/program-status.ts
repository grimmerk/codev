/**
 * Program Status Protocol (OSC 7501) for the Term tab.
 *
 * A program tells its terminal what state it is in:
 *
 * ```
 *  ESC ] 7501 ; state=working:app=claude-code BEL
 *  ESC ] 7501 ; state=blocked:app=claude-code:kind=question:msg=<base64> BEL
 *  ESC ] 7501 ; state=done:app=claude-code:msg=<base64 one-line summary> BEL
 *  ESC ] 7501 ; state=clear BEL                                (on /exit)
 * ```
 *
 * Spec: https://www.superlogical.com/rex/docs/build/program-status (rev 0.4,
 * 2026-10-10). Claude Code emits it since 2.1.295, but only after the
 * terminal answers the probe `OSC 7501 ; ?` — and that answer must reach it
 * before the DA1 (`CSI c`) answer it sends right after the probe, or it
 * decides the terminal does not support the protocol. It also stays silent
 * while `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` is set.
 *
 * This module is pure: the renderer half (`handleProgramStatusOsc`, the
 * xterm.js OSC handler) answers the probe and forwards every other payload;
 * the main half parses (`parseProgramStatus`), keeps the one record that
 * matters (`applyReport`) and merges it into the hook statuses
 * (`mergeTermStatus`). Which session the record belongs to is decided in
 * `term-program-status.ts`.
 */

export const PROGRAM_STATUS_OSC = 7501;

/**
 * The probe answer. A bare `?` means "exactly idle, working, done, blocked
 * and error; kinds permission, question and auth" (spec, Feature detection)
 * — which is what this terminal accepts, so no list is added.
 */
export const PROBE_REPLY = '\x1b]7501;?\x1b\\';

/**
 * The whole sequence may be 4096 bytes. The handler sees only the payload
 * after `7501;`, so the 7-byte introducer and a 2-byte ST are taken off.
 * (The largest legal report is under 3300 bytes, so the slack is harmless.)
 */
export const MAX_PAYLOAD_BYTES = 4096 - '\x1b]7501;'.length - 2;

const MAX_KEY_BYTES = 16;
const MAX_MSG_ENCODED = 2732;
const MAX_MSG_DECODED = 2048;
const MAX_TITLE_ENCODED = 256;
const MAX_TITLE_DECODED = 192;
const MAX_ID_BYTES = 128;
const MAX_ID_LEVELS = 8;

export type ProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error';
export type BlockedKind = 'permission' | 'question' | 'auth';

const STATES = new Set(['idle', 'working', 'done', 'blocked', 'error', 'clear']);
const KINDS = new Set(['permission', 'question', 'auth']);

const KEY_RE = /^[a-z]+$/;
const VALUE_RE = /^[A-Za-z0-9_.,+/=-]*$/;
const SEGMENT_RE = /^[A-Za-z0-9_.+-]{1,32}$/;
const APP_RE = /^[A-Za-z0-9_.+-]+$/;
// C0, DEL and C1 — newline and tab included: msg and title are single lines.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

export interface ProgramStatusReport {
  /** `clear` is not a state, but it travels in the `state` key. */
  state: ProgramState | 'clear';
  /** Null addresses the root record. */
  id: string | null;
  kind?: BlockedKind;
  progress?: number;
  app?: string;
  title?: string;
  msg?: string;
}

/**
 * The renderer side: the callback for `term.parser.registerOscHandler(7501, …)`.
 *
 * The probe is answered right here, synchronously, through `reply` (which
 * the Term tab wires to `term.input(…, false)` → `onData` → the pty). xterm.js
 * runs OSC handlers in stream order, and its own DA1 answer is produced when
 * it reaches the `CSI c` that follows the probe — so this answer is always
 * written first, which is the order Claude Code requires.
 *
 * Every other payload is forwarded unparsed: parsing needs base64 and UTF-8
 * decoding that main does with Node. An oversize one is dropped here, so a
 * flood never crosses IPC. Always returns true: the sequence is consumed
 * (nothing of it is ever drawn).
 */
export const handleProgramStatusOsc = (
  data: string,
  io: { reply: (s: string) => void; forward: (s: string) => void },
): boolean => {
  if (data.trim() === '?') {
    io.reply(PROBE_REPLY);
    return true;
  }
  // Counted in UTF-8 bytes, as main counts them: a UTF-16 length undercounts
  // non-ASCII text up to three times. The length test first skips encoding a
  // payload that is over the cap either way.
  if (data.length > MAX_PAYLOAD_BYTES || new TextEncoder().encode(data).length > MAX_PAYLOAD_BYTES) {
    return true;
  }
  io.forward(data);
  return true;
};

const utf8 = (s: string): number => Buffer.byteLength(s, 'utf8');

/**
 * Standard base64 (padding optional) → UTF-8 text, or null when it does not
 * decode. `Buffer.from(…, 'base64')` skips anything it does not understand,
 * so the shape is checked first; invalid UTF-8 counts as "does not decode".
 */
export const decodeBase64Text = (value: string): string | null => {
  const m = /^([A-Za-z0-9+/]*)(=*)$/.exec(value);
  if (!m) return null;
  const [, core, pad] = m;
  if (pad.length > 2 || core.length % 4 === 1) return null;
  if (pad && (core.length + pad.length) % 4 !== 0) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(core, 'base64'));
  } catch {
    return null;
  }
};

/**
 * A base64 text field under the spec's limits. `undefined` = absent,
 * `null` = the report must be discarded whole (too long, does not decode,
 * or contains a control character).
 */
const textField = (
  raw: string | undefined,
  maxEncoded: number,
  maxDecoded: number,
): string | null | undefined => {
  if (raw === undefined) return undefined;
  // The encoded size is checked before decoding (spec, Limits).
  if (raw.length > maxEncoded) return null;
  const text = decodeBase64Text(raw);
  if (text === null || utf8(text) > maxDecoded || CONTROL_RE.test(text)) return null;
  return text;
};

/**
 * One payload (the text after `7501;`) → a report, or null when the spec
 * says to ignore or discard it. The rules, in the spec's words:
 * - a malformed pair (no `=`, an empty key, a byte outside the value set) is
 *   skipped and the rest is still processed; unknown keys are ignored; a
 *   repeated key: the last value wins; whitespace around keys and values
 *   is removed;
 * - no `state`, or one not recognised → ignored; an `id` outside the grammar
 *   → ignored;
 * - over a limit, base64 that does not decode, or a control character in the
 *   decoded `msg` / `title` → the whole report is discarded;
 * - `kind` only with `blocked`, `progress` only with `working` / `blocked`;
 *   an unrecognised value of either, or an `app` outside its set, is absent.
 */
export const parseProgramStatus = (data: string): ProgramStatusReport | null => {
  if (typeof data !== 'string' || utf8(data) > MAX_PAYLOAD_BYTES) return null;
  const fields = new Map<string, string>();
  for (const pair of data.split(':')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const key = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!KEY_RE.test(key) || !VALUE_RE.test(value)) continue;
    if (key.length > MAX_KEY_BYTES) return null;
    fields.set(key, value);
  }

  const state = fields.get('state');
  if (!state || !STATES.has(state)) return null;

  let id: string | null = null;
  const rawId = fields.get('id');
  if (rawId !== undefined) {
    const segments = rawId.split('/');
    if (
      rawId.length > MAX_ID_BYTES ||
      segments.length > MAX_ID_LEVELS ||
      !segments.every((s) => SEGMENT_RE.test(s))
    ) {
      return null;
    }
    id = rawId;
  }

  const report: ProgramStatusReport = { state: state as ProgramStatusReport['state'], id };

  const app = fields.get('app');
  if (app !== undefined) {
    if (app.length > 32) return null;
    if (APP_RE.test(app)) report.app = app;
  }

  const kind = fields.get('kind');
  if (state === 'blocked' && kind && KINDS.has(kind)) report.kind = kind as BlockedKind;

  const progress = fields.get('progress');
  if ((state === 'working' || state === 'blocked') && progress && /^\d{1,3}$/.test(progress)) {
    const n = Number(progress);
    if (n <= 100) report.progress = n;
  }

  const msg = textField(fields.get('msg'), MAX_MSG_ENCODED, MAX_MSG_DECODED);
  if (msg === null) return null;
  if (msg !== undefined) report.msg = msg;

  const title = textField(fields.get('title'), MAX_TITLE_ENCODED, MAX_TITLE_DECODED);
  if (title === null) return null;
  if (title !== undefined) report.title = title;

  return report;
};

/** The root record: what the program in the Term tab says about itself. */
export interface ProgramRecord {
  state: ProgramState;
  kind?: BlockedKind;
  msg?: string;
  app?: string;
  /** When it arrived (ms). */
  at: number;
}

/**
 * The next root record. Only the root record describes the session; child
 * records (`id=…`, which Claude Code uses for background commands, monitors
 * and MCP tasks) do not change its state, so they are not kept — and a
 * `clear` with an `id` removes only that child and what lies beneath it,
 * never the root. A root report replaces the record whole; a root `clear`
 * removes every record.
 */
export const applyReport = (
  current: ProgramRecord | null,
  report: ProgramStatusReport,
  now: number,
): ProgramRecord | null => {
  if (report.id !== null) return current;
  if (report.state === 'clear') return null;
  const next: ProgramRecord = { state: report.state, at: now };
  if (report.kind) next.kind = report.kind;
  if (report.msg) next.msg = report.msg;
  if (report.app) next.app = report.app;
  return next;
};

export type CodevStatus = 'working' | 'idle' | 'needs-attention';

/**
 * A record → the dot. `done` is a finished turn (green, as a Stop hook
 * would make it); `error` asks to be looked at, like `blocked`.
 */
export const codevStatusOf = (record: ProgramRecord): CodevStatus => {
  switch (record.state) {
    case 'working':
      return 'working';
    case 'blocked':
    case 'error':
      return 'needs-attention';
    default:
      return 'idle';
  }
};

/** Marks a status entry as reported by the program rather than by a hook. */
export const PROGRAM_STATUS_SOURCE = 'osc7501';

/** A status entry as the renderer receives it (hook files carry the first two). */
export interface StatusEntryOut {
  status: string;
  /** Unix seconds. */
  timestamp: number;
  source?: typeof PROGRAM_STATUS_SOURCE;
  state?: ProgramState;
  kind?: BlockedKind;
  msg?: string;
}

/**
 * The hook statuses with the Term tab's record laid over its session.
 *
 * Precedence: while the Term tab's program has a live record, it wins for
 * that one session, whatever the hook file says and however fresh it is.
 * The program states what it is doing; a hook is an inference from the
 * events Claude Code happens to fire one for — none fires for an
 * interrupted turn, an AskUserQuestion prompt or the context-limit prompt
 * (issue #110). Every other session, and this one once the record is gone
 * (`clear`, the process exited, the pty restarted), is the hooks' alone.
 */
export const mergeTermStatus = (
  hookStatuses: Record<string, any>,
  term: { sessionId: string; record: ProgramRecord } | null,
): Record<string, any> => {
  if (!term) return hookStatuses;
  const { record } = term;
  const entry: StatusEntryOut = {
    status: codevStatusOf(record),
    timestamp: Math.floor(record.at / 1000),
    source: PROGRAM_STATUS_SOURCE,
    state: record.state,
  };
  if (record.kind) entry.kind = record.kind;
  if (record.msg) entry.msg = record.msg;
  return { ...hookStatuses, [term.sessionId]: entry };
};

// Claude Code's own msg already says what it wants ("answer: …"), so the
// label names only the kind.
const KIND_LABELS: Record<BlockedKind, string> = {
  permission: 'Waiting (permission)',
  question: 'Waiting (question)',
  auth: 'Waiting (sign-in)',
};

/**
 * The status dot's tooltip for a program-reported entry, or null for a
 * hook entry. `msg` is shortened (the spec allows it; a tooltip is not the
 * place for 2 KB); it is already free of control characters, and React
 * renders it as text, never as markup.
 */
export const programStatusTip = (entry: unknown, maxMsg = 300): string | null => {
  const e = entry as StatusEntryOut | null;
  if (!e || typeof e !== 'object' || e.source !== PROGRAM_STATUS_SOURCE) return null;
  const head =
    e.state === 'blocked'
      ? (e.kind && KIND_LABELS[e.kind]) || 'Waiting for you'
      : e.state === 'done'
        ? 'Done'
        : e.state === 'error'
          ? 'Error'
          : e.state === 'working'
            ? 'Working'
            : 'Idle';
  const msg = e.msg ? (e.msg.length > maxMsg ? `${e.msg.slice(0, maxMsg - 1)}…` : e.msg) : '';
  return `${head}${msg ? `: ${msg}` : ''} — reported by the program (OSC 7501)`;
};

/**
 * The line a row shows while its program is blocked with a reason — the
 * question or the permission it waits on — or null.
 */
export const blockedLineOf = (entry: unknown): string | null => {
  const e = entry as StatusEntryOut | null;
  if (!e || typeof e !== 'object' || e.source !== PROGRAM_STATUS_SOURCE) return null;
  return e.state === 'blocked' && e.msg ? e.msg : null;
};
