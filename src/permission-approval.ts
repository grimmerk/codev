/**
 * Answer a Claude Code permission prompt from the notch pill (T2). Pure: no
 * Electron, no sockets, no files — the decision protocol, the stale rules and
 * what the pill shows of a request, so all of it is unit-tested.
 *
 * The flow (docs/pill-permission-approval-design.md):
 *  ① Claude Code is about to show a permission prompt and runs CodeV's
 *    `PermissionRequest` hook (`codev-permission-hook.sh`), which sends the
 *    hook input as one line over a Unix socket and waits.
 *  ② `PermissionBroker.open` gives the request a fresh id and a 128-bit
 *    nonce, and the pill shows it with Allow / Deny.
 *  ③ A click comes back as (id, session, nonce, allow|deny|answer). It is
 *    applied only to that exact pending request, once: the hook prints the
 *    decision. `answer` carries the choices for a question (pill-question.ts).
 *  ④ Otherwise the request ends with NO decision — the hook prints nothing
 *    and Claude Code's own prompt in the terminal decides: after
 *    HOLD_MS, when the terminal answered first (the session's status or
 *    transcript moved on), when the hook went away, or when the feature is
 *    turned off. Nothing here ever decides on its own.
 */

import { buildAnswers, parseQuestions, QUESTION_TOOL, type Question } from './pill-question';

/** How long the pill holds a request before handing it back to the terminal. */
export const HOLD_MS = 110_000;

/**
 * The same for a question: reading several and typing an answer takes longer
 * than a click on Allow, and the end of the hold loses what was typed. The
 * terminal's own dialog is open all the time, so a long hold blocks nothing.
 */
export const QUESTION_HOLD_MS = 600_000;

/** The `timeout` written into settings.json for the hook: above both holds. */
export const HOOK_TIMEOUT_SEC = 620;

/** The longest hook input line CodeV reads; a longer one is dropped (no decision). */
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

export type Behavior = 'allow' | 'deny';

/** The fields of Claude Code's PermissionRequest hook input that CodeV uses. */
export interface HookRequest {
  sessionId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  transcriptPath: string;
  cwd: string;
  permissionMode: string;
}

/**
 * Parse the hook's one line (Claude Code's hook input JSON). Null when it is
 * not a PermissionRequest for a session — such a request gets no decision.
 */
export const parseHookRequest = (line: string): HookRequest | null => {
  let raw: any;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.hook_event_name !== undefined && raw.hook_event_name !== 'PermissionRequest') return null;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const sessionId = str(raw.session_id);
  const toolName = str(raw.tool_name);
  if (!sessionId || !toolName) return null;
  const input = raw.tool_input;
  return {
    sessionId,
    toolName,
    toolInput: input && typeof input === 'object' && !Array.isArray(input) ? input : {},
    transcriptPath: str(raw.transcript_path),
    cwd: str(raw.cwd),
    permissionMode: str(raw.permission_mode),
  };
};

/** No quote characters: the hook matches the exact line inside single quotes. */
export const DENY_MESSAGE = 'Denied from the CodeV notch pill.';

/**
 * The line the hook prints for a decision (Claude Code's PermissionRequest
 * output). Only a plain allow or deny: no `updatedInput` (questions have
 * their own line, `answerOutput`), no `updatedPermissions` (an "always allow"
 * would write a permission rule; that stays in the terminal). A deny lets the
 * turn go on with an error, unless `stopTurn`: then it ends the turn, as Esc
 * in the terminal does.
 */
export const decisionOutput = (behavior: Behavior, stopTurn = false): string =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision:
        behavior === 'allow'
          ? { behavior: 'allow' }
          : { behavior: 'deny', message: DENY_MESSAGE, ...(stopTurn ? { interrupt: true } : {}) },
    },
  });

/**
 * The line that answers a question: the tool's own input, unchanged, plus the
 * answers. `questions` comes first, so that the hook can tell this line by
 * its start (ANSWER_LINE_START in permission-hook.ts).
 */
export const answerOutput = (
  toolInput: Record<string, unknown>,
  answers: Record<string, string>,
): string => {
  // Answers or notes the model wrote into its own call are not the user's.
  const { questions, answers: _a, annotations: _n, ...rest } = toolInput;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'allow', updatedInput: { questions, ...rest, answers } },
    },
  });
};

/**
 * Tools whose prompt a plain `allow` does not answer (measured on 2.1.358:
 * the terminal goes on asking, and the card came back). The card offers no
 * Allow for them, and the broker refuses one.
 */
const NO_PLAIN_ALLOW: readonly string[] = [QUESTION_TOOL, 'ExitPlanMode'];

export const canPlainAllow = (toolName: string): boolean => !NO_PLAIN_ALLOW.includes(toolName);

// --- what the pill shows of a request ---

/** Lines of tool input the card shows. */
export const MAX_INPUT_LINES = 14;

/** Characters per line of tool input. */
export const MAX_INPUT_LINE = 160;

const clampLine = (s: string, max = MAX_INPUT_LINE): string => {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max - 1).join('') + '…';
};

export interface InputPreview {
  /** One line: the command, the file, the URL — or the tool name. */
  summary: string;
  /** The input, line by line, at most MAX_INPUT_LINES. */
  lines: string[];
  /**
   * Lines not shown. The card always says so ("… 12 more lines"): what is
   * approved must never be cut silently.
   */
  hiddenLines: number;
  /** A line, or the summary, was shortened (it ends in "…"). */
  clipped: boolean;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The input of a request as the card shows it. */
export const inputPreview = (toolName: string, input: Record<string, unknown>): InputPreview => {
  let summary = toolName;
  let body: string[] = [];
  const cmd = text(input.command);
  const file = text(input.file_path) || text(input.notebook_path) || text(input.path);
  if (toolName === 'Bash' && cmd) {
    summary = text(input.description) || 'Run a command';
    body = cmd.split('\n');
  } else if (toolName === 'Edit' && file) {
    summary = file;
    body = [
      ...text(input.old_string).split('\n').map((l) => `- ${l}`),
      ...text(input.new_string).split('\n').map((l) => `+ ${l}`),
    ];
    if (input.replace_all === true) body.unshift('(every occurrence)');
  } else if (toolName === 'Write' && file) {
    summary = file;
    body = text(input.content).split('\n');
  } else if (toolName === 'WebFetch' && text(input.url)) {
    summary = text(input.url);
    body = text(input.prompt) ? text(input.prompt).split('\n') : [];
  } else {
    if (file) summary = file;
    body = JSON.stringify(input, null, 2).split('\n');
  }
  let clipped = false;
  const lines = body.slice(0, MAX_INPUT_LINES).map((l) => {
    const c = clampLine(l);
    if (c !== l) clipped = true;
    return c;
  });
  const flatSummary = summary.replace(/\s+/g, ' ').trim() || toolName;
  const shortSummary = clampLine(flatSummary, 120);
  if (shortSummary !== flatSummary) clipped = true;
  return {
    summary: shortSummary,
    lines,
    hiddenLines: Math.max(0, body.length - MAX_INPUT_LINES),
    clipped,
  };
};

// --- the stale rules: the terminal answered first ---

/**
 * A status update says the session moved past the prompt: its dot is no
 * longer needs-attention, and the update is newer than the request (status
 * timestamps are whole seconds, so an update from the request's own second
 * does not count — it can be the one from just before the prompt). A wrong
 * "yes" here only takes the pill away early; the terminal still asks.
 */
export const statusMovedOn = (entry: unknown, startedMs: number): boolean => {
  if (!entry || typeof entry !== 'object') return false;
  const e = entry as { status?: unknown; timestamp?: unknown };
  if (e.status === 'needs-attention' || typeof e.status !== 'string') return false;
  if (typeof e.timestamp !== 'number' || !Number.isFinite(e.timestamp)) return false;
  return e.timestamp > Math.floor(startedMs / 1000);
};

/** JSON with object keys sorted, so two equal inputs compare equal. */
export const stableJson = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
};

/**
 * Watches a session's transcript for the sign that the prompt was answered
 * in the terminal. The hook input has no tool_use id, so the watch learns it:
 * the `assistant` record whose `tool_use` block has this request's tool name
 * and exactly its input. That record can be written before the request
 * arrives or after it — measured: Claude Code appended it to the transcript
 * after the hook had connected — so it never counts as "moved on" itself.
 *
 * Moved on: a `user` record carrying a `tool_result` for a learned id (the
 * terminal allowed or denied), or a `user` record that is text (a typed
 * message, or Claude Code's "[Request interrupted…]" after Esc). A
 * tool_result for another call (a parallel tool that needed no prompt) does
 * not count — unless no id was learned, when any tool_result does: the safe
 * direction, since ending early only hands the prompt back to the terminal.
 */
export class TranscriptWatch {
  private readonly key: string;
  private readonly ids = new Set<string>();

  constructor(
    private readonly toolName: string,
    toolInput: Record<string, unknown>,
  ) {
    this.key = stableJson(toolInput);
  }

  /** Text written before the request: only learns the tool_use id. */
  learn(text: string): void {
    for (const rec of completeRecords(text)) this.learnFrom(rec);
  }

  /** Text appended since the request: true when the session moved on. */
  feed(text: string): boolean {
    let moved = false;
    for (const rec of completeRecords(text)) {
      this.learnFrom(rec);
      if (rec?.type === 'user' && this.answers(rec)) moved = true;
    }
    return moved;
  }

  private learnFrom(rec: any): void {
    if (rec?.type !== 'assistant') return;
    const content = rec.message?.content;
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (
        b?.type === 'tool_use' &&
        b.name === this.toolName &&
        typeof b.id === 'string' &&
        stableJson(b.input ?? {}) === this.key
      ) {
        this.ids.add(b.id);
      }
    }
  }

  private answers(rec: any): boolean {
    const content = rec.message?.content;
    if (typeof content === 'string') return content.trim() !== '';
    if (!Array.isArray(content)) return false;
    for (const b of content) {
      if (b?.type === 'tool_result') {
        if (this.ids.size === 0 || this.ids.has(b.tool_use_id)) return true;
      } else if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        return true;
      }
    }
    return false;
  }
}

/** The complete JSON records in `text`; the part after the last newline is not complete. */
const completeRecords = (text: string): any[] => {
  const lines = text.split('\n');
  lines.pop();
  const out: any[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a torn or foreign line
    }
  }
  return out;
};

// --- the broker: pending requests and their decisions ---

/** Why a request ended without a decision from CodeV. */
export type EndReason = 'timeout' | 'answered-elsewhere' | 'hook-gone' | 'session-ended' | 'turned-off';

/** The same, or the way CodeV decided it. For somebody who comes too late (`PermissionBroker.ended`). */
export type HowEnded = EndReason | Behavior | 'answer';

export type DecideResult =
  | 'applied'
  | 'no-such-request'
  | 'wrong-session'
  | 'wrong-nonce'
  /** Not a complete, valid answer to this request's questions; it stays pending. */
  | 'bad-answer'
  /** A plain allow would not answer this tool's prompt; it stays pending. */
  | 'cannot-allow';

export interface PendingRequest {
  id: string;
  nonce: string;
  request: HookRequest;
  startedMs: number;
  expiresMs: number;
}

/** What the renderer gets: no `toolInput` object, only the preview. */
export interface PendingView {
  id: string;
  nonce: string;
  sessionId: string;
  toolName: string;
  cwd: string;
  preview: InputPreview;
  /** False: the card has no Allow (see canPlainAllow). */
  canAllow: boolean;
  /** An AskUserQuestion the card can answer; null for anything else. */
  questions: Question[] | null;
  startedMs: number;
  expiresMs: number;
}

/** The questions of a request the pill can answer, or null. */
const questionsOf = (r: HookRequest): Question[] | null =>
  r.toolName === QUESTION_TOOL ? parseQuestions(r.toolInput) : null;

export interface BrokerDeps {
  now: () => number;
  /** 16 random bytes as hex. */
  randomHex: () => string;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
  /** The pending set changed (the pill redraws). */
  onChange: (pending: PendingView[]) => void;
  /** A request ended without a decision (for the log). */
  onEnd?: (r: PendingRequest, reason: EndReason) => void;
  holdMs?: number;
}

/** Constant-time string compare (same length first; both are our hex). */
const sameSecret = (a: string, b: string): boolean => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

/** So many ended requests are remembered, for a view that still shows one of them. */
const ENDED_KEPT = 50;

export class PermissionBroker {
  /** Request id → its session, and how it ended; oldest first. */
  private readonly over = new Map<string, { sessionId: string; how: HowEnded }>();
  private pending = new Map<
    string,
    PendingRequest & { respond: (line: string | null) => void; timer: unknown; watch: TranscriptWatch }
  >();

  constructor(private readonly deps: BrokerDeps) {}

  /**
   * A hook asked. `respond` writes to that hook's connection: a decision line,
   * or null to close it with nothing (no decision). It is called exactly once.
   */
  open(request: HookRequest, respond: (line: string | null) => void): PendingRequest {
    const now = this.deps.now();
    const hold = this.deps.holdMs ?? (request.toolName === QUESTION_TOOL ? QUESTION_HOLD_MS : HOLD_MS);
    let id = this.deps.randomHex();
    while (this.pending.has(id)) id = this.deps.randomHex();
    const req: PendingRequest = {
      id,
      nonce: this.deps.randomHex(),
      request,
      startedMs: now,
      expiresMs: now + hold,
    };
    const timer = this.deps.setTimer(() => this.end(id, 'timeout'), hold);
    const watch = new TranscriptWatch(request.toolName, request.toolInput);
    this.pending.set(id, { ...req, respond, timer, watch });
    this.changed();
    return req;
  }

  /** The pending request these three name, or why there is none. */
  private find(id: unknown, sessionId: unknown, nonce: unknown) {
    const p = typeof id === 'string' ? this.pending.get(id) : undefined;
    if (!p) return 'no-such-request' as const;
    if (p.request.sessionId !== sessionId) return 'wrong-session' as const;
    if (!sameSecret(p.nonce, nonce as string)) return 'wrong-nonce' as const;
    return p;
  }

  /**
   * The answers that `decide` would send for these choices, question → answer,
   * or why it would refuse. Decides nothing: for a second, confirming tap.
   */
  answersFor(
    id: unknown,
    sessionId: unknown,
    nonce: unknown,
    choices: unknown,
  ): Record<string, string> | Exclude<DecideResult, 'applied' | 'cannot-allow'> {
    const p = this.find(id, sessionId, nonce);
    if (typeof p === 'string') return p;
    const questions = questionsOf(p.request);
    return (questions && buildAnswers(questions, choices)) || 'bad-answer';
  }

  /**
   * A click on Allow, Deny or, on a question, Send (`answer`, with the
   * choices). Applied only when `id` is pending now, belongs to `sessionId`,
   * and `nonce` is the one issued for it; then the request is gone, so the
   * same decision cannot be applied twice.
   */
  decide(
    id: unknown,
    sessionId: unknown,
    nonce: unknown,
    behavior: unknown,
    choices?: unknown,
  ): DecideResult {
    if (behavior !== 'allow' && behavior !== 'deny' && behavior !== 'answer') return 'no-such-request';
    const p = this.find(id, sessionId, nonce);
    if (typeof p === 'string') return p;
    const { toolName, toolInput } = p.request;
    let line: string;
    if (behavior === 'answer') {
      const answers = this.answersFor(id, sessionId, nonce, choices);
      if (typeof answers === 'string') return answers;
      line = answerOutput(toolInput, answers);
    } else if (behavior === 'allow') {
      if (!canPlainAllow(toolName)) return 'cannot-allow';
      line = decisionOutput('allow');
    } else {
      // Esc on a question stops the turn; without that the model goes on
      // with an error where it wanted an answer, and may ask again.
      line = decisionOutput('deny', toolName === QUESTION_TOOL);
    }
    this.remove(id as string, behavior);
    p.respond(line);
    this.changed();
    return 'applied';
  }

  /** How a request that is not pending any more ended; null when it is not known (any more). */
  ended(id: unknown): HowEnded | null {
    return this.over.get(id as string)?.how ?? null;
  }

  /** How the newest ended request of a session ended. */
  lastEnded(sessionId: string): HowEnded | null {
    return [...this.over.values()].filter((o) => o.sessionId === sessionId).pop()?.how ?? null;
  }

  /** The hook's connection closed (Claude Code dropped the hook). */
  hookGone(id: string): void {
    this.end(id, 'hook-gone');
  }

  /** The process that asked is gone; its hook can outlive it and still hold the line. */
  sessionEnded(id: string): void {
    this.end(id, 'session-ended');
  }

  /** New statuses: end each request whose session moved on. */
  onStatuses(statuses: Record<string, unknown>): void {
    for (const p of [...this.pending.values()]) {
      if (statusMovedOn(statuses?.[p.request.sessionId], p.startedMs)) {
        this.end(p.id, 'answered-elsewhere');
      }
    }
  }

  /**
   * The transcript of `id`'s session: `prior` is its tail from before the
   * request (it only teaches the watch the tool_use id), then each call's
   * `appended` is what was written since.
   */
  onTranscript(id: string, appended: string, prior = ''): void {
    const p = this.pending.get(id);
    if (!p) return;
    if (prior) p.watch.learn(prior);
    if (p.watch.feed(appended)) this.end(id, 'answered-elsewhere');
  }

  /** The feature was turned off, or CodeV quits: every request back to the terminal. */
  endAll(): void {
    for (const id of [...this.pending.keys()]) this.end(id, 'turned-off');
  }

  list(): PendingRequest[] {
    return [...this.pending.values()].map(({ respond: _r, timer: _t, watch: _w, ...p }) => p);
  }

  views(): PendingView[] {
    return this.list()
      .sort((a, b) => a.startedMs - b.startedMs)
      .map((p) => ({
        id: p.id,
        nonce: p.nonce,
        sessionId: p.request.sessionId,
        toolName: p.request.toolName,
        cwd: p.request.cwd,
        preview: inputPreview(p.request.toolName, p.request.toolInput),
        canAllow: canPlainAllow(p.request.toolName),
        questions: questionsOf(p.request),
        startedMs: p.startedMs,
        expiresMs: p.expiresMs,
      }));
  }

  private end(id: string, reason: EndReason): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.remove(id, reason);
    p.respond(null);
    this.deps.onEnd?.(p, reason);
    this.changed();
  }

  private remove(id: string, how: HowEnded): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.deps.clearTimer(p.timer);
    this.pending.delete(id);
    this.over.set(id, { sessionId: p.request.sessionId, how });
    if (this.over.size > ENDED_KEPT) this.over.delete(this.over.keys().next().value as string);
  }

  private changed(): void {
    this.deps.onChange(this.views());
  }
}
