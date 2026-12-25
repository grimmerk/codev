/**
 * `codev session start`: a background Claude Code session that can work at
 * once, in a worktree of its own.
 *
 * Claude Code has `--bg` and `--worktree`; what they leave to the caller is
 * the dependencies, the commit to begin at, the account, the trust question
 * nobody is there to answer, a name that is taken already, and whether the
 * session came up at all. Everything is looked at first (`makePlan`, which
 * changes nothing and is what `--dry-run` prints); the steps run only when
 * nothing stands in the way, and are taken back when one of them fails before
 * the session exists.
 *
 * Design: docs/session-start-design.md.
 */
import * as fs from 'fs';
import * as path from 'path';

import { claudeJsonOf, isTrusted, writeTrust } from './claude-trust';
import {
  addWorktree,
  branchExists,
  commitOf,
  defaultBranch,
  dropBranch,
  fetchBranch,
  fileAt,
  filesAt,
  Git,
  gitWith,
  hashOf,
  ignoredIn,
  includedFiles,
  isBranchName,
  remoteOf,
  removeWorktree,
  Repo,
  repoOf,
  rootFiles,
} from './git-worktree';
import { Run } from './run-command';
import { IdentityAccount, shellQuote } from './session-identity';
import { Registration } from './session-self';
import {
  claimStart,
  dropStart,
  readStart,
  sameName,
  StartRecord,
  updateStart,
} from './session-starts';
import {
  cloneNodeModules,
  donorProblem,
  exists,
  installCommand,
  keepsRecord,
  linksOutside,
  Lock,
  LOCK_NAMES,
  lockOf,
  placeIn,
  recordOf,
} from './worktree-deps';

export const START_USAGE = `codev session start --name <name> (--brief <file> | --prompt <text>)
                    [--worktree <topic> [--from <ref>] [--branch <name>]]
                    [--repo <dir>] [--account <label>] [--model <model>]
                    [--effort <level>] [--permission-mode <mode>]
                    [--deps auto|none] [--trust] [--dry-run] [--pretty]

Start a background Claude Code session that can work at once.

  --name      what the session is called; messages reach it by this name. A name
              that is in use is refused: no twin is started.
  --brief     a file with the task: the first prompt tells the session to read it.
  --prompt    the first prompt itself; with --brief, added after it.
  --worktree  work in a new git worktree beside the repository,
              <repository>-<topic>, on a new branch called <topic> (--branch names
              it otherwise). It begins at the default branch as the remote has it
              now, or at --from. Files that .worktreeinclude names are copied.
              Without --worktree the session starts in the folder itself.
  --repo      the repository or folder; default: where you are.
  --account   the Claude account; default: the one of the calling session, else
              your default account.
  --deps      auto (default): node_modules is cloned from a checkout of the same
              repository that has exactly these dependencies, in seconds and
              without taking disk space; with no such checkout the package
              manager's own frozen install runs, with its install scripts.
              none: leave it to the session.
  --trust     your yes to Claude Code's question "do you trust this folder?",
              for this repository, all its worktrees and this account, until you
              take it back. Its files may then run commands on your computer
              (hooks, MCP servers, allow rules). Without it a repository you have
              not trusted is refused, since nobody could answer the question.
  --dry-run   show each step and what stands in the way; change nothing. It does
              not fetch either, so the commit may be older than a real start's.

Prints JSON: id, sessionId, sendTo, worktree, branch, and how to finish it.
Exit status: 0 it runs · 1 refused, failed, or not seen running · 2 bad usage`;

export interface StartOptions {
  name: string;
  repo: string;
  worktree?: string;
  from?: string;
  branch?: string;
  account?: string;
  brief?: string;
  prompt?: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
  deps: 'auto' | 'none';
  trust: boolean;
  dryRun: boolean;
}

export interface StartDeps {
  run: Run;
  accounts: IdentityAccount[];
  /** The account a start without --account uses. */
  defaultAccount: string | undefined;
  /** Every session that runs now, any account. */
  running: () => Registration[];
  /**
   * The registration of the background session just started, without asking for
   * the process list; by its name and folder when claude printed no id.
   */
  registered: (account: IdentityAccount, s: { id: string; name: string; cwd: string }) => Registration | null;
  /** Background sessions Claude Code knows, running or not; `failed` names accounts that gave no answer. */
  agents: () => Promise<{ agents: { name: string; id: string; sessionId: string; accountLabel: string; cwd: string }[]; failed: { account: string; error: string }[] }>;
  sendToOf: (r: Registration) => string | null;
  /** `--settings` file for an account that shares the anchor's memory; '' for none. */
  memorySettings: (account: IdentityAccount, cwd: string) => string;
  codexHome: (label: string, cwd: string) => string | undefined;
  startsDir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  pidAlive: (pid: number) => boolean;
  /** What is being done, for a person who waits. */
  progress: (line: string) => void;
}

/** Something that stands in the way of the start. More kinds may come. */
export interface Problem {
  kind:
    | 'name-taken'
    | 'not-trusted'
    | 'no-account'
    | 'no-repository'
    | 'no-commit'
    | 'worktree-exists'
    | 'branch-exists'
    | 'bad-name'
    | 'no-brief';
  text: string;
  /** With `name-taken`: the session that has it. */
  existing?: Record<string, unknown>;
}

export interface Step {
  step: string;
  /** In words. */
  does: string;
  /** The command, where the step is one. */
  command?: string;
}

interface DepsPlan {
  how: 'cloned' | 'installed' | 'none';
  /** Why not the better way. */
  why?: string;
  lock?: Lock;
  donor?: string;
  command?: string[];
}

export interface Plan {
  problems: Problem[];
  warnings: string[];
  steps: Step[];
  account?: IdentityAccount;
  repo: Repo | null;
  /** Where the session starts. */
  cwd: string;
  trustWrite: { file: string; root: string } | null;
  worktree: { path: string; branch: string; commit: string; from: string } | null;
  copy: string[];
  /** Files such as .env that git ignores and nobody asked to copy. */
  notCopied: string[];
  dependencies: DepsPlan;
  prompt: string;
  /** Accounts that did not say which background sessions they have: one of those could have the name. */
  nameNotAsked: string[];
  /** A record that has the name but keeps it for nobody: its worktree was taken away by hand. */
  stale: StartRecord | null;
}

// ---------------------------------------------------------------------------
// The launch
// ---------------------------------------------------------------------------

/** The environment one account's `claude` runs in, and where the binary is looked for. Pure. */
export const claudeEnv = (
  env: NodeJS.ProcessEnv,
  account: Pick<IdentityAccount, 'configDirEnv'>,
  home: string,
  codexHome?: string,
): NodeJS.ProcessEnv => {
  const out = { ...env };
  // The anchor is "unset", never `~/.claude`: Claude Code would look for its
  // .claude.json inside that folder then, and seem logged out.
  delete out.CLAUDE_CONFIG_DIR;
  if (account.configDirEnv) out.CLAUDE_CONFIG_DIR = account.configDirEnv;
  if (codexHome) out.CODEX_HOME = codexHome;
  // An app or a hook starts us with a short PATH.
  out.PATH = [env.PATH, path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']
    .filter(Boolean)
    .join(path.delimiter);
  return out;
};

/** `claude` of one account, as a person types it. Pure. */
export const claudeShown = (account: Pick<IdentityAccount, 'configDirEnv'>): string =>
  account.configDirEnv
    ? `CLAUDE_CONFIG_DIR=${shellQuote(account.configDirEnv)} command claude`
    : 'env -u CLAUDE_CONFIG_DIR claude';

/** The first prompt. Pure. */
export const firstPrompt = (o: {
  brief?: string;
  prompt?: string;
  worktree?: { path: string; branch: string; from: string };
  depsReady: boolean;
}): string => {
  const parts: string[] = [];
  const task = [
    o.brief ? `Read ${o.brief} completely and do what it says.` : '',
    o.prompt?.trim() ?? '',
  ].filter(Boolean);
  parts.push(task.join(' '));
  if (o.worktree) {
    parts.push(
      `(You start in ${o.worktree.path}, a linked git worktree made for this task: branch ${o.worktree.branch}, ` +
        `from ${o.worktree.from}. You are isolated already, so do not call EnterWorktree or ExitWorktree.` +
        `${o.depsReady ? ' node_modules is in place.' : ''})`,
    );
  }
  return parts.join('\n\n');
};

export const launchArgs = (o: StartOptions, settings: string, prompt: string): string[] => [
  '--bg',
  '--name',
  o.name,
  ...(settings ? ['--settings', settings] : []),
  ...(o.model ? ['--model', o.model] : []),
  ...(o.effort ? ['--effort', o.effort] : []),
  ...(o.permissionMode ? ['--permission-mode', o.permissionMode] : []),
  // What follows is text, also when it starts with a dash.
  '--',
  prompt,
];

/** The short id in what `claude --bg` prints: `backgrounded · 1f0e2c9a · name`. Pure. */
export const backgroundedId = (stdout: string): string =>
  // eslint-disable-next-line no-control-regex
  /backgrounded\s*·\s*([0-9a-f]{8,})\b/.exec(stdout.replace(/\x1b\[[0-9;]*m/g, ''))?.[1] ?? '';

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

const TRUST_MEANS =
  'Its files may then run commands on your computer: hooks, MCP servers and the allow rules in its .claude folder.';

/** Files of the repository that begin to count once it is trusted. */
const BRINGS = ['.claude/settings.json', '.claude/settings.local.json', '.mcp.json'];

/** The nearest folder above `dir` that is a repository's; by its `.git` alone. */
const repositoryAbove = (dir: string): string | null => {
  for (let d = path.dirname(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (d === path.dirname(d)) return null;
  }
};

const whoHasTheName = async (
  o: StartOptions,
  deps: StartDeps,
  plan: Pick<Plan, 'warnings' | 'stale' | 'nameNotAsked'>,
): Promise<Problem | null> => {
  const taken = (text: string, existing: Record<string, unknown>): Problem => ({
    kind: 'name-taken',
    text,
    existing,
  });
  const live = deps.running().find((r) => sameName(r.name, o.name));
  if (live) {
    return taken(`"${live.name}" runs already (${live.accountLabel}, in ${live.cwd})`, {
      name: live.name,
      sessionId: live.sessionId,
      id: live.jobId || null,
      account: live.accountLabel,
      cwd: live.cwd,
      status: live.status || null,
      sendTo: deps.sendToOf(live),
    });
  }
  const made = readStart(deps.startsDir, o.name);
  if (made) {
    // Until its session has an id, the call that starts it is still waiting for it.
    const busy = (made.state === 'starting' || !made.sessionId) && deps.pidAlive(made.pid);
    const where = made.worktree?.path ?? made.cwd;
    // Taken away by hand: only a worktree that is still there keeps the name.
    if (busy || (made.worktree && fs.existsSync(made.worktree.path))) {
      return taken(
        busy
          ? `"${made.name}" is being started by another call right now`
          : `"${made.name}" was started on ${made.startedAt.slice(0, 10)} and is not finished (${where}): codev session finish ${shellQuote(made.name)}, or take another name`,
        {
          name: made.name,
          sessionId: made.sessionId || null,
          id: made.id || null,
          account: made.account,
          cwd: made.cwd,
          status: busy ? 'starting' : null,
          sendTo: null,
        },
      );
    }
    plan.stale = made;
  }
  // Claude Code stops the process of a background session nobody looks at:
  // it has no registration then, and a message still wakes it.
  const { agents, failed } = await deps.agents();
  for (const f of failed) {
    plan.nameNotAsked.push(f.account);
    plan.warnings.push(`could not ask Claude Code for the background sessions of ${f.account}: ${f.error}`);
  }
  const asleep = agents.find((a) => sameName(a.name, o.name));
  return asleep
    ? taken(`"${asleep.name}" is a background session already (${asleep.accountLabel}, in ${asleep.cwd})`, {
        name: asleep.name,
        sessionId: asleep.sessionId,
        id: asleep.id,
        account: asleep.accountLabel,
        cwd: asleep.cwd,
        status: null,
        sendTo: null,
      })
    : null;
};

/** The commit a new worktree begins at. */
const findBase = async (
  git: Git,
  o: StartOptions,
  deps: StartDeps,
  repo: Repo,
  warnings: string[],
  /** Not in a dry run, and not when the start is refused anyway: an untrusted repository's settings can run a command at a fetch. */
  mayFetch: boolean,
): Promise<{ from: string; commit: string } | Problem> => {
  const dir = repo.top;
  const remote = await remoteOf(git, dir);
  const get = async (branch: string): Promise<void> => {
    if (!mayFetch) return;
    deps.progress(`fetching ${remote}/${branch}`);
    const said = await fetchBranch(git, dir, remote, branch);
    if (said) warnings.push(`could not fetch ${remote}/${branch}, using it as last fetched: ${said}`);
  };
  if (o.from) {
    // `origin/x` and a plain `x` that exists only there: as the remote has it now.
    const known = await commitOf(git, dir, o.from);
    if (remote && o.from.startsWith(`${remote}/`)) await get(o.from.slice(remote.length + 1));
    else if (!known && remote) {
      await get(o.from);
      const there = await commitOf(git, dir, `refs/remotes/${remote}/${o.from}`);
      if (there) return { from: `${remote}/${o.from}`, commit: there };
    }
    const commit = await commitOf(git, dir, o.from);
    return commit
      ? { from: o.from, commit }
      : { kind: 'no-commit', text: `--from ${o.from}: there is no such commit, branch or tag` };
  }
  const main = remote ? await defaultBranch(git, dir, remote) : '';
  if (main) {
    await get(main);
    const commit = await commitOf(git, dir, `refs/remotes/${remote}/${main}`);
    if (commit) return { from: `${remote}/${main}`, commit };
  }
  const head = await commitOf(git, dir, 'HEAD');
  if (!head) return { kind: 'no-commit', text: 'this repository has no commit yet' };
  warnings.push(
    remote
      ? `the default branch of ${remote} is not known here (git remote set-head ${remote} --auto): beginning at HEAD`
      : 'there is no remote to take the default branch from: beginning at HEAD',
  );
  return { from: 'HEAD', commit: head };
};

const planDependencies = async (
  git: Git,
  o: StartOptions,
  deps: StartDeps,
  repo: Repo,
  commit: string,
): Promise<DepsPlan> => {
  if (o.deps === 'none') return { how: 'none', why: '--deps none' };
  const files = new Map<string, string>();
  try {
    const there = await rootFiles(git, repo.top, commit);
    await Promise.all(
      ['package.json', ...LOCK_NAMES]
        .filter((f) => there.has(f))
        .map(async (f) => files.set(f, await fileAt(git, repo.top, commit, f))),
    );
  } catch (e) {
    // A partial clone, and a dry run does not fetch: not "it has no lockfile".
    if (!o.dryRun) throw e;
    return { how: 'none', why: `not known in a dry run: ${(e as Error).message}` };
  }
  const lock = lockOf((f) => files.get(f) ?? null);
  if (!lock) {
    return {
      how: 'none',
      why: files.get('package.json') ? 'package.json has no lockfile beside it' : 'no package.json at the root',
    };
  }
  let why = '';
  if (keepsRecord(lock.kind)) {
    const others = repo.worktrees.filter((w) => !w.bare && !w.prunable && w.path !== repo.main);
    for (const root of [repo.main, ...others.map((w) => w.path)]) {
      const problem = donorProblem(root, lock);
      if (!problem) return { how: 'cloned', lock, donor: root, ...(why ? { why } : {}) };
      if (root === repo.main) why = `no checkout to clone from; ${root}: ${problem}`;
    }
  } else why = `${lock.kind} has a store of its own to install from`;
  const matchapack = await deps.run('matchapack', ['--version'], {
    env: claudeEnv(deps.env, { configDirEnv: null }, deps.home),
    timeoutMs: 10_000,
  });
  return { how: 'installed', why, lock, command: installCommand(lock.kind, matchapack.code === 0) };
};

/** `feat/new thing` → `feat-new-thing`: one folder name. Pure. */
export const folderName = (topic: string): string =>
  topic.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '');

const real = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

const isProblem = (x: object): x is Problem => 'kind' in x;

const secretsLike = (p: string): boolean => /^\.env(\..+)?$/.test(path.basename(p));

/** Look at everything; change nothing except, in a real start, what git has fetched. */
export const makePlan = async (o: StartOptions, deps: StartDeps): Promise<Plan> => {
  // Nothing may be fetched before the trust is certain: see `allowed` below.
  const git = gitWith(deps.run);
  const problems: Problem[] = [];
  const warnings: string[] = [];
  const steps: Step[] = [];
  const plan: Plan = {
    problems, warnings, steps, repo: null, cwd: o.repo, trustWrite: null, worktree: null,
    copy: [], notCopied: [], dependencies: { how: 'none' }, prompt: '', stale: null, nameNotAsked: [],
  };

  // eslint-disable-next-line no-control-regex
  if (!o.name.trim() || o.name.length > 100 || /[\x00-\x1f\x7f]/.test(o.name)) {
    problems.push({ kind: 'bad-name', text: '--name needs 1 to 100 characters on one line' });
  }
  if (o.brief) {
    try {
      if (!fs.readFileSync(o.brief, 'utf-8').trim()) {
        problems.push({ kind: 'no-brief', text: `--brief ${o.brief} is empty` });
      }
    } catch (e) {
      problems.push({ kind: 'no-brief', text: `--brief: ${(e as Error).message}` });
    }
  }
  const label = o.account ?? deps.defaultAccount;
  plan.account = deps.accounts.find((a) => a.label === label);
  if (!plan.account) {
    const have = `(have: ${deps.accounts.map((a) => a.label).join(', ')})`;
    problems.push({
      kind: 'no-account',
      text: label
        ? `no account "${label}" ${have}`
        : `CLAUDE_CONFIG_DIR here belongs to no account CodeV knows: name one with --account ${have}`,
    });
  }
  const [taken, repo] = await Promise.all([
    whoHasTheName(o, deps, plan),
    fs.existsSync(o.repo) ? repoOf(git, o.repo) : Promise.resolve(null),
  ]);
  if (taken) problems.push(taken);
  plan.repo = repo;
  if (!fs.existsSync(o.repo)) {
    problems.push({ kind: 'no-repository', text: `--repo ${o.repo}: no such folder` });
    return plan;
  }
  if (o.worktree !== undefined && !repo) {
    problems.push({ kind: 'no-repository', text: `${o.repo} is not in a git repository: --worktree needs one` });
    return plan;
  }

  // Trust: under the main checkout's root, which covers every worktree.
  if (plan.account) {
    const file = claudeJsonOf(plan.account, deps.home);
    // (`native`: as the disk writes it, also when it was typed in another case.)
    const root = !repo
      ? fs.realpathSync.native(o.repo)
      : o.worktree !== undefined || repo.linked || repo.shared === repo.main
        ? repo.shared
        : repo.top; // a submodule's own checkout
    let trusted = isTrusted(file, root);
    // Outside a repository a trusted folder covers the folders in it.
    for (let up = path.dirname(root); !repo && !trusted; up = path.dirname(up)) {
      trusted = isTrusted(file, up);
      if (up === path.dirname(up)) break;
    }
    if (root === real(deps.home)) {
      problems.push({
        kind: 'not-trusted',
        text: `${root} is your home folder: Claude Code trusts it for one session at a time only, and starts no background session there. Name a project with --repo`,
      });
    } else if (!trusted) {
      const brings = new Set(BRINGS.filter((f) => fs.existsSync(path.join(repo?.main ?? root, f))));
      // The session gets the commit, not what the main checkout happens to have.
      const seen = repo && o.worktree !== undefined ? await findBase(git, o, deps, repo, [], false) : null;
      if (repo && seen && !isProblem(seen)) {
        for (const f of await filesAt(git, repo.top, seen.commit, BRINGS)) brings.add(f);
      }
      const shown = brings.size ? ` It has ${[...brings].join(' and ')}${seen ? ', as last fetched' : ''}.` : '';
      const what = repo ? `${root} and its worktrees are` : `${root} and every folder in it that is no repository of its own are`;
      if (!fs.existsSync(file)) {
        problems.push({
          kind: 'not-trusted',
          text: `the account ${plan.account.label} was never used here: run ${claudeShown(plan.account)} once and log in`,
        });
      } else if (o.trust) {
        plan.trustWrite = { file, root };
        steps.push({
          step: 'trust',
          does: `record your yes (--trust) that ${what} trusted by the account ${plan.account.label}. ${TRUST_MEANS}${shown}`,
        });
      } else {
        problems.push({
          kind: 'not-trusted',
          text:
            `the account ${plan.account.label} does not trust ${root}, and nobody could answer Claude Code's question in a background session. ` +
            `Ask the user. On their yes: --trust, or run claude there once. ${TRUST_MEANS}${shown}`,
        });
      }
    }
  }

  if (o.worktree !== undefined && repo) {
    const folder = folderName(o.worktree);
    const branch = o.branch ?? o.worktree.trim();
    const [isName, hasBranch] = await Promise.all([
      isBranchName(git, repo.top, branch),
      branchExists(git, repo.top, branch),
    ]);
    if (!folder || !isName) {
      problems.push({
        kind: 'bad-name',
        text: folder
          ? `"${branch}" cannot be the name of a branch (--branch gives another one)`
          : `--worktree "${o.worktree}" makes no folder name`,
      });
      return plan;
    }
    const at = path.join(path.dirname(repo.main), `${path.basename(repo.main)}-${folder}`);
    const outer = repositoryAbove(repo.main);
    if (outer && outer !== real(deps.home)) {
      warnings.push(`${at} lies inside another repository, ${outer}: its git will show the folder as new, and a package manager there may take it for a workspace`);
    }
    if (exists(at) || repo.worktrees.some((w) => w.path === at)) {
      problems.push({ kind: 'worktree-exists', text: `${at} exists already` });
    }
    if (hasBranch) {
      problems.push({
        kind: 'branch-exists',
        text: `the branch ${branch} exists already (--branch names another one; --from ${branch} begins at it)`,
      });
    }
    const base = await findBase(git, o, deps, repo, warnings, !o.dryRun && problems.length === 0);
    if (isProblem(base)) {
      problems.push(base);
      return plan;
    }
    plan.worktree = { path: at, branch, ...base };
    plan.cwd = at;
    steps.push({
      step: 'worktree',
      does: `make ${at} on the new branch ${branch}, from ${base.from} (${base.commit.slice(0, 9)}${o.dryRun ? ', not fetched in a dry run' : ''})`,
      command: `git worktree add --no-track -b ${branch} ${at} ${base.commit.slice(0, 9)}`,
    });
    // Refused anyway: nothing more is looked at. A dry run goes on, to show it all.
    if (problems.length && !o.dryRun) return plan;
    const allowed = gitWith(deps.run, { mayFetch: !o.dryRun });
    const [listed, ignored, dependencies] = await Promise.all([
      includedFiles(git, repo.main),
      ignoredIn(git, repo.main),
      planDependencies(allowed, o, deps, repo, base.commit),
    ]);
    // git lists a repository inside as one folder.
    const included = listed.filter((p) => !p.endsWith('/'));
    if (included.length < listed.length) {
      warnings.push(`.worktreeinclude names ${listed.filter((p) => p.endsWith('/')).join(', ')}, which is a repository of its own: not copied`);
    }
    plan.copy = included;
    plan.notCopied = (ignored ?? []).filter((p) => secretsLike(p) && !included.includes(p));
    if (plan.copy.length) {
      steps.push({ step: 'files', does: `copy what .worktreeinclude names: ${plan.copy.join(', ')}` });
    }
    if (plan.notCopied.length) {
      warnings.push(
        `git ignores ${plan.notCopied.join(', ')}, so the worktree has none: name it in .worktreeinclude if the session needs it`,
      );
    }
    if (fs.existsSync(path.join(repo.main, '.gitmodules'))) {
      warnings.push('the repository has submodules: their folders are empty in the worktree');
    }
    const d = (plan.dependencies = dependencies);
    if (d.how === 'cloned') {
      steps.push({ step: 'dependencies', does: `clone node_modules from ${d.donor}, which has exactly what ${d.lock?.file} says` });
    } else if (d.how === 'installed') {
      steps.push({
        step: 'dependencies',
        does: `install them (${d.why})`,
        command: d.command?.join(' '),
      });
    }
  }

  plan.prompt = firstPrompt({
    brief: o.brief,
    prompt: o.prompt,
    worktree: plan.worktree ?? undefined,
    depsReady: plan.dependencies.how !== 'none',
  });
  if (plan.account) {
    const shown = launchArgs(o, '', plan.prompt).map((a) => (/^[\w./-]+$/.test(a) ? a : shellQuote(a)));
    steps.push({
      step: 'session',
      does: `start it in the background under the account ${plan.account.label}, in ${plan.cwd}`,
      command: `cd ${shellQuote(plan.cwd)} && ${claudeShown(plan.account)} ${shown.join(' ')}`,
    });
    steps.push({ step: 'check', does: 'wait until the session has registered itself' });
  }
  return plan;
};

// ---------------------------------------------------------------------------
// Doing it
// ---------------------------------------------------------------------------

const copyIncluded = (from: string, to: string, files: string[], warnings: string[]): Record<string, string> => {
  const copied: Record<string, string> = {};
  for (const f of files) {
    const target = placeIn(to, f);
    if (!target) {
      warnings.push(`${f} was not copied: this commit has a file there, or a link that leads out of the worktree`);
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const source = path.join(from, f);
    if (fs.lstatSync(source).isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(source), target);
    else fs.copyFileSync(source, target, fs.constants.COPYFILE_FICLONE);
    const hash = hashOf(target);
    if (hash) copied[f] = hash;
  }
  return copied;
};

/** Clone every node_modules of the donor that has a place in the worktree; what was left out, in words. */
const cloneFrom = async (
  git: Git,
  run: Run,
  donor: string,
  to: string,
  lock: Lock,
): Promise<string[]> => {
  const left: string[] = [];
  const before = recordOf(donor, lock.kind);
  const nested = ((await ignoredIn(git, donor)) ?? [])
    .filter((p) => p.endsWith('/node_modules/'))
    .map((p) => p.slice(0, -'/node_modules/'.length));
  await cloneNodeModules(path.join(donor, 'node_modules'), path.join(to, 'node_modules'), run);
  for (const dir of nested) {
    const target = path.join(to, dir);
    if (!fs.existsSync(target)) continue; // that package is not in this commit
    if (!placeIn(to, path.join(dir, 'node_modules'))) {
      left.push(`${dir}: not installed (it is a link that leads out of the worktree)`);
      continue;
    }
    const own = lockOf((f) => {
      try {
        return fs.readFileSync(path.join(target, f), 'utf-8');
      } catch {
        return null;
      }
    });
    // With a lockfile of its own it is another install, with its own record.
    const links = own ? [] : linksOutside(path.join(donor, dir, 'node_modules'), donor);
    const problem = own
      ? donorProblem(path.join(donor, dir), own)
      : links.length
        ? `${links.join(', ')} is a link to a folder outside`
        : null;
    if (problem) left.push(`${dir}: not installed (${problem})`);
    else await cloneNodeModules(path.join(donor, dir, 'node_modules'), path.join(target, 'node_modules'), run);
  }
  if (recordOf(donor, lock.kind) !== before) {
    throw new Error(`node_modules in ${donor} was being changed while it was cloned: try again`);
  }
  return left;
};

const REGISTER_MS = 90_000;

export interface StartResult {
  code: number;
  /** The whole answer; absent when the start was refused or failed. */
  answer?: Record<string, unknown>;
  error?: string;
  problems?: Problem[];
  warnings: string[];
}

export const startSession = async (o: StartOptions, deps: StartDeps): Promise<StartResult> => {
  const git = gitWith(deps.run, { mayFetch: true });
  const plan = await makePlan(o, deps);
  const { warnings, account } = plan;
  if (o.dryRun) {
    return {
      code: plan.problems.length ? 1 : 0,
      answer: { dryRun: true, steps: plan.steps, problems: plan.problems, warnings },
      warnings: [],
    };
  }
  if (plan.problems.length || !account) {
    return {
      code: 1,
      error: plan.problems.map((p) => p.text).join('\n'),
      problems: plan.problems,
      warnings,
    };
  }
  const record: StartRecord = {
    v: 1,
    name: o.name,
    state: 'starting',
    pid: process.pid,
    startedAt: deps.now().toISOString(),
    account: account.label,
    accountDir: account.dir,
    id: '',
    sessionId: '',
    cwd: plan.cwd,
    repo: plan.repo?.main ?? '',
    shared: plan.repo?.shared ?? '',
    worktree: plan.worktree
      ? { path: plan.worktree.path, branch: plan.worktree.branch, commit: plan.worktree.commit }
      : null,
    copied: {},
  };
  // Only the very record that was looked at: another call may have started, and
  // even finished starting, a session of this name since then.
  const old = plan.stale && readStart(deps.startsDir, o.name);
  if (old && old.startedAt === plan.stale?.startedAt && old.pid === plan.stale.pid) {
    dropStart(deps.startsDir, o.name);
  }
  if (!claimStart(deps.startsDir, record)) {
    const text = `"${o.name}" was started by another call at the same time`;
    return { code: 1, error: text, problems: [{ kind: 'name-taken', text }], warnings };
  }

  /** Is there a sign of the session, or nobody who could say that there is none? */
  const mayRun = async (of: IdentityAccount, cwd: string): Promise<boolean> => {
    if (deps.registered(of, { id: '', name: o.name, cwd })) return true;
    const { agents, failed } = await deps.agents();
    return failed.some((f) => f.account === of.label) || agents.some((a) => a.cwd === cwd && sameName(a.name, o.name));
  };
  let made = false;
  const began = Date.now();
  const dependencies: Record<string, unknown> = {
    how: plan.dependencies.how,
    ...(plan.dependencies.donor ? { from: plan.dependencies.donor } : {}),
    ...(plan.dependencies.why ? { why: plan.dependencies.why } : {}),
  };
  try {
    if (plan.trustWrite) writeTrust(plan.trustWrite.file, plan.trustWrite.root);
    if (plan.worktree && plan.repo) {
      deps.progress(`making ${plan.worktree.path}`);
      await addWorktree(git, plan.repo.main, plan.worktree);
      made = true;
      record.copied = copyIncluded(plan.repo.main, plan.worktree.path, plan.copy, warnings);
      const d = plan.dependencies;
      if (d.how !== 'none' && exists(path.join(plan.worktree.path, 'node_modules'))) {
        // Often a link to another checkout's: an install would empty that one.
        dependencies.how = 'none';
        dependencies.why = 'the worktree has a node_modules already, from the commit or from a hook of this repository';
        warnings.push(`node_modules was left as it is: ${dependencies.why}`);
      } else if (d.how === 'cloned' && d.donor && d.lock) {
        deps.progress(`cloning node_modules from ${d.donor}`);
        warnings.push(...(await cloneFrom(git, deps.run, d.donor, plan.worktree.path, d.lock)));
      } else if (d.how === 'installed' && d.command) {
        deps.progress(`installing: ${d.command.join(' ')} (${d.why})`);
        const r = await deps.run(d.command[0], d.command.slice(1), {
          cwd: plan.worktree.path,
          env: claudeEnv(deps.env, account, deps.home),
          timeoutMs: 1_800_000,
          cutOutput: true,
        });
        if (r.code !== 0) {
          const tail = (r.stderr.trim() || r.stdout.trim()).split('\n').slice(-12).join('\n');
          throw new Error(`${d.command.join(' ')} failed (--deps none starts without it):\n${tail}`);
        }
      }
      dependencies.seconds = Math.round((Date.now() - began) / 1000);
    }

    deps.progress('starting the session');
    const launched = await deps.run(
      'claude',
      launchArgs(o, deps.memorySettings(account, plan.cwd), plan.prompt),
      {
        cwd: plan.cwd,
        env: claudeEnv(deps.env, account, deps.home, deps.codexHome(account.label, plan.cwd)),
        timeoutMs: 120_000,
      },
    );
    record.id = backgroundedId(launched.stdout);
    // Ended by us after two minutes: it may have handed the session over before
    // that, so nothing is taken back and the wait below decides.
    if (launched.code !== 0 && !record.id && !launched.timedOut && !(await mayRun(account, plan.cwd))) {
      throw new Error(`claude --bg: ${(launched.stderr.trim() || launched.stdout.trim() || `ended with ${launched.code}`)}`);
    }
  } catch (e) {
    // The session does not exist, so what was made for it is nobody's work.
    const kept: string[] = [];
    // (When making it failed, `addWorktree` has cleaned up after itself.)
    if (made && plan.worktree && plan.repo) {
      const w = plan.worktree;
      try {
        await removeWorktree(git, plan.repo.main, w.path, true);
        await dropBranch(git, plan.repo.main, w);
      } catch (again) {
        kept.push(`${w.path} is still there: ${(again as Error).message}`);
      }
    }
    if (!kept.length) dropStart(deps.startsDir, o.name);
    return { code: 1, error: [(e as Error).message, ...kept].join('\n'), warnings };
  }

  // From here on the session may exist: nothing is taken back any more.
  record.state = 'started';
  updateStart(deps.startsDir, record);
  let reg: Registration | null = null;
  const until = Date.now() + REGISTER_MS;
  while (!reg && Date.now() < until) {
    reg = deps.registered(account, { id: record.id, name: o.name, cwd: plan.cwd });
    if (!reg) await deps.sleep(500);
  }
  if (reg) {
    record.id = record.id || reg.jobId;
    record.sessionId = reg.sessionId;
    updateStart(deps.startsDir, record);
  }
  const claude = claudeShown(account);
  if (!reg) {
    warnings.push(
      `the session was handed over to Claude Code but has not come up in ${REGISTER_MS / 1000} s (not logged in, or a very busy computer): ` +
        `${claude} logs ${record.id || shellQuote(o.name)}`,
    );
  }
  return {
    code: reg ? 0 : 1,
    answer: {
      name: o.name,
      running: !!reg,
      status: reg?.status || null,
      account: account.label,
      id: record.id || null,
      sessionId: reg?.sessionId ?? null,
      sendTo: reg ? deps.sendToOf(reg) : null,
      cwd: plan.cwd,
      repo: record.repo || null,
      worktree: plan.worktree
        ? { path: plan.worktree.path, branch: plan.worktree.branch, from: plan.worktree.from, commit: plan.worktree.commit }
        : null,
      dependencies,
      ...(plan.nameNotAsked.length ? { nameNotAsked: plan.nameNotAsked } : {}),
      copied: Object.keys(record.copied),
      message: `codev session send ${reg?.sessionId ?? shellQuote(o.name)} '<text>'`,
      attach: `${claude} attach ${record.id || shellQuote(o.name)}`,
      finish: `codev session finish ${shellQuote(o.name)}`,
      warnings,
    },
    warnings: [],
  };
};
