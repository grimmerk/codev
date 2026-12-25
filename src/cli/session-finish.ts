/**
 * `codev session finish`: what is left of a session's work, and its worktree
 * taken away when nothing would be lost.
 *
 * A worktree nobody removes costs disk space and hides what is unfinished; one
 * removed too early costs work. So this first says what is left. With nothing
 * left it stops the (idle, background) session and removes the worktree;
 * otherwise it refuses, and gives a token that stands for exactly the state it
 * described: the same call with `--yes <token>` goes on, and does not when
 * anything has changed since.
 *
 * Branches are never deleted: a commit on a branch is not lost with the
 * worktree. Design: docs/session-start-design.md § 6.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { Git, gitWith, Left, leftIn, removeWorktree, Repo, repoOf, Worktree } from './git-worktree';
import { Run } from './run-command';
import { IdentityAccount, shellQuote } from './session-identity';
import { Registration } from './session-self';
import { claudeEnv } from './session-start';
import { dropStart, listStarts, readStart, sameName, StartRecord } from './session-starts';

export const FINISH_USAGE = `codev session finish <name | id | worktree folder> [--yes <token>] [--dry-run] [--pretty]
codev session finish --list [--repo <dir>] [--pretty]

Say what is left of a session's work: files not committed, commits no remote
has, files git ignores and no tool makes again, an open pull request, a session
that still works or waits for you. With nothing left, stop the background
session and remove its worktree. Otherwise nothing is touched, and the answer
has a token: --yes <token> removes the worktree although these things are left,
as long as nothing has changed since.

  --list      every worktree of the repository with what is left in it; nothing
              is touched.
  --dry-run   say what would be done; touch nothing.

An ignored folder that a build makes again is asked about until you say so,
once per repository: git config --add codev.madeagain <folder>/

Never: the main checkout, a branch (its commits stay), a session that is working
or one that runs in a terminal (close it there first). The conversation is kept,
and the answer has the command that opens it again.

Exit status: 0 done, or nothing left · 1 something is left, or it failed ·
2 bad usage, or the name fits several sessions`;

export interface PullRequest {
  number: number;
  url: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  draft: boolean;
  /** The commit GitHub has as its newest. */
  head: string;
  branch: string;
}

export interface FinishDeps {
  run: Run;
  accounts: IdentityAccount[];
  running: () => Registration[];
  /** Sessions a name or id could mean, running or not. */
  /** Does Claude Code report this background session as blocked, its process gone or not? Null: it could not say. */
  blocked: (account: string, jobId: string) => Promise<boolean | null>;
  /** The line that opens a finished conversation again, from `dir`. */
  resumeCommand: (account: string, sessionId: string, dir: string) => string;
  find: (query: string) => { sessionId: string; title: string; account: string; cwd: string }[];
  startsDir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  sleep: (ms: number) => Promise<void>;
  progress: (line: string) => void;
}

/** One thing that is left. More kinds may come. */
export interface Reason {
  kind:
    | 'working'
    | 'in-a-terminal'
    | 'waits-for-you'
    | 'uncommitted'
    | 'ignored-files'
    | 'unpushed'
    | 'open-pull-request'
    | 'locked';
  text: string;
  /** False: `--yes` cannot answer it either. */
  yours: boolean;
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

/** `gh pr list --json …` as pull requests. Throws when it is not that. Pure. */
export const parsePullRequests = (stdout: string): PullRequest[] => {
  const rows = JSON.parse(stdout) as Record<string, unknown>[];
  if (!Array.isArray(rows)) throw new Error('not a list');
  return rows.map((r) => ({
    number: Number(r.number),
    url: String(r.url),
    state: r.state as PullRequest['state'],
    draft: r.isDraft === true,
    head: String(r.headRefOid),
    branch: String(r.headRefName),
  }));
};

const PR_FIELDS = 'number,url,state,isDraft,headRefOid,headRefName';

/**
 * The pull requests of a branch, or of every branch. `known: false` when GitHub
 * could not be asked: that is not "there is none".
 */
const pullRequests = async (
  deps: FinishDeps,
  git: Git,
  dir: string,
  branch?: string,
): Promise<{ known: boolean; list: PullRequest[]; error?: string }> => {
  const remotes = await git(dir, ['remote', '-v']);
  if (!/github/i.test(remotes.stdout)) return { known: true, list: [] };
  const which = branch ? ['--head', branch, '--limit', '20'] : ['--author', '@me', '--limit', '300'];
  const r = await deps.run('gh', ['pr', 'list', ...which, '--state', 'all', '--json', PR_FIELDS], {
    cwd: dir,
    env: { ...claudeEnv(deps.env, { configDirEnv: null }, deps.home), GH_PROMPT_DISABLED: '1' },
    timeoutMs: 20_000,
  });
  try {
    if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || `gh ended with ${r.code}`);
    return { known: true, list: parsePullRequests(r.stdout) };
  } catch (e) {
    return { known: false, list: [], error: (e as Error).message };
  }
};

/** The one that counts for a worktree: an open one, else one merged from exactly this commit. Pure. */
export const pullRequestOf = (
  list: PullRequest[],
  left: Pick<Left, 'branch' | 'head'>,
): PullRequest | null => {
  if (!left.branch) return null;
  const mine = list.filter((p) => p.branch === left.branch);
  return (
    mine.find((p) => p.state === 'OPEN') ??
    mine.find((p) => p.state === 'MERGED' && p.head === left.head) ??
    null
  );
};

// ---------------------------------------------------------------------------
// The verdict
// ---------------------------------------------------------------------------

const some = (list: string[], max = 8): string =>
  list.slice(0, max).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '');

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Everything that speaks against taking the worktree away now; [] when nothing does. Pure. */
export const reasonsAgainst = (
  left: Left | null,
  pr: PullRequest | null,
  sessions: Pick<Registration, 'name' | 'sessionId' | 'status' | 'waitingFor' | 'jobId' | 'pid'>[],
  worktree: Pick<Worktree, 'locked'> | null,
): Reason[] => {
  const out: Reason[] = [];
  for (const s of sessions) {
    const who = s.name ? `"${s.name}"` : s.sessionId.slice(0, 8);
    if (!s.jobId) {
      out.push({ kind: 'in-a-terminal', yours: false, text: `${who} runs in a terminal (process ${s.pid}): close it there first` });
    } else if (s.status === 'waiting') {
      out.push({ kind: 'waits-for-you', yours: true, text: `${who} waits for you${s.waitingFor ? ` (${s.waitingFor})` : ''}` });
    } else if (s.status !== 'idle') {
      // An unknown status counts as work: stopping it could cost a turn.
      out.push({ kind: 'working', yours: false, text: `${who} is still working${s.status ? ` (${s.status})` : ''}` });
    }
  }
  if (!left) return out;
  const open = [...left.changed, ...left.untracked];
  if (open.length) {
    out.push({ kind: 'uncommitted', yours: true, text: `${count(open.length, 'file')} not committed: ${some(open)}` });
  }
  if (left.ignored.length) {
    out.push({
      kind: 'ignored-files',
      yours: true,
      text: `git ignores these, and they are only here: ${some(left.ignored)} (if a build makes one again: git config --add codev.madeagain ${shellQuote(left.ignored[0])})`,
    });
  }
  // Merged from exactly this commit: a squash merge leaves the commits
  // themselves on no remote once the branch is deleted there.
  const merged = pr?.state === 'MERGED' && pr.head === left.head;
  if (left.unpushed && !merged) {
    out.push({
      kind: 'unpushed',
      yours: true,
      text: left.branch
        ? `${count(left.unpushed, 'commit')} on ${left.branch} that no remote has (the branch stays here)`
        : `${count(left.unpushed, 'commit')} on no branch and no remote: they would be lost`,
    });
  }
  if (pr?.state === 'OPEN') {
    out.push({
      kind: 'open-pull-request',
      yours: true,
      text: `pull request #${pr.number} is open${pr.draft ? ' (draft)' : ''}: ${pr.url}`,
    });
  }
  if (worktree?.locked !== undefined) {
    out.push({
      kind: 'locked',
      yours: false,
      text: `the worktree is locked${worktree.locked ? ` (${worktree.locked})` : ''}: git worktree unlock`,
    });
  }
  return out;
};

/** Stands for one state of one worktree: a yes to it is no yes to another. Pure. */
export const tokenFor = (at: string, left: Left | null, reasons: Reason[], fingerprint = ''): string =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify([at, left, reasons.map((r) => [r.kind, r.text]), fingerprint]))
    .digest('hex')
    .slice(0, 12);

/** Size and time of the files that would be lost: a yes does not hold for a file that changed again. */
const fingerprintOf = (dir: string, left: Left): string => {
  const out: string[] = [];
  const look = (f: string): void => {
    if (out.length > 20_000) return;
    try {
      const st = fs.lstatSync(path.join(dir, f));
      out.push(`${f}:${st.size}:${st.mtimeMs}`);
      if (st.isDirectory()) for (const e of fs.readdirSync(path.join(dir, f)).sort()) look(path.join(f, e));
    } catch {
      out.push(`${f}:-`);
    }
  };
  [...left.changed, ...left.untracked, ...left.ignored].forEach(look);
  return out.join('\n');
};

// ---------------------------------------------------------------------------
// Which session, which worktree
// ---------------------------------------------------------------------------

interface Target {
  name: string;
  record: StartRecord | null;
  /** The folder it works in. */
  dir: string;
  account: string;
  /** The background session, when it is known: what `claude stop` and `rm` take. */
  jobId: string;
  sessionId: string;
}

const isInside = (dir: string, root: string): boolean => {
  const rel = path.relative(root, dir);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

const resolveTarget = (query: string, deps: FinishDeps): Target | { code: number; error: string } => {
  const starts = listStarts(deps.startsDir);
  const fromRecord = (r: StartRecord): Target => ({
    name: r.name,
    record: r,
    dir: r.cwd,
    account: r.account,
    jobId: r.id,
    sessionId: r.sessionId,
  });
  const byName = readStart(deps.startsDir, query);
  if (byName) return fromRecord(byName);
  const asPath = real(path.resolve(deps.cwd, query));
  if (/[/\\]|^\.+$/.test(query) && fs.existsSync(asPath)) {
    const r = starts.find((s) => real(s.cwd) === asPath);
    return r ? fromRecord(r) : { name: path.basename(asPath), record: null, dir: asPath, account: '', jobId: '', sessionId: '' };
  }
  const found = deps.find(query);
  if (found.length > 1) {
    return {
      code: 2,
      error: `"${query}" fits ${found.length} sessions, name one by its id: ${found.map((f) => `${f.sessionId} (${f.cwd})`).join(', ')}`,
    };
  }
  if (!found.length) return { code: 1, error: `no session, and no worktree folder, is called "${query}"` };
  const [f] = found;
  const r = starts.find((s) => s.sessionId === f.sessionId);
  if (r) return fromRecord(r);
  // A running one may have moved into a worktree since it began.
  const reg = deps.running().find((x) => x.sessionId === f.sessionId);
  return {
    name: f.title || f.sessionId.slice(0, 8),
    record: null,
    dir: reg?.cwd || f.cwd,
    account: f.account,
    jobId: reg?.jobId ?? '',
    sessionId: f.sessionId,
  };
};

// ---------------------------------------------------------------------------
// Doing it
// ---------------------------------------------------------------------------

export interface FinishOptions {
  query: string;
  yes?: string;
  dryRun: boolean;
}

export interface FinishResult {
  code: number;
  answer?: Record<string, unknown>;
  error?: string;
}

interface Look {
  repo: Repo | null;
  worktree: Worktree | null;
  left: Left | null;
  pr: PullRequest | null;
  prKnown: boolean;
  sessions: Registration[];
  reasons: Reason[];
  token: string;
  warnings: string[];
}

/** The worktree of `dir`, never the main checkout. */
const worktreeOf = (repo: Repo, dir: string): Worktree | null =>
  repo.worktrees.find((w) => !w.main && !w.bare && real(w.path) === real(repo.top) && isInside(real(dir), real(w.path))) ?? null;

const lookAt = async (git: Git, t: Target, deps: FinishDeps): Promise<Look> => {
  const warnings: string[] = [];
  const repo = fs.existsSync(t.dir) ? await repoOf(git, t.dir) : null;
  const worktree = repo ? worktreeOf(repo, t.dir) : null;
  const place = worktree ? real(worktree.path) : null;
  // Everybody who works in it, not only the session that was named.
  const sessions = deps
    .running()
    .filter((r) => (t.sessionId && r.sessionId === t.sessionId) || (t.jobId && r.jobId === t.jobId) || (place !== null && r.cwd && isInside(real(r.cwd), place)));
  let left: Left | null = null;
  let pr: PullRequest | null = null;
  let prKnown = true;
  if (worktree && repo) {
    left = await leftIn(git, worktree.path, repo.main, t.record?.copied);
    if (left.branch) {
      const asked = await pullRequests(deps, git, worktree.path, left.branch);
      prKnown = asked.known;
      if (!asked.known) warnings.push(`could not ask GitHub for the pull request of ${left.branch}: ${asked.error}`);
      pr = pullRequestOf(asked.list, left);
    }
  }
  const reasons = reasonsAgainst(left, pr, sessions, worktree);
  // Claude Code ends the process of a background session nobody looks at, its question stays.
  if (t.jobId && !sessions.some((s) => s.jobId === t.jobId) && (await deps.blocked(t.account, t.jobId))) {
    reasons.unshift({ kind: 'waits-for-you', yours: true, text: `"${t.name}" waits for you: Claude Code lists it as blocked` });
  }
  const token = tokenFor(place ?? t.dir, left, reasons, left && worktree ? fingerprintOf(worktree.path, left) : '');
  return { repo, worktree, left, pr, prKnown, sessions, reasons, token, warnings };
};

const describe = (t: Target, l: Look): Record<string, unknown> => ({
  name: t.name,
  account: t.account || l.sessions[0]?.accountLabel || null,
  worktree: l.worktree ? { path: l.worktree.path, branch: l.left?.branch || null, head: l.left?.head || null } : null,
  left: l.reasons,
  uncommitted: l.left ? [...l.left.changed, ...l.left.untracked].slice(0, 200) : null,
  ignoredFiles: l.left?.ignored ?? null,
  unpushed: l.left?.unpushed ?? null,
  // null: there is none; "unknown": GitHub could not be asked.
  pullRequest: l.pr
    ? { number: l.pr.number, url: l.pr.url, state: l.pr.state.toLowerCase(), draft: l.pr.draft }
    : l.prKnown
      ? null
      : 'unknown',
});

export const finishSession = async (o: FinishOptions, deps: FinishDeps): Promise<FinishResult> => {
  const git = gitWith(deps.run);
  const target = resolveTarget(o.query, deps);
  if ('code' in target) return target;
  const first = await lookAt(git, target, deps);
  if (!fs.existsSync(target.dir) && target.record) {
    if (!o.dryRun) dropStart(deps.startsDir, target.record.name);
    return { code: 0, answer: { ...describe(target, first), done: true, removed: [], note: `${target.dir} is gone already` } };
  }
  const blocked = first.reasons.filter((r) => !r.yours);
  const agreed = first.reasons.length === 0 || (o.yes === first.token && blocked.length === 0);
  const base = describe(target, first);
  if (!agreed || o.dryRun) {
    const askable = first.reasons.length > 0 && blocked.length === 0;
    return {
      code: agreed ? 0 : 1,
      answer: {
        ...base,
        done: false,
        ...(o.dryRun ? { dryRun: true, wouldRemove: agreed ? (first.worktree?.path ?? null) : null } : {}),
        ...(askable && !agreed
          ? {
              token: first.token,
              next: `codev session finish ${shellQuote(o.query)} --yes ${first.token}`,
              ...(o.yes ? { note: 'that token stands for another state: something has changed since' } : {}),
            }
          : {}),
        warnings: first.warnings,
      },
    };
  }

  const warnings = [...first.warnings];
  const removed: string[] = [];
  const claudeOf = (label: string) => {
    const account = deps.accounts.find((a) => a.label === label);
    return (args: string[]) =>
      deps.run('claude', args, {
        env: claudeEnv(deps.env, account ?? { configDirEnv: null }, deps.home),
        cwd: first.repo?.main ?? deps.home,
        timeoutMs: 60_000,
      });
  };
  const bg = first.sessions.filter((s) => s.jobId);
  for (const s of bg) {
    deps.progress(`stopping ${s.name || s.jobId}`);
    const r = await claudeOf(s.accountLabel)(['stop', s.jobId]);
    if (r.code !== 0) {
      return { code: 1, error: `claude stop ${s.jobId}: ${r.stderr.trim() || r.stdout.trim()}` };
    }
  }
  for (let i = 0; bg.length && i < 40; i++) {
    const still = new Set(deps.running().map((r) => r.pid));
    if (!bg.some((s) => still.has(s.pid))) break;
    await deps.sleep(500);
  }

  if (first.worktree && first.repo) {
    // The session could write until it was stopped: only what was described may go.
    const second = await lookAt(git, target, deps);
    const same = (a: Reason[]) => JSON.stringify(a.filter((r) => r.kind !== 'waits-for-you').map((r) => r.text));
    const print = (l: Look) => (l.left && l.worktree ? fingerprintOf(l.worktree.path, l.left) : '');
    if (same(second.reasons) !== same(first.reasons) || print(second) !== print(first)) {
      return {
        code: 1,
        answer: {
          ...describe(target, second),
          done: false,
          note: 'the session is stopped, but it changed something in the meantime: look again',
          token: second.token,
          warnings,
        },
      };
    }
    deps.progress(`removing ${first.worktree.path}`);
    try {
      for (const l of second.left?.links ?? []) fs.unlinkSync(path.join(first.worktree.path, l));
      await removeWorktree(git, first.repo.main, first.worktree.path, first.reasons.some((r) => r.kind === 'uncommitted'));
    } catch (e) {
      return { code: 1, error: (e as Error).message };
    }
    removed.push(first.worktree.path);
  }
  // Out of `claude agents` too; the conversation stays.
  const jobs = new Map(bg.map((s) => [s.jobId, s.accountLabel]));
  if (target.jobId) jobs.set(target.jobId, target.account);
  for (const [id, label] of jobs) {
    const r = await claudeOf(label)(['rm', id]);
    if (r.code !== 0) warnings.push(`claude rm ${id}: ${(r.stderr.trim() || r.stdout.trim()).split('\n')[0]}`);
  }
  for (const s of listStarts(deps.startsDir)) {
    if (sameName(s.name, target.name) || (removed[0] && s.worktree?.path === removed[0])) {
      dropStart(deps.startsDir, s.name);
    }
  }
  const branch = first.left?.branch;
  const sessionId = target.sessionId || bg[0]?.sessionId || '';
  return {
    code: 0,
    answer: {
      ...base,
      done: true,
      removed,
      stopped: bg.map((s) => s.name || s.jobId),
      ...(removed.length ? {} : { note: `no worktree of its own: ${target.dir} stays` }),
      ...(removed.length && branch ? { branchKept: branch } : {}),
      // Its folder is gone, and a session that only ever got its first prompt is
      // in no history: this line is how to get back to it.
      ...(sessionId
        ? {
            sessionId,
            resume: deps.resumeCommand(
              target.account || bg[0]?.accountLabel || '',
              sessionId,
              removed.length && first.repo ? first.repo.main : target.dir,
            ),
          }
        : {}),
      warnings,
    },
  };
};

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/** Every linked worktree of a repository, with what is left in it. Touches nothing. */
export const listLeft = async (dir: string, deps: FinishDeps): Promise<FinishResult> => {
  const git = gitWith(deps.run);
  const repo = await repoOf(git, dir);
  if (!repo) return { code: 1, error: `${dir} is not in a git repository` };
  const trees = repo.worktrees
    .filter((w) => !w.main && !w.bare)
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const running = deps.running();
  const starts = listStarts(deps.startsDir);
  // One question for all of them, not one per branch.
  const asked = trees.length ? await pullRequests(deps, git, repo.top) : { known: true, list: [] };
  const warnings = asked.known ? [] : [`could not ask GitHub for pull requests: ${asked.error}`];
  const rows: Record<string, unknown>[] = [];
  const queue = [...trees.entries()];
  const work = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [i, w] = next;
      if (w.prunable || !fs.existsSync(w.path)) {
        rows[i] = { path: w.path, branch: w.branch || null, left: [], free: false, note: 'its folder is gone: git worktree prune' };
        continue;
      }
      const here = running.filter((r) => r.cwd && isInside(real(r.cwd), real(w.path)));
      const made = starts.find((s) => s.worktree?.path === w.path);
      try {
        const left = await leftIn(git, w.path, repo.main, made?.copied);
        const reasons = reasonsAgainst(left, pullRequestOf(asked.list, left), here, w);
        rows[i] = {
          path: w.path,
          branch: w.branch || null,
          session: made?.name ?? here[0]?.name ?? null,
          left: reasons,
          // An idle session in it is no loss, but somebody may come back to it.
          idleSession: here.length > 0,
          free: reasons.length === 0,
        };
      } catch (e) {
        rows[i] = { path: w.path, branch: w.branch || null, left: null, free: false, note: (e as Error).message };
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
  return { code: 0, answer: { repo: repo.main, worktrees: rows, warnings } };
};
