/**
 * The Codex threads on this Mac, of every Codex account CodeV knows: what
 * `codev session list --codex` prints and the Sessions tab shows. Read only.
 *
 * Per home, the first that answers:
 * 1. its daemon, when one runs: `thread/list` (a few milliseconds);
 * 2. Codex's own table of threads, `state_<n>.sqlite`, through macOS's
 *    `/usr/bin/sqlite3` (about 10 ms, and no process to start). It has no
 *    published description, so its rows are checked before they are used;
 * 3. a Codex server started for the question: `thread/list` (over a second).
 *
 * What was said is always read by the protocol (`thread/turns/list`): Codex
 * compresses older transcripts, and the server reads them all.
 *
 * Measured with codex-cli 0.180.0. Design: docs/codex-sessions-design.md.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';

import type { CodexRpc } from './codex-rpc';
import { CodexServerDeps, connectDaemon, realServerDeps, withCodexServer } from './codex-server';
import { patience } from './patience';
import type { CodexHome, CodexThread } from './session-send';
import { cdAndResume, isFullSessionId, shellQuote } from './session-identity';

/**
 * What kind of thread it is. Only `interactive` ones are shown unless asked:
 * they belong to a Codex window or app. `exec` is one run of `codex exec` (a script, a
 * review by a plugin) or of the Codex plugin for Claude Code, `subagent` a
 * thread another thread started.
 */
export type CodexKind = 'interactive' | 'exec' | 'subagent';

/** Where the title comes from: the thread's own name, or its first prompt. */
export type CodexTitleKind = 'name' | 'prompt' | 'none';

export interface CodexSession {
  home: CodexHome;
  /** The thread id; named as in the Claude lists so that both sort and match alike. */
  sessionId: string;
  title: string;
  titleKind: CodexTitleKind;
  kind: CodexKind;
  project: string;
  /** The client that started it: codex-tui, codex_exec, a desktop app…; null when not recorded. */
  originator: string | null;
  firstPrompt: string;
  createdMs: number;
  lastActivityMs: number;
  archived: boolean;
  branch: string | null;
  model: string | null;
  /** The transcript, compressed or not; null when it is not on disk. */
  rolloutPath: string | null;
}

/**
 * How the Codex plugin for Claude Code names itself to Codex's app server. Its
 * threads are recorded with the source of an app, but they are runs of a tool.
 */
const PLUGIN_ORIGINATOR = 'Claude Code';

const TITLE_MAX = 80;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The first line that says something, cut to a row's length. Pure. */
export const promptTitle = (prompt: string): string => {
  const line = prompt.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const chars = [...line];
  return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join('')}…` : line;
};

/**
 * `source` is a word (`cli`, `vscode`, `exec`) or an object (JSON text in
 * the table): `{"subagent":…}` for a thread another one started
 * (`subAgent` in the protocol). Pure.
 */
export const kindOf = (source: unknown, threadSource: unknown, originator?: unknown): CodexKind => {
  let o: unknown = source;
  if (str(source).startsWith('{')) {
    try {
      o = JSON.parse(str(source));
    } catch {
      // Not JSON after all: a word like any other.
    }
  }
  // Another object is a client of its own (`{"custom":"chatgpt"}`).
  if (o && typeof o === 'object' && ('subagent' in o || 'subAgent' in o)) return 'subagent';
  if (threadSource === 'subagent' || threadSource === 'guardian_review') return 'subagent';
  return source === 'exec' || originator === PLUGIN_ORIGINATOR ? 'exec' : 'interactive';
};

/** One row of the `threads` table; null without a usable id. Pure apart from the look at its rollout. */
export const sessionFromRow = (
  row: Record<string, unknown>,
  home: CodexHome,
  onDisk: (p: string) => string | null = rolloutOnDisk,
): CodexSession | null => {
  const sessionId = str(row.id);
  if (!isFullSessionId(sessionId)) return null;
  const name = str(row.name).trim();
  const firstPrompt = str(row.first_user_message) || str(row.preview);
  // `title` repeats the first prompt until the thread has a name.
  const title = name || promptTitle(firstPrompt || str(row.title));
  return {
    home,
    sessionId,
    title,
    titleKind: name ? 'name' : title ? 'prompt' : 'none',
    kind: kindOf(row.source, row.thread_source, row.originator),
    project: str(row.cwd),
    originator: str(row.originator) || null,
    firstPrompt,
    createdMs: num(row.created_at_ms) || num(row.created_at) * 1000,
    lastActivityMs: num(row.updated_at_ms) || num(row.updated_at) * 1000,
    archived: num(row.archived) !== 0,
    branch: str(row.git_branch) || null,
    model: str(row.model) || null,
    rolloutPath: row.rollout_path ? onDisk(str(row.rollout_path)) : null,
  };
};

/** The file as recorded, or the compressed one Codex replaced it with. */
const rolloutOnDisk = (p: string): string | null =>
  [p, `${p}.zst`].find((f) => fs.existsSync(f)) ?? null;

/** The newest `state_<n>.sqlite` of a home; Codex starts a new number when the table changes. */
export const stateDbOf = (home: string): string | null => {
  let best: { n: number; file: string } | null = null;
  let names: string[] = [];
  try {
    names = fs.readdirSync(home);
  } catch {
    return null;
  }
  for (const file of names) {
    const m = /^state_(\d+)\.sqlite$/.exec(file);
    if (m && (!best || Number(m[1]) > best.n)) best = { n: Number(m[1]), file };
  }
  return best ? path.join(home, best.file) : null;
};

const SQLITE3 = '/usr/bin/sqlite3';

const hasContent = (file: string): boolean => {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
};

/** Run one query on a SQLite file, read-only; resolves with the rows, rejects with sqlite3's error. */
export const queryReadOnly = (db: string, sql: string, bin = SQLITE3): Promise<Record<string, unknown>[]> => {
  const once = (mode: string) =>
    new Promise<Record<string, unknown>[]>((resolve, reject) => {
      execFile(
        bin,
        // Not the user's ~/.sqliterc, which may print more than the rows.
        ['-init', '/dev/null', '-cmd', '.timeout 2000', '-readonly', '-json', `${pathToFileURL(db).href}?${mode}`, sql],
        { encoding: 'utf-8', timeout: patience(10_000), maxBuffer: 64 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) return reject(new Error((stderr || error.message).trim().split('\n')[0]));
          try {
            // No row at all prints nothing.
            resolve(stdout.trim() ? JSON.parse(stdout) : []);
          } catch (e) {
            reject(e as Error);
          }
        },
      );
    });
  // With a write-ahead log beside it, the newest rows are in that log, and
  // SQLite reads both. Without one the file is complete by itself, but a
  // plain read-only open fails (it would have to create the log's index):
  // `immutable`. Never that with a log there: it would leave out what is in it.
  const hasLog = () => hasContent(`${db}-wal`);
  if (hasLog()) return once('mode=ro');
  const rows = once('mode=ro&immutable=1');
  // Codex may have started to write meanwhile: then the newest rows are in the log.
  return rows.then((r) => (hasLog() ? once('mode=ro') : r));
};

/** One thread of a `thread/list` answer. Pure apart from the look at its transcript. */
export const sessionFromThread = (t: any, home: CodexHome, archived: boolean): CodexSession | null =>
  sessionFromRow(
    {
      id: t?.id,
      name: t?.name,
      preview: t?.preview,
      source: t?.source,
      thread_source: t?.threadSource,
      originator: t?.originator,
      cwd: t?.cwd,
      created_at: t?.createdAt,
      updated_at: t?.updatedAt,
      archived: archived ? 1 : 0,
      git_branch: t?.gitInfo?.branch,
      model: t?.model,
      rollout_path: t?.path,
    },
    home,
  );

const PAGE = 100;
/** A home with more threads than this lists its newest ones. */
const MAX_PAGES = 100;
/** Every kind `thread/list` knows; without this it answers with the interactive ones. */
const ALL_KINDS = [
  'cli', 'vscode', 'exec', 'appServer', 'subAgent', 'subAgentReview', 'subAgentCompact',
  'subAgentThreadSpawn', 'subAgentOther', 'unknown',
];

const listByRpc = async (rpc: CodexRpc, home: CodexHome, everyKind: boolean): Promise<CodexSession[]> => {
  const out: CodexSession[] = [];
  for (const archived of everyKind ? [false, true] : [false]) {
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = (await rpc.request('thread/list', {
        limit: PAGE,
        sortKey: 'updated_at',
        // Codex's index alone; without it every transcript is looked at.
        useStateDbOnly: true,
        archived,
        // Of every provider; left out, only the one in the config.
        modelProviders: [],
        ...(everyKind ? { sourceKinds: ALL_KINDS } : {}),
        ...(cursor ? { cursor } : {}),
      })) as { data?: unknown; nextCursor?: unknown };
      if (!Array.isArray(r?.data)) throw new Error('thread/list gave no list');
      out.push(...r.data.flatMap((t) => sessionFromThread(t, home, archived) ?? []));
      cursor = str(r.nextCursor) || null;
      if (!cursor) break;
    }
  }
  return out;
};

export interface CodexListing {
  sessions: CodexSession[];
  /** What could not be read, one sentence each. */
  warnings: string[];
}

export interface CodexReadDeps extends CodexServerDeps {
  query: typeof queryReadOnly;
}
export const realReadDeps: CodexReadDeps = { ...realServerDeps, query: queryReadOnly };

/** What the rows of the table must have to be trusted; a renamed column must not read as "no title, no folder". */
const NEEDED = ['id', 'source', 'cwd', 'updated_at', 'archived'];

const listByTable = async (db: string, home: CodexHome, query: CodexReadDeps['query']): Promise<CodexSession[]> => {
  const rows = await query(db, 'select * from threads');
  const missing = rows.length ? NEEDED.filter((c) => !(c in rows[0])) : [];
  if (missing.length) throw new Error(`no column ${missing.join(', ')}`);
  return rows.flatMap((r) => sessionFromRow(r, home) ?? []);
};

/** The threads of one home: the interactive ones, or with `everyKind` all. Never rejects. */
export const readHomeSessions = async (
  home: CodexHome,
  opts: { everyKind?: boolean } = {},
  deps: CodexReadDeps = realReadDeps,
): Promise<CodexListing> => {
  const everyKind = !!opts.everyKind;
  const wanted = (l: CodexSession[]) => (everyKind ? l : l.filter((s) => s.kind === 'interactive' && !s.archived));
  const why: string[] = [];
  const attempt = async (what: string, f: () => Promise<CodexSession[]>): Promise<CodexListing | null> => {
    try {
      return { sessions: wanted(await f()), warnings: [] };
    } catch (e) {
      why.push(`${what}: ${(e as Error).message}`);
      return null;
    }
  };
  const db = stateDbOf(home.home);
  let daemon: CodexRpc | null = null;
  /** There is one, whether or not it answers: then none is started beside it. */
  let hasDaemon = true;
  try {
    daemon = await connectDaemon(home.home, deps);
    hasDaemon = daemon !== null;
  } catch (e) {
    why.push(`its daemon: ${(e as Error).message}`);
  }
  // Codex never ran here: nothing to list, and no reason to start it.
  if (!hasDaemon && !db) return { sessions: [], warnings: [] };
  let listed: CodexListing | null = null;
  if (daemon) {
    const rpc = daemon;
    listed = await attempt('its daemon', () => listByRpc(rpc, home, everyKind));
    rpc.close();
  }
  return (
    listed ??
    (db ? await attempt('its thread table', () => listByTable(db, home, deps.query)) : null) ??
    (hasDaemon
      ? null
      : await attempt('a Codex server', () => withCodexServer(home.home, (rpc) => listByRpc(rpc, home, everyKind), deps))) ?? {
      sessions: [],
      warnings: [`Codex account "${home.label}" could not be read (${why.join('; ')})`],
    }
  );
};

/** The threads of every home, newest first. */
export const readCodexSessions = async (
  homes: CodexHome[],
  opts: { everyKind?: boolean } = {},
  deps?: CodexReadDeps,
): Promise<CodexListing> => {
  const all = await Promise.all(homes.map((h) => readHomeSessions(h, opts, deps)));
  return {
    sessions: all.flatMap((l) => l.sessions).sort((a, b) => b.lastActivityMs - a.lastActivityMs),
    warnings: all.flatMap((l) => l.warnings),
  };
};

// ---------------------------------------------------------------------------
// What was said
// ---------------------------------------------------------------------------

export interface CodexMessage {
  role: 'user' | 'assistant';
  text: string;
  timestamp: string | null;
}

/**
 * The messages of one turn: what the person wrote and Codex's answer. Codex
 * leaves the steps in between out of a turn's summary. Pure.
 */
export const messagesOfTurn = (turn: any): CodexMessage[] =>
  (Array.isArray(turn?.items) ? turn.items : []).flatMap((it: any): CodexMessage[] => {
    const user = it?.type === 'userMessage';
    if (!user && it?.type !== 'agentMessage') return [];
    const text = user
      ? (Array.isArray(it.content) ? it.content : []).map((c: any) => str(c?.text)).filter(Boolean).join('\n')
      : str(it.text);
    const at = num(user ? turn.startedAt : turn.completedAt);
    return text ? [{ role: user ? 'user' : 'assistant', text, timestamp: at ? new Date(at * 1000).toISOString() : null }] : [];
  });

/** The last `count` messages of a thread, oldest first. It is read, not opened: no writer lock, no turn. */
export const readCodexMessages = (
  s: Pick<CodexSession, 'home' | 'sessionId'>,
  count: number,
  deps: CodexServerDeps = realServerDeps,
): Promise<CodexMessage[]> =>
  withCodexServer(
    s.home.home,
    async (rpc) => {
      let found: CodexMessage[] = [];
      let cursor: string | null = null;
      do {
        const r = (await rpc.request('thread/turns/list', {
          threadId: s.sessionId,
          limit: Math.min(PAGE, count),
          sortDirection: 'desc',
          ...(cursor ? { cursor } : {}),
        })) as { data?: unknown; nextCursor?: unknown };
        if (!Array.isArray(r?.data)) throw new Error('thread/turns/list gave no list');
        found = [...[...r.data].reverse().flatMap(messagesOfTurn), ...found];
        cursor = str(r.nextCursor) || null;
      } while (cursor && found.length < count);
      return found.slice(-count);
    },
    deps,
  );

// ---------------------------------------------------------------------------
// Running, resuming
// ---------------------------------------------------------------------------

/**
 * Which threads run now, of one home (codex-running.ts). `asked` is false
 * when nothing could tell, so that "in no list" is not read as "not running".
 */
export interface RunningThreads {
  asked: boolean;
  /** Loaded in the home's daemon. */
  threads: CodexThread[];
  /** Open in some process: these may be the daemon's, or an app's own. */
  held: string[];
  /** Loaded in the daemon, which did not say more about them. */
  unread: string[];
}

export type CodexRunning =
  /** `reachable`: the daemon has it, so `codev session send` gets there. */
  | { state: 'running'; status: string; activeFlags: string[]; reachable: boolean }
  | { state: 'stopped' }
  | { state: 'unknown' };

export const runningStateOf = (
  s: Pick<CodexSession, 'home' | 'sessionId'>,
  running: ReadonlyMap<string, RunningThreads>,
): CodexRunning => {
  const r = running.get(s.home.home);
  if (!r) return { state: 'unknown' };
  const t = r.threads.find((x) => x.id === s.sessionId);
  if (t && t.status !== 'notLoaded') {
    return { state: 'running', status: t.status, activeFlags: t.activeFlags, reachable: true };
  }
  if (r.held.includes(s.sessionId) || r.unread.includes(s.sessionId)) return { state: 'running', status: 'unknown', activeFlags: [], reachable: false };
  return { state: r.asked ? 'stopped' : 'unknown' };
};

/**
 * The line that continues a thread in a terminal, under its own account:
 * `cd <folder> && CODEX_HOME='<home>' command codex resume <id>`. The home is
 * always named: a shell started inside another account's session has that
 * account's. `command` skips CodeV's `codex` function, which would choose an
 * account again.
 */
export const codexResumeCommand = (s: Pick<CodexSession, 'home' | 'sessionId' | 'project'>): string | null =>
  isFullSessionId(s.sessionId)
    ? cdAndResume(s.project, `CODEX_HOME=${shellQuote(s.home.home)} command codex resume ${s.sessionId}`)
    : null;
