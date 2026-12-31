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

import { Git, gitWith, Left, leftIn, madeAgainIn, removeWorktree, Repo, repoOf, Worktree } from './git-worktree';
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

export interface Agent {
  name: string;
  id: string;
  sessionId: string;
  accountLabel: string;
  cwd: string;
  state: string;
}

export interface FinishDeps {
  run: Run;
  accounts: IdentityAccount[];
  /** Throws when the processes could not be listed: "none runs" must not be a guess. */
  running: () => Registration[];
  /** Sessions a name or id could mean, running or not. */
  /** The background sessions Claude Code lists, also those whose process is gone; `failed`: accounts that gave no answer. */
  agents: () => Promise<{ agents: Agent[]; failed: { account: string; error: string }[] }>;
  /** The line that opens a finished conversation again, from `dir`. */
  resumeCommand: (account: string, sessionId: string, dir: string) => string;
  find: (query: string) => { sessionId: string; title: string; account: string; cwd: string }[];
  startsDir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  /** This process. */
  pid: number;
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
    | 'other-session'
    | 'not-known'
    | 'in-progress'
    | 'only-in-log'
    | 'repository-inside'
    | 'is-elsewhere'
    | 'worktree-inside'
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
  const remotes = await git(dir, ['remote']);
  // Only without any remote is it certain. For another host gh says so itself.
  if (remotes.code === 0 && !remotes.stdout.trim()) return { known: true, list: [] };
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

/** The linked worktree this folder is in, or null. By its `.git` alone, which is a file there. */
const linkedTop = (dir: string): string | null => {
  for (let d = real(dir); ; d = path.dirname(d)) {
    try {
      const st = fs.statSync(path.join(d, '.git'));
      return st.isFile() && /\/worktrees\//.test(fs.readFileSync(path.join(d, '.git'), 'utf-8')) ? d : null;
    } catch {
      if (d === path.dirname(d)) return null;
    }
  }
};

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

const some = (list: string[], max = 8): string =>
  list.slice(0, max).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '');

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

type SessionLike = Pick<Registration, 'name' | 'sessionId' | 'status' | 'waitingFor' | 'jobId' | 'pid'>;

/** What the sessions that run in the worktree have to say about it. Pure. */
export const sessionReasons = (
  sessions: SessionLike[],
  /** Is it the one that is to be finished? */
  isIt: (s: SessionLike) => boolean,
): Reason[] =>
  sessions.flatMap((s): Reason[] => {
    const who = s.name ? `"${s.name}"` : s.sessionId.slice(0, 8);
    if (!s.jobId) {
      return [{ kind: 'in-a-terminal', yours: false, text: `${who} runs in a terminal (process ${s.pid}): close it there first` }];
    }
    if (s.status === 'waiting') {
      return [{ kind: 'waits-for-you', yours: true, text: `${who} waits for you${s.waitingFor ? ` (${s.waitingFor})` : ''}` }];
    }
    // An unknown status counts as work: stopping it could cost a turn.
    if (s.status !== 'idle') {
      return [{ kind: 'working', yours: false, text: `${who} is still working${s.status ? ` (${s.status})` : ''}` }];
    }
    return isIt(s) ? [] : [{ kind: 'other-session', yours: true, text: `${who} is in this worktree too, idle: it would be stopped` }];
  });

/**
 * What Claude Code itself lists. It ends the process of a background session
 * nobody looks at, and what that one asked is still open then. And a session
 * that is idle by its registration can be in a loop, or wait for a command it
 * began. `idle`: the ones with a process that is idle. Pure.
 */
const agentReasons = (
  listed: Agent[],
  idle: { sessionId: string }[],
  failed: { account: string; error: string }[],
): Reason[] => [
  ...listed.flatMap((a): Reason[] => {
    const who = `"${a.name || a.id}"`;
    if (a.state === 'blocked') {
      return [{ kind: 'waits-for-you', yours: true, text: `${who} waits for you: Claude Code lists it as blocked` }];
    }
    if (a.state !== 'working') return [];
    return [{
      kind: 'working',
      yours: true,
      text: idle.some((s) => s.sessionId === a.sessionId)
        ? `${who} is between two turns, and Claude Code lists it as working: a loop, or a command it waits for`
        : `${who} has no process, and Claude Code lists it as working: it is still coming up, or never did`,
    }];
  }),
  ...failed.map((f): Reason => ({
    kind: 'not-known',
    yours: true,
    text: `could not ask Claude Code whether a background session of ${f.account} works here or waits for you: ${f.error}`,
  })),
];

/** Other worktrees of the repository that lie inside this one: they would be deleted with it. */
const insideOf = (repo: Repo, w: Worktree): string[] =>
  repo.worktrees.filter((x) => x.path !== w.path && isInside(real(x.path), real(w.path))).map((x) => x.path);

/** Everything in the worktree that speaks against taking it away now; [] when nothing does. Pure. */
export const reasonsAgainst = (
  left: Left,
  pr: PullRequest | null,
  worktree: Pick<Worktree, 'locked'>,
  inside: string[] = [],
): Reason[] => {
  const out: Reason[] = [];
  const open = [...left.changed, ...left.untracked];
  if (open.length) {
    out.push({ kind: 'uncommitted', yours: true, text: `${count(open.length, 'file')} not committed: ${some(open)}` });
  }
  if (left.ignored.length) {
    out.push({
      kind: 'ignored-files',
      yours: true,
      text: `git ignores these, and they are only here: ${some(left.ignored)}${left.ignored.some((p) => p.endsWith('/')) ? ' (a folder that a build makes again: git config --add codev.madeagain <folder>/)' : ''}`,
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
  if (left.inProgress.length) {
    out.push({ kind: 'in-progress', yours: true, text: `${left.inProgress.join(' and ')} is not finished` });
  }
  if (left.onlyInLog.length) {
    out.push({
      kind: 'only-in-log',
      yours: true,
      text: `${count(left.onlyInLog.length, 'commit')} on no branch, named only by this worktree's own log: ${some(left.onlyInLog.map((c) => c.slice(0, 9)))}`,
    });
  }
  if (left.repositories.length) {
    out.push({
      kind: 'repository-inside',
      yours: false,
      text: `there are other repositories or submodules in it, and what is in them is not looked at: ${some(left.repositories)}. Look there, then git worktree remove --force`,
    });
  }
  if (inside.length) {
    out.push({ kind: 'worktree-inside', yours: false, text: `another worktree is inside it: ${some(inside)}` });
  }
  if (worktree.locked !== undefined) {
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

/** More files than this are not watched, and then there is no token. */
const WATCHED = 20_000;

/** Size and time of the files that would be lost: a yes does not hold for a file that changed again. */
const fingerprintOf = (dir: string, left: Left): string | null => {
  const out: string[] = [...left.entries];
  const look = (f: string): void => {
    if (out.length > WATCHED) return;
    try {
      const st = fs.lstatSync(path.join(dir, f));
      out.push(`${f}:${st.size}:${st.mtimeMs}`);
      if (st.isDirectory()) for (const e of fs.readdirSync(path.join(dir, f)).sort()) look(path.join(f, e));
    } catch {
      out.push(`${f}:-`);
    }
  };
  [...left.changed, ...left.untracked, ...left.ignored].forEach(look);
  return out.length > WATCHED ? null : out.join('\n');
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
  /** The folder itself was named, not a session. */
  byPath: boolean;
  /** Its session belongs to an account that nobody here can be asked about. */
  unknownAccount?: boolean;
}

const resolveTarget = (
  query: string,
  deps: FinishDeps,
  agents: Agent[],
): Target | { code: number; error: string } => {
  const starts = listStarts(deps.startsDir);
  // By the folder: the label may have been changed since.
  const labelOf = (r: StartRecord) => deps.accounts.find((a) => real(a.dir) === real(r.accountDir))?.label;
  const fromRecord = (r: StartRecord, byPath = false): Target => ({
    unknownAccount: !labelOf(r),
    byPath,
    name: r.name,
    record: r,
    dir: r.cwd,
    account: labelOf(r) ?? r.account,
    jobId: r.id,
    sessionId: r.sessionId,
  });
  const byName = readStart(deps.startsDir, query);
  if (byName) return fromRecord(byName);
  const asPath = real(path.resolve(deps.cwd, query));
  if (/[/\\]|^\.+$/.test(query) && fs.existsSync(asPath)) {
    const r = starts.find((s) => real(s.cwd) === asPath);
    return r ? fromRecord(r, true) : { name: path.basename(asPath), record: null, dir: asPath, account: '', jobId: '', sessionId: '', byPath: true };
  }
  const all = deps.find(query);
  // `find` also takes a part of a title. That is good enough to look something
  // up, not to end it.
  const q = query.trim().toLowerCase();
  const found = all.filter((f) => f.title.trim().toLowerCase() === q || f.sessionId.toLowerCase().startsWith(q));
  if (!found.length && all.length) {
    return {
      code: 2,
      error: `no session is called exactly "${query}". Did you mean: ${all.slice(0, 5).map((f) => `"${f.title}" (${f.sessionId}, ${f.cwd})`).join(', ')}`,
    };
  }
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
  const agent = agents.find((x) => x.sessionId === f.sessionId);
  return {
    name: f.title || f.sessionId.slice(0, 8),
    record: null,
    dir: reg?.cwd || agent?.cwd || f.cwd,
    account: f.account,
    jobId: reg?.jobId || agent?.id || '',
    sessionId: f.sessionId,
    byPath: false,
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
  /** The worktree that may be removed; null when the session has none of its own. */
  worktree: Worktree | null;
  /** Its real path. */
  place: string | null;
  left: Left | null;
  pr: PullRequest | null;
  prKnown: boolean;
  sessions: Registration[];
  /** Background sessions without a process: ours, or at work in the worktree. */
  asleep: Agent[];
  reasons: Reason[];
  /** Null when there are too many files to watch for a change. */
  token: string | null;
  print: string;
  warnings: string[];
}

/** The worktree of `dir`, never the main checkout. */
const worktreeOf = (repo: Repo, dir: string): Worktree | null =>
  repo.worktrees.find((w) => !w.main && !w.bare && real(w.path) === real(repo.top) && isInside(real(dir), real(w.path))) ?? null;

const lookAt = async (
  git: Git,
  t: Target,
  deps: FinishDeps,
  agents: { agents: Agent[]; failed: { account: string; error: string }[] },
  /** What the first look heard from GitHub. Asking takes seconds, and the files must be looked at last. */
  heard?: Pick<Look, 'pr' | 'prKnown'>,
): Promise<Look> => {
  const warnings: string[] = [];
  const repo = fs.existsSync(t.dir) ? await repoOf(git, t.dir) : null;
  // One that was there before the session goes only when it is named itself.
  const standing = !!t.record && !t.record.worktree && !t.byPath;
  // The folder can have been moved, and another repository be in its place.
  const foreign = !!t.record?.shared && !!repo && real(t.record.shared) !== real(repo.shared);
  const worktree = repo && !standing ? worktreeOf(repo, t.dir) : null;
  const place = worktree ? real(worktree.path) : null;
  const isIn = (cwd: string) => place !== null && !!cwd && isInside(real(cwd), place);
  const isIt = (s: { sessionId: string; jobId: string }) =>
    (!!t.sessionId && s.sessionId === t.sessionId) || (!!t.jobId && s.jobId === t.jobId);
  // Everybody who works in it, not only the session that was named.
  const sessions = deps.running().filter((r) => isIt(r) || isIn(r.cwd));
  const listed = agents.agents.filter((a) => isIt({ sessionId: a.sessionId, jobId: a.id }) || isIn(a.cwd));
  const asleep = listed.filter((a) => !sessions.some((s) => s.sessionId === a.sessionId));
  const idle = sessions.filter((s) => s.status === 'idle');
  // It can have moved since it began: Claude Code puts a background session into
  // a worktree of its own before its first edit, and `claude rm` deletes that one.
  const elsewhere = [...sessions.filter(isIt), ...asleep.filter((a) => isIt({ sessionId: a.sessionId, jobId: a.id }))]
    .filter((x) => x.cwd && !isIn(x.cwd))
    .map((x) => linkedTop(x.cwd))
    .find((top) => top && top !== linkedTop(t.dir));
  let left: Left | null = null;
  let pr: PullRequest | null = heard?.pr ?? null;
  let prKnown = heard?.prKnown ?? true;
  if (worktree && repo) {
    const again = await madeAgainIn(git, worktree.path);
    left = await leftIn(git, worktree.path, repo.main, foreign ? {} : t.record?.copied, again);
    if (left.branch && !heard) {
      const asked = await pullRequests(deps, git, worktree.path, left.branch);
      prKnown = asked.known;
      if (!asked.known) warnings.push(`could not ask GitHub for the pull request of ${left.branch}: ${asked.error}`);
      pr = pullRequestOf(asked.list, left);
    }
  }
  const reasons: Reason[] = [
    ...(t.unknownAccount
      ? [{
          kind: 'not-known' as const,
          // Who names the folder itself may say yes; a program in it still stops it.
          yours: t.byPath,
          text: `"${t.name}" runs under the account ${t.account} (${t.record?.accountDir}), which is not set up here, so nobody can say whether it still works: look there, then git worktree remove`,
        }]
      : []),
    ...(foreign && !t.byPath
      ? [{
          kind: 'is-elsewhere' as const,
          yours: false,
          text: `${t.dir} belongs to another repository now (${repo?.main}) than when "${t.name}" was started (${t.record?.repo})`,
        }]
      : []),
    ...(elsewhere
      ? [{
          kind: 'is-elsewhere' as const,
          yours: false,
          text: `"${t.name}" works in another worktree now, ${elsewhere}: codev session finish ${shellQuote(elsewhere)} comes first`,
        }]
      : []),
    ...sessionReasons(sessions, isIt),
    ...agentReasons(
      listed.filter((a) => asleep.includes(a) || idle.some((s) => s.sessionId === a.sessionId)),
      idle,
      // Any account's session can be at work in a worktree.
      agents.failed.filter((f) => worktree || !t.account || f.account === t.account),
    ),
    ...(left && worktree && repo ? reasonsAgainst(left, pr, worktree, insideOf(repo, worktree)) : []),
  ];
  const print = left && worktree ? fingerprintOf(worktree.path, left) : '';
  return {
    repo, worktree, place, left, pr, prKnown, sessions, asleep, reasons, warnings,
    token: print === null ? null : tokenFor(place ?? t.dir, left, reasons, print),
    print: print ?? '',
  };
};

const describe = (t: Target, l: Look): Record<string, unknown> => ({
  name: t.name,
  account: t.account || l.sessions[0]?.accountLabel || null,
  worktree: l.worktree ? { path: l.worktree.path, branch: l.left?.branch || null, head: l.left?.head || null } : null,
  left: l.reasons,
  uncommitted: l.left ? [...l.left.changed, ...l.left.untracked].slice(0, 200) : null,
  ignoredFiles: l.left?.ignored.slice(0, 200) ?? null,
  unpushed: l.left?.unpushed ?? null,
  // null: there is none; "unknown": GitHub could not be asked.
  pullRequest: l.pr
    ? { number: l.pr.number, url: l.pr.url, state: l.pr.state.toLowerCase(), draft: l.pr.draft }
    : l.prKnown
      ? null
      : 'unknown',
});

/** Reasons that are about sessions: gone once they are stopped. */
const ABOUT_SESSIONS = new Set<Reason['kind']>([
  'working', 'in-a-terminal', 'waits-for-you', 'other-session', 'not-known', 'is-elsewhere',
]);

const CARRIERS = /^(node|env|npx|yarn|time|login|tmux.*|screen)$/;
const SHELLS = /^-?(ba|z|da|fi|k|tc|c)?sh$/;

/** A path as lsof writes it: without a UTF-8 locale each byte of a character that is not ASCII is `\xe4`. */
const lsofPath = (text: string): string =>
  text.replace(/(?:\\x[0-9a-f]{2})+/g, (bytes) => Buffer.from(bytes.replace(/\\x/g, ''), 'hex').toString('utf-8')).normalize('NFC');

/**
 * Programs whose folder is in the worktree, or that were started from a file
 * in it (an app in a build folder has `/` as its folder). Asked after the
 * sessions are stopped: a command that a session began in the background
 * outlives it, and so does a development server. A shell alone does nothing;
 * what it runs is listed too. `cut`: lsof was stopped before its end, so what
 * it did not name can run all the same.
 */
const programsIn = async (at: string, deps: FinishDeps): Promise<{ programs: string[]; error?: string; cut?: true }> => {
  const r = await deps.run('lsof', ['-a', '-u', String(process.getuid?.() ?? ''), '-d', 'cwd,txt', '-FpRcn'], {
    env: { ...deps.env, PATH: [deps.env.PATH, '/usr/sbin', '/usr/bin'].filter(Boolean).join(path.delimiter) },
    timeoutMs: 30_000,
  });
  const why = r.stderr.trim().split('\n')[0] || 'lsof said nothing';
  if (r.timedOut || (r.code === -1 && r.stdout)) return { programs: [], error: why, cut: true };
  // lsof ends with 1 when it could not see everything; what it says is right.
  if (!r.stdout) return { programs: [], error: why };
  const place = at.normalize('NFC');
  const parent = new Map<string, string>();
  const inIt: { pid: string; name: string }[] = [];
  let pid = '';
  let name = '';
  for (const l of r.stdout.split('\n')) {
    if (l[0] === 'p') pid = l.slice(1);
    else if (l[0] === 'R') parent.set(pid, l.slice(1));
    else if (l[0] === 'c') name = l.slice(1);
    else if (l[0] === 'n' && inIt[inIt.length - 1]?.pid !== pid && isInside(lsofPath(l.slice(1)), place) && !SHELLS.test(name)) inIt.push({ pid, name });
  }
  const line = (of: string): string[] => {
    const out: string[] = [];
    for (let p: string | undefined = of; p && !out.includes(p); p = parent.get(p)) out.push(p);
    return out;
  };
  // `finish .` from inside: this command, the lsof it asks and what only carried
  // it here are no work. An editor with this terminal in it is.
  const self = String(deps.pid);
  const above = new Set(line(self));
  return {
    programs: inIt
      .filter((x) => !line(x.pid).includes(self) && !(above.has(x.pid) && CARRIERS.test(x.name)))
      .map((x) => `${x.name} ${x.pid}`),
  };
};

export const finishSession = async (o: FinishOptions, deps: FinishDeps): Promise<FinishResult> => {
  const git = gitWith(deps.run);
  const agents = await deps.agents();
  const target = resolveTarget(o.query, deps, agents.agents);
  if ('code' in target) return target;
  const first = await lookAt(git, target, deps, agents);
  const blocked = first.reasons.filter((r) => !r.yours);
  const agreed =
    first.reasons.length === 0 || (first.token !== null && o.yes === first.token && blocked.length === 0);
  const base = describe(target, first);
  // What `claude stop` and `claude rm` are told, by account.
  const jobs = new Map<string, { account: string; name: string; cwd: string; asleep: string | null }>();
  for (const s of first.sessions) {
    if (s.jobId) jobs.set(s.jobId, { account: s.accountLabel, name: s.name || s.jobId, cwd: s.cwd, asleep: null });
  }
  for (const a of first.asleep) {
    jobs.set(a.id, { account: a.accountLabel, name: a.name || a.id, cwd: a.cwd, asleep: a.state || 'asleep' });
  }
  if (!agreed || o.dryRun) {
    const askable = first.reasons.length > 0 && blocked.length === 0;
    return {
      code: agreed ? 0 : 1,
      answer: {
        ...base,
        done: false,
        ...(o.dryRun
          ? {
              dryRun: true,
              wouldRemove: agreed ? (first.worktree?.path ?? null) : null,
              wouldStop: agreed ? [...jobs.values()].map((j) => j.name) : [],
            }
          : {}),
        ...(askable && !agreed && first.token !== null
          ? {
              token: first.token,
              next: `codev session finish ${shellQuote(o.query)} --yes ${first.token}`,
              ...(o.yes ? { note: 'that token stands for another state: something has changed since' } : {}),
            }
          : {}),
        ...(askable && first.token === null
          ? { note: 'too many files to watch for a change, so there is no token: look yourself, then git worktree remove --force' }
          : {}),
        warnings: first.warnings,
      },
    };
  }

  const warnings = [...first.warnings];
  const removed: string[] = [];
  const claude = (label: string, args: string[]) =>
    deps.run('claude', args, {
      env: claudeEnv(deps.env, deps.accounts.find((a) => a.label === label) ?? { configDirEnv: null }, deps.home),
      cwd: first.repo?.main ?? deps.home,
      timeoutMs: 60_000,
    });
  const said = (r: { stdout: string; stderr: string }) => (r.stderr.trim() || r.stdout.trim()).split('\n')[0];
  // git and GitHub took their time: a session that was idle may have been given work.
  const states = (l: Registration[]) => JSON.stringify(l.map((s) => [s.sessionId, s.status]).sort());
  const isStill = new Set(first.sessions.map((s) => s.pid));
  // (By job too: one that had no process at the first look can have woken up.)
  if (states(deps.running().filter((r) => isStill.has(r.pid) || jobs.has(r.jobId))) !== states(first.sessions)) {
    return {
      code: 1,
      answer: { ...base, done: false, note: 'a session in it has begun to work in the meantime: nothing was touched', warnings },
    };
  }
  for (const [id, j] of jobs) {
    deps.progress(`stopping ${j.name}`);
    const r = await claude(j.account, ['stop', id]);
    if (r.code === 0) continue;
    const why = `claude stop ${id}: ${said(r)}`;
    // One with no process, and not about to get one, has nothing to be stopped.
    if (!j.asleep || j.asleep === 'working') return { code: 1, error: why };
    warnings.push(why);
  }
  const pids = first.sessions.map((s) => s.pid);
  for (let i = 0; pids.length; i++) {
    const still = new Set(deps.running().map((r) => r.pid));
    if (!pids.some((p) => still.has(p))) break;
    if (i === 40) return { code: 1, error: 'the session was told to stop and still runs after 20 s: nothing was removed' };
    await deps.sleep(500);
  }

  if (first.worktree && first.repo) {
    // `native`: as the disk writes it, also when it was typed in another case.
    const place = fs.realpathSync.native(first.worktree.path);
    let still = await programsIn(place, deps);
    // A stopped session takes its registration back first, and ends some seconds
    // later; then its last hooks run.
    for (let i = 0; still.programs.length && i < 20; i++) {
      await deps.sleep(1000);
      still = await programsIn(place, deps);
    }
    if (still.cut) {
      return {
        code: 1,
        answer: {
          ...base,
          done: false,
          note: `nothing was removed: whether a program still runs in it was not to be found out (${still.error}). Try again in a moment`,
          warnings,
        },
      };
    }
    if (still.error) warnings.push(`could not look for programs that still run in it: ${still.error}`);
    if (still.programs.length) {
      return {
        code: 1,
        answer: {
          ...base,
          done: false,
          note: `nothing was removed: a program still runs in it (${some(still.programs)}). End it, then try again`,
          warnings,
        },
      };
    }
    // The session could write until it was stopped: only what was described may go.
    const second = await lookAt(git, target, deps, { agents: [], failed: [] }, first);
    const work = (l: Look) =>
      JSON.stringify([l.left, l.reasons.filter((r) => !ABOUT_SESSIONS.has(r.kind)).map((r) => r.text), l.print]);
    if (work(second) !== work(first) || second.sessions.length) {
      return {
        code: 1,
        answer: {
          ...describe(target, second),
          done: false,
          note: second.sessions.length
            ? 'somebody has begun to work in it in the meantime'
            : 'the session is stopped, but it changed something in the meantime: look again',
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
  // Out of `claude agents` too; the conversation stays. `claude rm` deletes the
  // session's own worktree, by looser rules than ours: only when that is gone.
  if (removed.length) {
    if (target.jobId && !jobs.has(target.jobId)) {
      jobs.set(target.jobId, { account: target.account, name: target.name, cwd: removed[0], asleep: 'asleep' });
    }
    for (const [id, j] of jobs) {
      if (!isInside(j.cwd, removed[0]) && !isInside(j.cwd, first.place ?? removed[0])) continue;
      const r = await claude(j.account, ['rm', id]);
      if (r.code !== 0) warnings.push(`claude rm ${id}: ${said(r)}`);
    }
  }
  for (const s of listStarts(deps.startsDir)) {
    // With nothing removed the record stays: it says that this folder was there
    // before the session. Without it the next `finish` would take it away.
    const its = !!target.record && sameName(s.name, target.record.name);
    if ((its && (removed.length || !fs.existsSync(s.cwd))) || (removed[0] && s.worktree?.path === removed[0])) {
      dropStart(deps.startsDir, s.name);
    }
  }
  const branch = first.left?.branch;
  const sessionId = target.sessionId || first.sessions[0]?.sessionId || '';
  return {
    code: 0,
    answer: {
      ...base,
      done: true,
      removed,
      stopped: [...jobs.values()].filter((j) => !j.asleep).map((j) => j.name),
      ...(removed.length
        ? {}
        : { note: fs.existsSync(target.dir) ? `no worktree of its own: ${target.dir} stays` : `${target.dir} is gone already` }),
      ...(removed.length && branch ? { branchKept: branch } : {}),
      // Its folder is gone, and a session that only ever got its first prompt is
      // in no history: this line is how to get back to it.
      ...(sessionId
        ? {
            sessionId,
            resume: deps.resumeCommand(
              target.account || first.sessions[0]?.accountLabel || '',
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
  const { agents, failed } = trees.length ? await deps.agents() : { agents: [], failed: [] };
  // One question for all of them, not one per branch.
  const asked = trees.length ? await pullRequests(deps, git, repo.top) : { known: true, list: [] };
  const warnings = [
    ...(asked.known ? [] : [`could not ask GitHub for pull requests: ${asked.error}`]),
    ...agentReasons([], [], failed).map((x) => x.text),
  ];
  const again = await madeAgainIn(git, repo.top);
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
        const left = await leftIn(git, w.path, repo.main, made?.copied, again);
        const idle = here.filter((h) => h.status === 'idle');
        const listed = agents.filter(
          (a) =>
            a.cwd && isInside(real(a.cwd), real(w.path)) &&
            (idle.some((h) => h.sessionId === a.sessionId) || !here.some((h) => h.sessionId === a.sessionId)),
        );
        const reasons = [
          // An idle session is said beside the row; `finish` itself then asks.
          ...sessionReasons(here, () => true),
          ...agentReasons(listed, idle, []),
          ...reasonsAgainst(left, pullRequestOf(asked.list, left), w, insideOf(repo, w)),
        ];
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
