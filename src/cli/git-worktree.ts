/**
 * What `codev session start` and `finish` ask git: the repository a folder
 * belongs to, its worktrees, the commit a new one begins at, and what would
 * be lost with an old one. Nothing here changes a repository except
 * `fetchBranch`, `addWorktree` and `removeWorktree`.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { envWithoutGitDiscovery } from './memory-dir';
import { Run, RunResult } from './run-command';

export type Git = (dir: string, args: string[], timeoutMs?: number) => Promise<RunResult>;

/**
 * git for scripts: it never asks for a password or a host key (a session that
 * waits for one would wait for ever), and a variable such as GIT_DIR in the
 * caller's shell cannot point it at another repository.
 */
export const gitWith =
  (run: Run): Git =>
  (dir, args, timeoutMs = 60_000) =>
    run('git', ['-C', dir, ...args], {
      timeoutMs,
      env: gitEnv(),
    });

const gitEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = envWithoutGitDiscovery();
  // Set inside a git hook: they would point at the repository of the hook.
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_PREFIX;
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
};

const firstLine = (s: string): string => s.trim().split('\n')[0] ?? '';

/** git's own words for a failure, without its `fatal: `. */
export const gitSaid = (r: RunResult): string =>
  firstLine(r.stderr).replace(/^(fatal|error): /, '') || `git ended with ${r.code}`;

export interface Worktree {
  path: string;
  /** '' at a detached HEAD. */
  branch: string;
  head: string;
  /** The repository's own checkout, the one `git worktree remove` refuses. */
  main: boolean;
  bare: boolean;
  /** Why it is locked; undefined when it is not. */
  locked?: string;
  /** Its folder is gone. */
  prunable: boolean;
}

/** `git worktree list --porcelain -z`; the main checkout is its first entry. Pure. */
export const parseWorktrees = (text: string): Worktree[] =>
  text
    .split('\0\0')
    .map((block) => block.split('\0').filter(Boolean))
    .filter((lines) => lines[0]?.startsWith('worktree '))
    .map((lines, i) => {
      const value = (key: string): string | undefined => {
        const l = lines.find((x) => x === key || x.startsWith(`${key} `));
        return l === undefined ? undefined : l.slice(key.length + 1);
      };
      const locked = value('locked');
      return {
        path: lines[0].slice('worktree '.length),
        branch: (value('branch') ?? '').replace(/^refs\/heads\//, ''),
        head: value('HEAD') ?? '',
        main: i === 0,
        bare: value('bare') !== undefined,
        ...(locked === undefined ? {} : { locked }),
        prunable: value('prunable') !== undefined,
      };
    });

export interface Repo {
  /** The checkout the folder is in. */
  top: string;
  /** The main checkout; `top` when the repository has none (a bare one). */
  main: string;
  worktrees: Worktree[];
}

/** The repository `dir` is in, or null when it is in none. */
export const repoOf = async (git: Git, dir: string): Promise<Repo | null> => {
  // Side by side, here and below: on a busy Mac a process takes a second to start.
  const [top, list] = await Promise.all([
    git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel']),
    git(dir, ['worktree', 'list', '--porcelain', '-z']),
  ]);
  if (top.code !== 0) return null;
  const here = top.stdout.replace(/\n$/, '');
  if (list.code !== 0) throw new Error(`git worktree list: ${gitSaid(list)}`);
  const worktrees = parseWorktrees(list.stdout);
  const main = worktrees.find((w) => w.main && !w.bare);
  // A submodule's first entry is its git folder, not the checkout.
  const isCheckout = main && fs.existsSync(path.join(main.path, '.git'));
  return { top: here, main: isCheckout ? main.path : here, worktrees };
};

/** `origin`, else the only remote there is; '' when that is not clear. */
export const remoteOf = async (git: Git, dir: string): Promise<string> => {
  const names = (await git(dir, ['remote'])).stdout.split('\n').filter(Boolean);
  return names.includes('origin') ? 'origin' : names.length === 1 ? names[0] : '';
};

/** The default branch of `remote` as this clone knows it, without the remote's name; '' when unknown. */
export const defaultBranch = async (git: Git, dir: string, remote: string): Promise<string> => {
  const head = await git(dir, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]);
  if (head.code === 0) return firstLine(head.stdout).slice(remote.length + 1);
  for (const name of ['main', 'master']) {
    const r = await git(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${name}`]);
    if (r.code === 0) return name;
  }
  return '';
};

/** Fetch one branch; what git said when it failed, else null. */
export const fetchBranch = async (
  git: Git,
  dir: string,
  remote: string,
  branch: string,
): Promise<string | null> => {
  const r = await git(dir, ['fetch', '--quiet', '--no-tags', remote, branch], 60_000);
  return r.code === 0 ? null : gitSaid(r);
};

/** The commit a name stands for, or null. */
export const commitOf = async (git: Git, dir: string, ref: string): Promise<string | null> => {
  const r = await git(dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  return r.code === 0 ? firstLine(r.stdout) : null;
};

export const branchExists = async (git: Git, dir: string, branch: string): Promise<boolean> =>
  (await git(dir, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0;

export const isBranchName = async (git: Git, dir: string, branch: string): Promise<boolean> =>
  !branch.startsWith('-') &&
  (await git(dir, ['check-ref-format', `refs/heads/${branch}`])).code === 0;

/** A file as it is in a commit; null when it is not there. */
export const fileAt = async (
  git: Git,
  dir: string,
  commit: string,
  file: string,
): Promise<string | null> => {
  const r = await git(dir, ['show', `${commit}:${file}`]);
  return r.code === 0 ? r.stdout : null;
};

/** What lies at the top of a commit; every git call is a process, so one question for all names. */
export const rootFiles = async (git: Git, dir: string, commit: string): Promise<Set<string>> =>
  new Set(paths(await git(dir, ['ls-tree', '-z', '--name-only', '--full-tree', commit])));

/** NUL-separated paths as a list. */
const paths = (r: RunResult): string[] => r.stdout.split('\0').filter(Boolean);

/** What git ignores in a checkout; a folder it ignores as a whole is one entry that ends in `/`. */
export const ignoredIn = async (git: Git, dir: string): Promise<string[] | null> => {
  const r = await git(dir, ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory']);
  return r.code === 0 ? paths(r) : null;
};

/**
 * The files `.worktreeinclude` names, by Claude Code's own convention: its
 * patterns are written as in .gitignore, and only a file that git ignores
 * counts (a tracked one is in the new worktree already).
 */
export const includedFiles = async (git: Git, root: string): Promise<string[]> => {
  const rules = path.join(root, '.worktreeinclude');
  if (!fs.existsSync(rules)) return [];
  const list = (which: string) =>
    git(root, ['ls-files', '-z', '-o', '-i', which, '--', '.', ':(exclude,glob)**/node_modules/**']);
  const [named, ignored] = await Promise.all([
    list(`--exclude-from=${rules}`),
    list('--exclude-standard'),
  ]);
  if (named.code !== 0 || ignored.code !== 0) {
    throw new Error(`.worktreeinclude: ${gitSaid(named.code !== 0 ? named : ignored)}`);
  }
  const alsoIgnored = new Set(paths(ignored));
  return paths(named).filter((f) => alsoIgnored.has(f));
};

export const addWorktree = async (
  git: Git,
  repo: string,
  at: { path: string; branch: string; commit: string },
): Promise<void> => {
  const r = await git(
    repo,
    // --no-track: a plain `git push` must not aim at the branch it came from.
    ['worktree', 'add', '--no-track', '-b', at.branch, '--', at.path, at.commit],
    1_800_000,
  );
  if (r.code !== 0) {
    const said = r.stderr.split('\n').find((l) => /^(fatal|error): /.test(l));
    throw new Error(`git worktree add: ${(said ?? gitSaid(r)).replace(/^(fatal|error): /, '')}`);
  }
};

/** Never with `--force` unless the caller has the user's yes: git refuses then what `leftIn` missed. */
export const removeWorktree = async (
  git: Git,
  repo: string,
  at: string,
  force: boolean,
): Promise<void> => {
  const r = await git(
    repo,
    ['worktree', 'remove', ...(force ? ['--force'] : []), '--', at],
    1_800_000,
  );
  if (r.code !== 0) throw new Error(`git worktree remove: ${gitSaid(r)}`);
};

// ---------------------------------------------------------------------------
// What is left in a worktree
// ---------------------------------------------------------------------------

export interface Left {
  head: string;
  /** '' at a detached HEAD. */
  branch: string;
  /** Tracked files with changes. */
  changed: string[];
  /** New files, each by itself. */
  untracked: string[];
  /** Ignored files that no command makes again: `git worktree remove` deletes them without a word. */
  ignored: string[];
  /** Commits that no remote has, as far as this clone knows. */
  unpushed: number;
  /**
   * An untracked `node_modules` that is only a link to another folder (the
   * rule `node_modules/` does not cover a link). Nothing is lost with it, but
   * git will not remove a worktree that has one.
   */
  links: string[];
}

/**
 * Folders and files a tool makes again. Only for what git ignores: a tracked
 * `build/` never gets here. Whatever is not in this list is named to the user.
 */
const MADE_AGAIN = new Set([
  '.DS_Store', 'node_modules', 'dist', 'build', 'out', 'target', 'coverage',
  '__pycache__', '.venv', 'venv', '.pytest_cache', '.mypy_cache', '.ruff_cache',
  '.next', '.nuxt', '.svelte-kit', '.output', '.turbo', '.cache', '.parcel-cache', '.vite',
  '.webpack', '.nyc_output', '.gradle', '.eslintcache', '.stylelintcache', '.yarn-integrity',
]);

/**
 * Does a tool make this ignored path again? `own`: what the user says so of,
 * paths from the top of the repository (`git config --add codev.madeagain
 * cli-dist/`). Pure.
 */
export const isMadeAgain = (p: string, own: string[] = []): boolean => {
  const parts = p.split('/').filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  return (
    parts.some((x) => MADE_AGAIN.has(x)) ||
    /\.(tsbuildinfo|pyc)$/.test(last) ||
    own.some((o) => p === o || (o.endsWith('/') && p.startsWith(o)))
  );
};

/** A file's content as a short string; null for one that is not there or too big to be worth it. */
export const hashOf = (file: string): string | null => {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) return `link:${fs.readlinkSync(file)}`;
    if (!st.isFile() || st.size > 64 * 1024 * 1024) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
};

/**
 * What would be gone with this worktree, or nobody else has. `copied`: the
 * files `start` put there with their hashes; one that has not changed since is
 * no loss, and neither is one that the main checkout has just the same.
 * Throws when git cannot say: "nothing left" must never be a guess.
 */
export const leftIn = async (
  git: Git,
  dir: string,
  main: string,
  copied: Record<string, string> = {},
): Promise<Left> => {
  const [status, ignored, unpushed, own] = await Promise.all([
    git(
      dir,
      ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=none'],
      300_000,
    ),
    ignoredIn(git, dir),
    git(dir, ['rev-list', '--count', 'HEAD', '--not', '--remotes']),
    git(dir, ['config', '-z', '--get-all', 'codev.madeagain']),
  ]);
  if (status.code !== 0) throw new Error(`git status in ${dir}: ${gitSaid(status)}`);
  const left: Left = { head: '', branch: '', changed: [], untracked: [], ignored: [], unpushed: 0, links: [] };
  const items = status.stdout.split('\0');
  for (let i = 0; i < items.length; i++) {
    const l = items[i];
    if (l.startsWith('# branch.oid ')) left.head = l.slice(13);
    else if (l.startsWith('# branch.head ')) left.branch = l.slice(14) === '(detached)' ? '' : l.slice(14);
    else if (l.startsWith('? ')) {
      const f = l.slice(2);
      const isLink = path.basename(f) === 'node_modules' && hashOf(path.join(dir, f))?.startsWith('link:');
      (isLink ? left.links : left.untracked).push(f);
    }
    else if (l.startsWith('1 ')) left.changed.push(l.split(' ').slice(8).join(' '));
    else if (l.startsWith('u ')) left.changed.push(l.split(' ').slice(10).join(' '));
    else if (l.startsWith('2 ')) {
      left.changed.push(l.split(' ').slice(9).join(' '));
      i++; // the old name follows as an item of its own
    }
  }
  if (ignored === null) throw new Error(`git ls-files in ${dir} failed`);
  const again = paths(own);
  // git names a folder and then folders in it: the first says it all.
  const inListed = (p: string) => ignored.some((x) => x !== p && x.endsWith('/') && p.startsWith(x));
  left.ignored = ignored.filter((p) => {
    if (inListed(p) || isMadeAgain(p, again)) return false;
    if (p.endsWith('/')) return true;
    const now = hashOf(path.join(dir, p));
    return now === null || (now !== copied[p] && now !== hashOf(path.join(main, p)));
  });
  // A repository without a commit yet has nothing to count.
  if (/^[0-9a-f]{40,64}$/.test(left.head)) {
    if (unpushed.code !== 0) throw new Error(`git rev-list in ${dir}: ${gitSaid(unpushed)}`);
    left.unpushed = Number(firstLine(unpushed.stdout));
  }
  return left;
};
