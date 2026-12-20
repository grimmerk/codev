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
 *  ③ A click comes back as (id, session, nonce, allow|deny). It is applied
 *    only to that exact pending request, once: the hook prints the decision.
 *  ④ Otherwise the request ends with NO decision — the hook prints nothing
 *    and Claude Code's own prompt in the terminal decides: after
 *    HOLD_MS, when the terminal answered first (the session's status or
 *    transcript moved on), when the hook went away, or when the feature is
 *    turned off. Nothing here ever decides on its own.
 */

/** How long the pill holds a request before handing it back to the terminal. */
export const HOLD_MS = 110_000;

/** The `timeout` written into settings.json for the hook: above HOLD_MS. */
export const HOOK_TIMEOUT_SEC = 120;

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

export const DENY_MESSAGE = "Denied from CodeV's notch pill.";

/**
 * The line the hook prints for a decision (Claude Code's PermissionRequest
 * output). Only a plain allow or deny: no `updatedInput`, no
 * `updatedPermissions` (an "always allow" would write a permission rule; that
 * stays in the terminal), and a deny does not interrupt the turn.
 */
export const decisionOutput = (behavior: Behavior): string =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision:
        behavior === 'allow'
          ? { behavior: 'allow' }
          : { behavior: 'deny', message: DENY_MESSAGE },
    },
  });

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
  /** A line was shortened (it ends in "…"). */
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
  } else if (text(input.url)) {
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
  const shortSummary = clampLine(summary.replace(/\s+/g, ' ').trim() || toolName, 120);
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

/**
 * Transcript text appended since the request arrived says the session moved
 * on: a complete `user` record (a tool result — the terminal allowed, or a
 * typed message) or `assistant` record (the turn went on). Other records
 * (system notes, attachments, progress) are written while a prompt waits and
 * do not count. A line still being written (no newline yet) is ignored; it
 * is read again on the next check.
 */
export const transcriptMovedOn = (appended: string): boolean => {
  const lines = appended.split('\n');
  lines.pop(); // the part after the last newline: incomplete
  for (const line of lines) {
    if (!line.trim()) continue;
    let rec: any;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec && (rec.type === 'user' || rec.type === 'assistant')) return true;
  }
  return false;
};

// --- the broker: pending requests and their decisions ---

/** Why a request ended without a decision from the pill. */
export type EndReason = 'timeout' | 'answered-elsewhere' | 'hook-gone' | 'turned-off';

export type DecideResult = 'applied' | 'no-such-request' | 'wrong-session' | 'wrong-nonce';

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
  startedMs: number;
  expiresMs: number;
}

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

export class PermissionBroker {
  private pending = new Map<
    string,
    PendingRequest & { respond: (line: string | null) => void; timer: unknown }
  >();

  constructor(private readonly deps: BrokerDeps) {}

  /**
   * A hook asked. `respond` writes to that hook's connection: a decision line,
   * or null to close it with nothing (no decision). It is called exactly once.
   */
  open(request: HookRequest, respond: (line: string | null) => void): PendingRequest {
    const now = this.deps.now();
    const hold = this.deps.holdMs ?? HOLD_MS;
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
    this.pending.set(id, { ...req, respond, timer });
    this.changed();
    return req;
  }

  /**
   * A click on Allow or Deny. Applied only when `id` is pending now, belongs
   * to `sessionId`, and `nonce` is the one issued for it; then the request is
   * gone, so the same decision cannot be applied twice.
   */
  decide(id: unknown, sessionId: unknown, nonce: unknown, behavior: unknown): DecideResult {
    if (behavior !== 'allow' && behavior !== 'deny') return 'no-such-request';
    const p = typeof id === 'string' ? this.pending.get(id) : undefined;
    if (!p) return 'no-such-request';
    if (p.request.sessionId !== sessionId) return 'wrong-session';
    if (!sameSecret(p.nonce, nonce as string)) return 'wrong-nonce';
    this.remove(id as string);
    p.respond(decisionOutput(behavior));
    this.changed();
    return 'applied';
  }

  /** The hook's connection closed (Claude Code dropped the hook). */
  hookGone(id: string): void {
    this.end(id, 'hook-gone');
  }

  /** New statuses: end each request whose session moved on. */
  onStatuses(statuses: Record<string, unknown>): void {
    for (const p of [...this.pending.values()]) {
      if (statusMovedOn(statuses?.[p.request.sessionId], p.startedMs)) {
        this.end(p.id, 'answered-elsewhere');
      }
    }
  }

  /** The transcript of `id`'s session grew by `appended` since the request. */
  onTranscript(id: string, appended: string): void {
    if (this.pending.has(id) && transcriptMovedOn(appended)) this.end(id, 'answered-elsewhere');
  }

  /** The feature was turned off, or CodeV quits: every request back to the terminal. */
  endAll(): void {
    for (const id of [...this.pending.keys()]) this.end(id, 'turned-off');
  }

  list(): PendingRequest[] {
    return [...this.pending.values()].map(({ respond: _r, timer: _t, ...p }) => p);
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
        startedMs: p.startedMs,
        expiresMs: p.expiresMs,
      }));
  }

  private end(id: string, reason: EndReason): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.remove(id);
    p.respond(null);
    this.deps.onEnd?.(p, reason);
    this.changed();
  }

  private remove(id: string): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.deps.clearTimer(p.timer);
    this.pending.delete(id);
  }

  private changed(): void {
    this.deps.onChange(this.views());
  }
}
