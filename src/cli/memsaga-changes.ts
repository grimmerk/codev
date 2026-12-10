/**
 * memsaga (a separate tool, https://github.com/grimmerk/memsaga) mirrors
 * Claude Code's memory files, CLAUDE.md and skills into a git "data
 * repository" on every turn. Each commit carries the session that made it as
 * a `Session: <id>` line in its message, so "what did this session change in
 * my memory?" is one `git log --grep`. This module answers it, read-only:
 *
 * - `findDataRepo` finds the data repository the way memsaga itself does
 *   (MEMSAGA_REPO, else `repo` in its config file, else a `memories` data
 *   repository in ~/git, ~/code, …), without running memsaga: an app opened
 *   from Finder has no ~/.cargo/bin on its PATH, and a config read is a few
 *   stats. Null when there is none, and then every caller hides the feature.
 * - `listSessionChanges` / `readSessionCommitDiff` (the app) and
 *   `countSessionChangesSync` (`codev session show`) each run ONE git command,
 *   with no shell, a timeout and an output cap.
 *
 * Privacy: these are the user's private memory files. Nothing here logs the
 * output, a path from it, or git's stderr — callers get a generic error.
 */
import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** A Claude Code session id. Validated before it goes near a git argument. */
export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A commit id, SHA-1 or SHA-256. */
export const COMMIT_ID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The folders memsaga looks in for `memories`, in its order (memsaga-core config.rs). */
export const CODE_FOLDERS = ['git', 'code', 'src', 'Projects', 'dev'];
/** The `.gitattributes` line memsaga's `init` writes into every data repository. */
const GITATTRIBUTES_LINE = '**/MEMORY.md merge=union';

/** Most commits one session's list shows; more are reported as `truncated`. */
export const MAX_COMMITS = 300;
/** Most files listed under one commit. */
export const MAX_FILES_PER_COMMIT = 200;
/** A commit's diff is cut here. */
export const MAX_DIFF_BYTES = 256 * 1024;
const LIST_MAX_BYTES = 4 * 1024 * 1024;
const LIST_TIMEOUT_MS = 5000;
const DIFF_TIMEOUT_MS = 5000;
export const COUNT_TIMEOUT_MS = 3000;

export interface MemoryChangeFile {
  /** A (added), M (modified), D (deleted); anything else git prints, as is. */
  status: string;
  /** Path inside the data repository, e.g. `claude/memory/<project>/notes.md`. */
  path: string;
}

export interface MemoryChange {
  sha: string;
  /** Commit time, ISO 8601. */
  at: string;
  subject: string;
  /** memsaga's `Event:` line (Stop, SessionEnd, …); '' when absent. */
  event: string;
  files: MemoryChangeFile[];
  /** Files beyond MAX_FILES_PER_COMMIT that are not listed. */
  moreFiles: number;
}

export interface MemoryChangesResult {
  /** The data repository, for "from <repo>" in the view. */
  repo: string;
  /** Newest first. */
  changes: MemoryChange[];
  /** More than MAX_COMMITS matched; the oldest are not listed. */
  truncated: boolean;
  /** Set when git failed or timed out; `changes` is then empty. Never git's own text. */
  error?: string;
}

export interface CommitDiff {
  text: string;
  /** Cut at MAX_DIFF_BYTES. */
  truncated: boolean;
}

// ── Finding the data repository ───────────────────────────────────────────

const expandTilde = (p: string, home: string): string =>
  p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p;

/**
 * The top-level `repo = "…"` of memsaga's config.toml, or null. Only the keys
 * before the first `[table]` header are top-level. Basic ("…", with \" and \\)
 * and literal ('…') strings; a trailing `# comment` is allowed.
 */
export const parseConfigRepo = (text: string): string | null => {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) return null; // the first table: no more top-level keys
    const m = /^repo\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/.exec(line);
    if (!m) continue;
    const value =
      m[1] !== undefined ? m[1].replace(/\\(["\\])/g, '$1') : (m[2] as string);
    return value.trim() ? value : null;
  }
  return null;
};

const isDir = (p: string): boolean => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * memsaga's own test (`is_data_repo`): a git repository with memsaga's state
 * directory, or a fresh clone carrying `paths.json` and the `.gitattributes`
 * line `init` writes. A project that merely happens to be called `memories`
 * is neither.
 */
export const isDataRepo = (p: string): boolean => {
  if (isDir(path.join(p, '.git', 'memsaga'))) return true;
  try {
    return (
      fs.existsSync(path.join(p, '.git')) &&
      fs.statSync(path.join(p, 'paths.json')).isFile() &&
      fs
        .readFileSync(path.join(p, '.gitattributes'), 'utf-8')
        .split(/\r?\n/)
        .some((l) => l.trim() === GITATTRIBUTES_LINE)
    );
  } catch {
    return false;
  }
};

/**
 * The data repository, resolved in memsaga's order: `MEMSAGA_REPO`; else
 * `repo` in the config file (`MEMSAGA_CONFIG`, else
 * ~/.config/memsaga/config.toml); else an existing `memories` data repository
 * in one of CODE_FOLDERS or the home directory. Null unless the result is a
 * data repository — memsaga refuses to run anywhere else, so neither do we.
 */
export const findDataRepo = (
  opts: { home?: string; env?: NodeJS.ProcessEnv } = {},
): string | null => {
  const home = opts.home ?? os.homedir();
  const env = opts.env ?? process.env;
  let named: string | null = null;
  if (env.MEMSAGA_REPO) {
    named = env.MEMSAGA_REPO;
  } else {
    const configFile = env.MEMSAGA_CONFIG || path.join(home, '.config', 'memsaga', 'config.toml');
    try {
      named = parseConfigRepo(fs.readFileSync(configFile, 'utf-8'));
    } catch {
      named = null; // no config file: memsaga falls back to detection too
    }
  }
  if (named) {
    const p = path.resolve(expandTilde(named, home));
    return isDataRepo(p) ? p : null;
  }
  const candidates = [...CODE_FOLDERS.map((f) => path.join(home, f, 'memories')), path.join(home, 'memories')];
  return candidates.find(isDataRepo) ?? null;
};

// ── Running git ───────────────────────────────────────────────────────────

/**
 * The environment for git: every GIT_* variable removed (a GIT_DIR exported
 * by a launching shell would point `-C <repo>` at another repository), and
 * optional locks off — these calls only read.
 */
const gitEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_')) env[k] = v;
  }
  env.GIT_OPTIONAL_LOCKS = '0';
  return env;
};

/** Options every call passes before its subcommand: plain, predictable output. */
const gitBase = (repo: string): string[] => [
  '-C',
  repo,
  '-c',
  'core.quotePath=false',
  '-c',
  'log.showSignature=false',
  '-c',
  'color.ui=false',
];

/**
 * The grep that selects one session's commits. `id` must already match
 * SESSION_ID_RE. Basic regex named explicitly: a `grep.patternType=fixed`
 * in the user's git config would otherwise make `^` and `$` literal.
 */
const sessionGrep = (id: string): string[] => ['--basic-regexp', `--grep=^Session: ${id}$`];

export interface GitRun {
  ok: boolean;
  stdout: string;
  /** Output reached `maxBytes`; git was stopped there. */
  capped: boolean;
  timedOut: boolean;
}

/**
 * Run git with no shell, stopping it at `maxBytes` of output or `timeoutMs`.
 * Never rejects. Exported for tests.
 */
export const runGitCapped = (
  args: string[],
  { timeoutMs, maxBytes }: { timeoutMs: number; maxBytes: number },
): Promise<GitRun> =>
  new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('git', args, { env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve({ ok: false, stdout: '', capped: false, timedOut: false });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let capped = false;
    let timedOut = false;
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok, stdout: Buffer.concat(chunks as unknown as Uint8Array[]).toString('utf-8'), capped, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      finish(false);
    }, timeoutMs);
    child.stdout?.on('data', (b: Buffer) => {
      if (capped) return;
      const room = maxBytes - size;
      if (b.length >= room) {
        chunks.push(b.subarray(0, room));
        size = maxBytes;
        capped = true;
        child.kill('SIGKILL');
        finish(true);
        return;
      }
      chunks.push(b);
      size += b.length;
    });
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });

// ── One session's commits ─────────────────────────────────────────────────

const RS = '\x1e';
const US = '\x1f';
/** Record separator, then sha, commit time, subject, and the message body. */
const LIST_FORMAT = `--format=${'%x1e'}%H${'%x1f'}%cI${'%x1f'}%s${'%x1f'}%b${'%x1f'}`;

/**
 * `git log --name-status` output in LIST_FORMAT → changes. Each record is
 * `<RS>sha<US>time<US>subject<US>body<US>` followed by `X\tpath` lines.
 * Exported for tests.
 */
export const parseChangeLog = (out: string): MemoryChange[] => {
  const changes: MemoryChange[] = [];
  for (const rec of out.split(RS)) {
    if (!rec.trim()) continue;
    const parts = rec.split(US);
    if (parts.length < 5) continue;
    const [sha, at, subject, body] = parts;
    if (!COMMIT_ID_RE.test(sha)) continue;
    const event = /^Event: (.*)$/m.exec(body)?.[1]?.trim() ?? '';
    const files: MemoryChangeFile[] = [];
    let moreFiles = 0;
    for (const line of parts.slice(4).join(US).split('\n')) {
      const m = /^([A-Z][0-9]*)\t(.+)$/.exec(line);
      if (!m) continue;
      if (files.length >= MAX_FILES_PER_COMMIT) moreFiles++;
      else files.push({ status: m[1], path: m[2] });
    }
    changes.push({ sha, at, subject, event, files, moreFiles });
  }
  return changes;
};

/**
 * The commits memsaga made for `sessionId`, newest first: one `git log` call.
 * Null when the id is not a session id or there is no data repository — the
 * caller hides the feature. `repo` is for tests; the app passes nothing.
 */
export const listSessionChanges = async (
  sessionId: string,
  repo: string | null = findDataRepo(),
): Promise<MemoryChangesResult | null> => {
  if (!SESSION_ID_RE.test(sessionId) || !repo) return null;
  const run = await runGitCapped(
    [
      ...gitBase(repo),
      'log',
      ...sessionGrep(sessionId),
      `--max-count=${MAX_COMMITS + 1}`,
      '--name-status',
      '--no-renames',
      LIST_FORMAT,
      '--',
    ],
    { timeoutMs: LIST_TIMEOUT_MS, maxBytes: LIST_MAX_BYTES },
  );
  if (!run.ok) {
    return {
      repo,
      changes: [],
      truncated: false,
      error: run.timedOut ? 'git log timed out' : 'git log failed',
    };
  }
  let changes = parseChangeLog(run.stdout);
  // A capped read may end inside a record: its file list is incomplete.
  if (run.capped && changes.length) changes = changes.slice(0, -1);
  const truncated = run.capped || changes.length > MAX_COMMITS;
  return { repo, changes: changes.slice(0, MAX_COMMITS), truncated };
};

/**
 * One commit's diff, as text, cut at MAX_DIFF_BYTES. Only a commit OF THIS
 * SESSION: the same grep as the list, applied to that one commit
 * (`--no-walk`), so a commit id of another session yields nothing and this is
 * not a "show any commit" call. Null when refused, unavailable or failed.
 */
export const readSessionCommitDiff = async (
  sessionId: string,
  sha: string,
  repo: string | null = findDataRepo(),
): Promise<CommitDiff | null> => {
  if (!SESSION_ID_RE.test(sessionId) || !COMMIT_ID_RE.test(sha) || !repo) return null;
  const run = await runGitCapped(
    [
      ...gitBase(repo),
      'log',
      '--no-walk',
      ...sessionGrep(sessionId),
      '--patch',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--format=%H',
      sha,
      '--',
    ],
    { timeoutMs: DIFF_TIMEOUT_MS, maxBytes: MAX_DIFF_BYTES + 128 },
  );
  if (!run.ok) return null;
  const nl = run.stdout.indexOf('\n');
  const first = nl === -1 ? run.stdout : run.stdout.slice(0, nl);
  if (first.trim() !== sha) return null; // not this session's commit
  const text = nl === -1 ? '' : run.stdout.slice(nl + 1).replace(/^\n+/, '');
  return { text, truncated: run.capped };
};

/**
 * How many memsaga commits each of `sessionIds` has: ONE `git log` for all of
 * them (an alternation grep), bounded by COUNT_TIMEOUT_MS. For
 * `codev session show`. Undefined when there is no data repository (the
 * field is left out); null when git failed or timed out. Ids that are not
 * session ids count 0 and are never put in the pattern.
 */
export const countSessionChangesSync = (
  sessionIds: string[],
  repo: string | null = findDataRepo(),
  timeoutMs = COUNT_TIMEOUT_MS,
): Record<string, number> | null | undefined => {
  if (!repo) return undefined;
  const counts: Record<string, number> = {};
  for (const id of sessionIds) counts[id] = 0;
  const valid = [...new Set(sessionIds.filter((id) => SESSION_ID_RE.test(id)))];
  if (!valid.length) return counts;
  let out: string;
  try {
    out = execFileSync(
      'git',
      [
        ...gitBase(repo),
        'log',
        '-E',
        `--grep=^Session: (${valid.join('|')})$`,
        '--format=%b',
        '--',
      ],
      {
        encoding: 'utf-8',
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: gitEnv(),
      },
    );
  } catch {
    return null;
  }
  for (const m of out.matchAll(/^Session: ([0-9a-f-]{36})$/gm)) {
    if (m[1] in counts) counts[m[1]]++;
  }
  return counts;
};
