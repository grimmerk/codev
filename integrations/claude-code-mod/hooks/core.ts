// Pure logic of the CodeV Claude Code mod: parse what `codev session` prints,
// sort live sessions into waiting / working / idle, and format the band, the
// status-line entry and the `/codev` replies. No `$`, no I/O: register.tsx
// does the reading, so this file is unit-tested with Vitest from the repo.

export type Bucket = 'waiting' | 'working' | 'idle';

/** One live session, as the mod uses it (a subset of the CLI's JSON row). */
export type LiveSession = {
  sessionId: string;
  title: string;
  account: string;
  /** `busy` / `idle` / `shell` / … from Claude Code's sessions/<pid>.json. */
  status: string | null;
  lastActivity: string | null;
};

export type Summary = {
  /** The other sessions waiting for the person, by name. */
  waiting: string[];
  /** Whether this session waits too: counted, not named (the person is here). */
  selfWaiting?: boolean;
  working: number;
  idle: number;
  /** This session's own row, when the list had it. */
  self: LiveSession | null;
};

/** This session's state as the engine reports it (`session.state`). */
export type SelfState = 'busy' | 'waiting' | 'idle';

export type SelfIdentity = { sessionId: string; title: string };

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * Parses `codev session list --live` (or `search`) JSON. Returns null when the
 * text is not the CLI's shape, so a caller can tell "no sessions" from "the
 * CLI printed something else".
 */
export const parseSessionList = (text: string): LiveSession[] | null => {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const rows = (data as { sessions?: unknown })?.sessions;
  if (!Array.isArray(rows)) return null;
  const out: LiveSession[] = [];
  for (const row of rows) {
    const r = row as Record<string, unknown>;
    const sessionId = str(r?.sessionId);
    if (!sessionId) continue;
    out.push({
      sessionId,
      title: str(r.title) ?? '',
      account: str(r.account) ?? '',
      status: str(r.status),
      lastActivity: str(r.lastActivity),
    });
  }
  return out;
};

/**
 * Reads one CodeV hook status file (`~/.claude/codev-status/<id>.json`, written
 * by CodeV's Claude Code hooks): `{"status":"needs-attention", …}`. Anything
 * unreadable is null.
 */
export const parseHookStatus = (text: string): string | null => parseHookEntry(text).status;

/** One hook status file: its status and the Unix second the hook wrote it. */
export type HookEntry = { status: string | null; timestamp: number | null };

export const parseHookEntry = (text: string): HookEntry => {
  try {
    const j = JSON.parse(text) as { status?: unknown; timestamp?: unknown };
    const t = j?.timestamp;
    return { status: str(j?.status), timestamp: typeof t === 'number' && Number.isFinite(t) ? t : null };
  } catch {
    return { status: null, timestamp: null };
  }
};

/**
 * A `working` file no hook has touched for this long is a session parked at
 * a prompt Claude Code fires no hook for. The same rule and number as the
 * CodeV window's dots (src/session-dot-status.ts, STALE_WORKING_SEC); a
 * repo test checks the two agree, since this file cannot import from src/.
 */
export const STALE_WORKING_SEC = 10 * 60;

/**
 * A session's status from both sources, the newer one winning on a wait.
 * CodeV's hook writes `needs-attention` only for PermissionRequest, but
 * Claude Code's registration also says `waiting` for input, a dialog, a goal
 * proposal, a sandbox or worker request. So a registration `waiting` read at
 * `pollAtMs` counts (as `needs-attention`) unless the hook file was written
 * after that poll: then the file is fresher (the person answered) and wins.
 * With no file at all, `bucketOf` reads the registration itself.
 */
export const statusFromSources = (
  file: (HookEntry & { mtimeMs: number }) | null | undefined,
  registrationStatus: string | null | undefined,
  pollAtMs: number,
  nowSec: number,
): string | null => {
  if (file && registrationStatus === 'waiting' && file.mtimeMs <= pollAtMs) return 'needs-attention';
  return effectiveHookStatus(file, nowSec);
};

/** The status a hook file stands for now: a stale `working` reads as idle. */
export const effectiveHookStatus = (entry: HookEntry | null | undefined, nowSec: number): string | null => {
  if (!entry) return null;
  if (
    entry.status === 'working' &&
    entry.timestamp !== null &&
    entry.timestamp > 0 &&
    nowSec - entry.timestamp > STALE_WORKING_SEC
  )
    return 'idle';
  return entry.status;
};

/**
 * Which bucket a live session belongs to. `hookStatus` is the session's
 * status as `statusFromSources` gives it: its CodeV hook status file (the
 * file the window's dots and the notch pill read for a Claude Code session;
 * the window also merges a Term-tab program's own OSC 7501 report, which the
 * mod does not read), with a registration `waiting` newer than the file
 * folded in as `needs-attention`. `needs-attention` (a permission prompt, an
 * AskUserQuestion dialog, any other wait) is waiting, then `working` /
 * `idle`. Only a session with no file (CodeV's hooks not installed) falls
 * back to the registration: `waiting` is waiting, `busy` working, anything
 * else idle.
 *
 * `selfState`, for this session only, is the engine's own word
 * (`session.state`), fresher than any file: it decides alone.
 */
export const bucketOf = (session: LiveSession, hookStatus: string | null, selfState?: SelfState | null): Bucket => {
  if (selfState) return selfState === 'busy' ? 'working' : selfState;
  if (hookStatus === 'needs-attention') return 'waiting';
  if (hookStatus === 'working') return 'working';
  if (hookStatus !== null) return 'idle';
  if (session.status === 'waiting') return 'waiting';
  if (session.status === 'busy') return 'working';
  return 'idle';
};

export const displayName = (s: LiveSession): string =>
  s.title.trim() || s.sessionId.slice(0, 8);

/**
 * Counts the live sessions, this one included: while this session runs a
 * turn it is working. Its bucket comes from `selfState` (the engine's
 * `session.state`) when known, else from the same files as the others. When
 * the list lacks this session but its state is known, it is still counted.
 */
export const summarize = (
  sessions: LiveSession[],
  hookStatus: (sessionId: string) => string | null,
  selfId: string | null,
  selfState: SelfState | null = null,
): Summary => {
  const summary: Summary = { waiting: [], working: 0, idle: 0, self: null };
  // A null name is this session: counted, never named among the waiting.
  const add = (bucket: Bucket, name: string | null) => {
    if (bucket === 'waiting') {
      if (name === null) summary.selfWaiting = true;
      else summary.waiting.push(name);
    } else if (bucket === 'working') summary.working += 1;
    else summary.idle += 1;
  };
  for (const s of sessions) {
    const isSelf = !!selfId && s.sessionId === selfId;
    if (isSelf) summary.self = s;
    add(bucketOf(s, hookStatus(s.sessionId), isSelf ? selfState : null), isSelf ? null : displayName(s));
  }
  if (selfId && !summary.self && selfState) add(selfState === 'busy' ? 'working' : selfState, null);
  summary.waiting.sort((a, b) => a.localeCompare(b));
  return summary;
};

/**
 * What a CLI poll can change for the band: which sessions run and their
 * titles, plus the registration status of a session with no hook file (the
 * only one whose bucket it decides). A session with a file flips busy/idle
 * every turn, and `lastActivity` moves on every turn: either would keep the
 * CLI poll from ever backing off.
 */
export const listKey = (sessions: LiveSession[], hasHookFile: (sessionId: string) => boolean): string =>
  JSON.stringify(sessions.map((s) => [s.sessionId, s.title, hasHookFile(s.sessionId) ? null : s.status]));

/** Whether two JSON-shaped values are equal (the band, a summary). */
export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;

/**
 * The band's one line. Waiting sessions are named (up to `maxNames`, the rest
 * counted), because those are the ones that need the person.
 */
export const formatBand = (s: Summary, maxNames = 3, nameWidth = 28): string => {
  const counts = `${s.working} working · ${s.idle} idle`;
  const total = s.waiting.length + (s.selfWaiting ? 1 : 0);
  const incl = s.selfWaiting ? ' (incl. this)' : '';
  if (s.waiting.length === 0) return `CodeV · ${total} waiting${incl} · ${counts}`;
  const shown = s.waiting.slice(0, maxNames).map((n) => clip(n, nameWidth));
  const more = s.waiting.length - shown.length;
  const names = shown.join(', ') + (more > 0 ? `, +${more}` : '');
  return `CodeV · ${total} waiting${incl}: ${names} → /codev waiting · ${counts}`;
};

/** The status-line entry: this session's title and short id. */
export const formatSelf = (self: SelfIdentity | null): string | undefined => {
  if (!self) return undefined;
  const title = self.title.trim();
  const short = self.sessionId.slice(0, 8);
  return title ? `${clip(title, 40)} · ${short}` : short;
};

/** What `/codev copy` puts on the clipboard: CodeV's ⌃⌘I reference form. */
export const formatReference = (self: SelfIdentity): string =>
  self.title.trim() ? `${self.title.trim()} (${self.sessionId})` : self.sessionId;

const ago = (iso: string | null, nowMs: number): string => {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const min = Math.max(0, Math.round((nowMs - t) / 60_000));
  if (min < 60) return `${min}m`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
};

/** `/codev`: live sessions grouped waiting → working → idle, idle capped. */
export const formatList = (
  sessions: LiveSession[],
  hookStatus: (sessionId: string) => string | null,
  selfId: string | null,
  nowMs: number,
  idleCap = 8,
  selfState: SelfState | null = null,
): string => {
  if (sessions.length === 0) return 'No live Claude Code sessions.';
  const groups: Record<Bucket, LiveSession[]> = { waiting: [], working: [], idle: [] };
  for (const s of sessions)
    groups[bucketOf(s, hookStatus(s.sessionId), s.sessionId === selfId ? selfState : null)].push(s);
  const lines: string[] = [];
  for (const bucket of ['waiting', 'working', 'idle'] as const) {
    const list = [...groups[bucket]].sort(
      (a, b) => Date.parse(b.lastActivity ?? '') - Date.parse(a.lastActivity ?? '') || 0,
    );
    if (list.length === 0) continue;
    lines.push(`${bucket} (${list.length})`);
    const cap = bucket === 'idle' ? idleCap : list.length;
    for (const s of list.slice(0, cap)) {
      const me = s.sessionId === selfId ? ' (this session)' : '';
      const name = s.title.trim() ? clip(s.title.trim(), 48) : '(untitled)';
      const when = ago(s.lastActivity, nowMs);
      lines.push(
        `  ${name}  ${s.sessionId.slice(0, 8)} ${s.account}${when ? ` ${when}` : ''}${me}`,
      );
    }
    if (list.length > cap) lines.push(`  … ${list.length - cap} more`);
  }
  return lines.join('\n');
};

/** `/codev find`: one line per hit, newest activity first as the CLI sorts. */
export const formatSearch = (query: string, sessions: LiveSession[] | null, limit = 8): string => {
  if (sessions === null) return `codev session search printed something unexpected.`;
  if (sessions.length === 0) return `No session mentions "${query}".`;
  return sessions
    .slice(0, limit)
    .map((s) => `${s.title.trim() ? clip(s.title.trim(), 48) : '(untitled)'}  ${s.sessionId.slice(0, 8)} ${s.account}`)
    .join('\n');
};

/** How a command runs the CLI: the program and the arguments before `session`. */
export type CliCommand = { argv: string[]; env?: Record<string, string> };

/**
 * The app CodeV's generated `~/.config/codev/accounts.sh` runs for
 * `codev session` — the app launched last, which may be a dev build outside
 * /Applications. Returns the `.app` path, `$HOME` expanded, or null.
 */
export const appFromAccountsSh = (text: string, home: string): string | null => {
  const m = text.match(/"([^"]+?\.app)\/Contents\/Resources\/cli\/codev-session\.js"/);
  const app = m?.[1];
  if (!app) return null;
  return app.replace(/^\$HOME(?=\/)/, home).replace(/^~(?=\/)/, home);
};

/** The command that runs the app-bundled CLI as plain Node. */
export const appCli = (app: string): CliCommand => ({
  argv: [`${app}/Contents/MacOS/CodeV`, `${app}/Contents/Resources/cli/codev-session.js`],
  env: { ELECTRON_RUN_AS_NODE: '1' },
});

/**
 * The next CLI poll delay: back to `base` when the session list changed,
 * otherwise doubled up to `max`. Status changes do not wait for it: the
 * status files are re-read on every short tick (see register.tsx).
 */
export const nextDelay = (prev: number, changed: boolean, base = 15_000, max = 120_000): number =>
  changed ? base : Math.min(max, Math.max(base, prev * 2));

/** Splits `/codev` arguments into a sub-command and the rest. */
export type Parsed =
  | { cmd: 'list' }
  | { cmd: 'find'; query: string }
  | { cmd: 'copy' }
  | { cmd: 'waiting' }
  | { cmd: 'ask'; target: string; question: string }
  | { cmd: 'orchestrate'; goal: string }
  | { cmd: 'orchestrate-status' }
  | { cmd: 'orchestrate-stop' }
  | { cmd: 'help' };

export const parseArgs = (args: string): Parsed => {
  const text = args.trim();
  if (!text || text === 'list') return { cmd: 'list' };
  const [head, ...rest] = text.split(/\s+/);
  if (head === 'copy') return { cmd: 'copy' };
  if (head === 'waiting') return { cmd: 'waiting' };
  if (head === 'orchestrate') {
    const goal = unquote(rest.join(' '));
    if (goal === 'stop') return { cmd: 'orchestrate-stop' };
    return goal ? { cmd: 'orchestrate', goal } : { cmd: 'orchestrate-status' };
  }
  if (head === 'ask') {
    const ask = parseAsk(text.slice(head.length));
    return ask ? { cmd: 'ask', ...ask } : { cmd: 'help' };
  }
  if (head === 'find' || head === 'search') {
    const query = rest.join(' ').trim();
    return query ? { cmd: 'find', query } : { cmd: 'help' };
  }
  return { cmd: 'help' };
};

export const HELP = [
  '/codev — live sessions by status',
  '/codev waiting — sessions waiting for you, with their last reply',
  '/codev ask <title|id> <question> — ask a running session (via SendMessage)',
  '/codev find <text> — search transcripts',
  "/codev copy — copy this session's reference",
  '/codev orchestrate <goal> — WATCH-ONLY run: a ledger of every session, reports what needs you (stop: /codev orchestrate stop)',
  'A title with spaces goes in quotes: /codev ask "release notes" is it done?',
].join('\n');

const unquote = (t: string): string => {
  const q = t.trim();
  return q.length >= 2 && /^["'].*["']$/.test(q) && q[0] === q[q.length - 1] ? q.slice(1, -1) : q;
};

/**
 * `/codev ask <target> <question>`: the target is a quoted title or one word
 * (an id prefix or a one-word title); the question is the rest, quotes off.
 */
export const parseAsk = (rest: string): { target: string; question: string } | null => {
  const text = rest.trim();
  const m = text.match(/^"([^"]+)"\s*(.*)$/s) ?? text.match(/^'([^']+)'\s*(.*)$/s) ?? text.match(/^(\S+)\s*(.*)$/s);
  if (!m) return null;
  const target = (m[1] ?? '').trim();
  const question = unquote(m[2] ?? '');
  return target && question ? { target, question } : null;
};

/** A string as one POSIX shell word. */
export const shq = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The CLI as a shell command the model can paste into Bash. */
export const cliShell = (cli: CliCommand): string =>
  [...Object.entries(cli.env ?? {}).map(([k, v]) => `${k}=${shq(v)}`), ...cli.argv.map(shq)].join(' ');

/** One row of `codev session show`, the fields `/codev ask` reads. */
export type ShownSession = LiveSession & {
  live: boolean;
  sendTo: string | null;
  oneTurnCommand: string | null;
  reference: string;
};

export const parseShow = (text: string): ShownSession[] | null => {
  const base = parseSessionList(text);
  if (!base) return null;
  const rows = (JSON.parse(text) as { sessions: Record<string, unknown>[] }).sessions.filter(
    (r) => typeof r?.sessionId === 'string',
  );
  return base.map((s, i) => {
    const r = rows[i] ?? {};
    return {
      ...s,
      live: r.live === true,
      sendTo: str(r.sendTo),
      oneTurnCommand: str(r.oneTurnCommand),
      reference: str(r.reference) ?? formatReference({ sessionId: s.sessionId, title: s.title }),
    };
  });
};

export type AskDecision =
  | { kind: 'refuse'; text: string }
  | { kind: 'not-running'; text: string }
  | { kind: 'ask'; target: ShownSession };

/**
 * Whether `/codev ask` may go ahead. Refuses: no match, several matches, this
 * session, and a target waiting on the person (a permission prompt or a
 * question: never answered for them). A target that is not running gets its
 * one-turn command shown, to run only if the person says so.
 */
export const decideAsk = (
  matches: ShownSession[],
  hookStatus: (sessionId: string) => string | null,
  selfId: string | null,
): AskDecision => {
  if (matches.length === 0) return { kind: 'refuse', text: 'No session matches that title or id.' };
  if (matches.length > 1)
    return {
      kind: 'refuse',
      text: [
        `${matches.length} sessions match; use an id prefix:`,
        ...matches.slice(0, 8).map((m) => `  ${m.sessionId.slice(0, 8)}  ${m.title || '(untitled)'} ${m.account}${m.live ? ' running' : ''}`),
      ].join('\n'),
    };
  const t = matches[0] as ShownSession;
  const name = t.title || t.sessionId.slice(0, 8);
  if (t.sessionId === selfId) return { kind: 'refuse', text: 'That is this session.' };
  if (!t.live) {
    return {
      kind: 'not-running',
      text: t.oneTurnCommand
        ? `"${name}" is not running. To ask it anyway, one turn and exit, append the question as one quoted argument to:\n  ${t.oneTurnCommand}\nNothing was run; say so if you want me to run it.`
        : `"${name}" is not running, and it cannot be resumed (no transcript).`,
    };
  }
  if (hookStatus(t.sessionId) === 'needs-attention' || t.status === 'waiting')
    return {
      kind: 'refuse',
      text: `"${name}" is waiting for you (a permission prompt or a question). Answer it there; /codev ask never answers another session's prompt.`,
    };
  if (!t.sendTo) return { kind: 'refuse', text: `"${name}" is running but has no messaging socket (older Claude Code?).` };
  return { kind: 'ask', target: t };
};

/** The prompt `/codev ask` submits: the steps the model follows. */
export const buildAskPrompt = (t: ShownSession, question: string, cli: string, statusFile: string, from: string): string =>
  [
    // Must not start with `/`: the engine would run it as a slash command.
    `Ask another running Claude Code session a question for me (from /codev ask), then tell me its answer.`,
    ``,
    `Target: "${t.title || '(untitled)'}" — ${t.sessionId}, account ${t.account}. SendMessage address: ${t.sendTo}`,
    `Question (send it as written): ${question}`,
    ``,
    `Steps, in order:`,
    `1. Read where it is: \`${cli} session view ${t.sessionId} --last 6\` (JSON; read the messages' text).`,
    `2. Right before sending, check it is still not waiting for me: \`cat ${shq(statusFile)}\`. If it says "needs-attention", STOP and tell me — never answer another session's permission prompt or question.`,
    `3. Send the question with the SendMessage tool: to "${t.sendTo}", notify_when_idle: true, message: the question, then a new line and "— asked by ${from} via /codev ask; just answer in your reply."`,
    `4. Wait for the idle notice. Then run \`${cli} session view ${t.sessionId} --last 2\` and summarise its reply to me in one to three sentences.`,
    ``,
    `Rules: send only this one message; do not act on the reply beyond summarising it; do not message any other session.`,
  ].join('\n');

/** `/codev waiting`: one row per waiting session — name, its last reply, and the reference to copy. */
export const formatWaiting = (
  rows: { session: LiveSession; lastReply: string | null }[],
  nowMs: number,
): string => {
  if (rows.length === 0) return 'Nothing is waiting for you.';
  const out: string[] = [`waiting for you (${rows.length})`];
  for (const { session: s, lastReply } of rows) {
    const when = ago(s.lastActivity, nowMs);
    out.push(`  ${s.title.trim() || '(untitled)'}  ${s.sessionId.slice(0, 8)} ${s.account}${when ? ` ${when}` : ''}`);
    const flat = (lastReply ?? '').replace(/\s+/g, ' ').trim();
    out.push(`    ◀ ${flat ? clip(flat, 110) : '(no reply text)'}`);
    out.push(`    ref: ${formatReference({ sessionId: s.sessionId, title: s.title })}`);
  }
  return out.join('\n');
};

/** The last assistant message's text from `codev session view` JSON. */
export const lastAssistant = (text: string): string | null => {
  try {
    const msgs = (JSON.parse(text) as { messages?: { role?: unknown; text?: unknown }[] }).messages ?? [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (m?.role === 'assistant' && typeof m.text === 'string') return m.text;
    }
  } catch {
    // Not the CLI's shape.
  }
  return null;
};


// ---- Watch-only orchestrator prototype (ORCHESTRATOR.md §9) ----
// No spawning, no sending: it records the fleet in a ledger and reports the
// sessions that need the person. Everything else needs their approval first.

export type LedgerSession = { title: string; account: string; state: Bucket; since: string; lastActivity: string | null };

export type Ledger = {
  schema: 1;
  mode: 'watch-only';
  runId: string;
  goal: string;
  orchestrator: { sessionId: string | null };
  startedAt: string;
  updatedAt: string;
  ticks: number;
  sessions: Record<string, LedgerSession>;
  escalations: { at: string; sessionId: string; title: string; why: string }[];
  events: { at: string; text: string }[];
};

export const newLedger = (goal: string, selfId: string | null, nowIso: string): Ledger => ({
  schema: 1,
  mode: 'watch-only',
  runId: `${nowIso.replace(/[:.]/g, '-')}-${goal.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'run'}`,
  goal,
  orchestrator: { sessionId: selfId },
  startedAt: nowIso,
  updatedAt: nowIso,
  ticks: 0,
  sessions: {},
  escalations: [],
  events: [{ at: nowIso, text: 'run started (watch-only: no spawning, no sending)' }],
});

/**
 * One tick: every running session's state into the ledger, a line per
 * change, and an escalation for each session that newly waits on the person.
 * Sessions that stopped running are dropped with a line. Pure.
 */
export const tickLedger = (
  ledger: Ledger,
  sessions: LiveSession[],
  hookStatus: (sessionId: string) => string | null,
  selfId: string | null,
  nowIso: string,
): { ledger: Ledger; newlyWaiting: string[] } => {
  const next: Ledger = { ...ledger, sessions: {}, events: [...ledger.events], escalations: [...ledger.escalations] };
  const newlyWaiting: string[] = [];
  for (const s of sessions) {
    if (s.sessionId === selfId) continue;
    const state = bucketOf(s, hookStatus(s.sessionId));
    const before = ledger.sessions[s.sessionId];
    const name = displayName(s);
    if (!before) next.events.push({ at: nowIso, text: `${name}: seen, ${state}` });
    else if (before.state !== state) next.events.push({ at: nowIso, text: `${name}: ${before.state} → ${state}` });
    if (state === 'waiting' && before?.state !== 'waiting') {
      newlyWaiting.push(name);
      next.escalations.push({ at: nowIso, sessionId: s.sessionId, title: name, why: 'waiting for you (permission prompt or question)' });
    }
    next.sessions[s.sessionId] = {
      title: s.title,
      account: s.account,
      state,
      since: before && before.state === state ? before.since : nowIso,
      lastActivity: s.lastActivity,
    };
  }
  for (const [id, old] of Object.entries(ledger.sessions)) {
    if (!next.sessions[id]) next.events.push({ at: nowIso, text: `${old.title || id.slice(0, 8)}: stopped running` });
  }
  next.events = next.events.slice(-200);
  next.escalations = next.escalations.slice(-200);
  next.ticks = ledger.ticks + 1;
  next.updatedAt = nowIso;
  return { ledger: next, newlyWaiting };
};

/** `/codev orchestrate` with no goal: what the run is and who needs the person. */
export const formatLedger = (l: Ledger, path: string): string => {
  const rows = Object.entries(l.sessions);
  const waiting = rows.filter(([, s]) => s.state === 'waiting');
  const working = rows.filter(([, s]) => s.state === 'working').length;
  return [
    `orchestrating (watch-only): ${l.goal}`,
    `ledger: ${path} · ${l.ticks} ticks · ${rows.length} sessions (${waiting.length} waiting, ${working} working)`,
    ...(waiting.length
      ? ['needs you:', ...waiting.map(([id, s]) => `  ${s.title || '(untitled)'}  ${id.slice(0, 8)} ${s.account} since ${s.since.slice(11, 16)}`)]
      : ['nothing needs you']),
  ].join('\n');
};
