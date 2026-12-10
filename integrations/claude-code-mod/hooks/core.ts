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
  waiting: string[];
  working: number;
  idle: number;
  /** This session's own row, when the list had it. */
  self: LiveSession | null;
};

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
export const parseHookStatus = (text: string): string | null => {
  try {
    return str((JSON.parse(text) as { status?: unknown })?.status);
  } catch {
    return null;
  }
};

/**
 * Which bucket a live session belongs to. Waiting = it asked for the person
 * (CodeV's hook wrote `needs-attention`: a permission prompt or a question),
 * or Claude Code itself reports `waiting`. Working = Claude Code reports it
 * `busy`. Everything else that runs is idle (`idle`, `shell`, unknown).
 */
export const bucketOf = (session: LiveSession, hookStatus: string | null): Bucket => {
  if (hookStatus === 'needs-attention' || session.status === 'waiting') return 'waiting';
  if (session.status === 'busy') return 'working';
  return 'idle';
};

export const displayName = (s: LiveSession): string =>
  s.title.trim() || s.sessionId.slice(0, 8);

/** Counts the live sessions, leaving this session out of the counts. */
export const summarize = (
  sessions: LiveSession[],
  hookStatus: (sessionId: string) => string | null,
  selfId: string | null,
): Summary => {
  const summary: Summary = { waiting: [], working: 0, idle: 0, self: null };
  for (const s of sessions) {
    if (selfId && s.sessionId === selfId) {
      summary.self = s;
      continue;
    }
    const bucket = bucketOf(s, hookStatus(s.sessionId));
    if (bucket === 'waiting') summary.waiting.push(displayName(s));
    else if (bucket === 'working') summary.working += 1;
    else summary.idle += 1;
  }
  summary.waiting.sort((a, b) => a.localeCompare(b));
  return summary;
};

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
  if (s.waiting.length === 0) return `CodeV · 0 waiting · ${counts}`;
  const shown = s.waiting.slice(0, maxNames).map((n) => clip(n, nameWidth));
  const more = s.waiting.length - shown.length;
  const names = shown.join(', ') + (more > 0 ? `, +${more}` : '');
  return `CodeV · ${s.waiting.length} waiting: ${names} · ${counts}`;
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
): string => {
  if (sessions.length === 0) return 'No live Claude Code sessions.';
  const groups: Record<Bucket, LiveSession[]> = { waiting: [], working: [], idle: [] };
  for (const s of sessions) groups[bucketOf(s, hookStatus(s.sessionId))].push(s);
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
 * The next poll delay: back to `base` when something changed, otherwise
 * doubled up to `max`, so a quiet machine is polled rarely.
 */
export const nextDelay = (prev: number, changed: boolean, base = 15_000, max = 120_000): number =>
  changed ? base : Math.min(max, Math.max(base, prev * 2));

/** Splits `/codev` arguments into a sub-command and the rest. */
export const parseArgs = (
  args: string,
): { cmd: 'list' } | { cmd: 'find'; query: string } | { cmd: 'copy' } | { cmd: 'help' } => {
  const text = args.trim();
  if (!text || text === 'list') return { cmd: 'list' };
  const [head, ...rest] = text.split(/\s+/);
  if (head === 'copy') return { cmd: 'copy' };
  if (head === 'find' || head === 'search') {
    const query = rest.join(' ').trim();
    return query ? { cmd: 'find', query } : { cmd: 'help' };
  }
  return { cmd: 'help' };
};

export const HELP =
  '/codev — live sessions · /codev find <text> — search transcripts · /codev copy — copy this session\'s reference';
