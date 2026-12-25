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
  (run: Run, opts: { mayFetch?: boolean } = {}): Git =>
  (dir, args, timeoutMs = 60_000) =>
    // fsmonitor can name a program of the repository's settings: not for a look.
    run('git', ['-C', dir, '-c', 'core.fsmonitor=false', ...args], {
      timeoutMs,
      env: gitEnv(opts.mayFetch === true),
    });

const gitEnv = (mayFetch: boolean): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = envWithoutGitDiscovery();
  // Set inside a git hook: they would point at the repository of the hook.
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_PREFIX;
  // In a partial clone even `git show` fetches what is missing: not for a look.
  if (!mayFetch) env.GIT_NO_LAZY_FETCH = '1';
  // Its words are read in one place (repoOf): they must be the English ones.
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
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
  /**
   * What Claude Code keeps the trust of its linked worktrees under: the main
   * checkout, or without one (a bare repository, a submodule) the common git
   * folder. Measured with 2.1.358.
   */
  shared: string;
  /** Is `top` a linked worktree itself? */
  linked: boolean;
  worktrees: Worktree[];
}

/**
 * The repository `dir` is in, or null when it is in none. Any other failure
 * throws: "git could not say" must not read as "there is no worktree here".
 */
export const repoOf = async (git: Git, dir: string): Promise<Repo | null> => {
  // Side by side, here and below: on a busy Mac a process takes a second to start.
  const [top, list] = await Promise.all([
    git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--absolute-git-dir', '--show-toplevel']),
    git(dir, ['worktree', 'list', '--porcelain', '-z']),
  ]);
  if (top.code !== 0) {
    if (/not a git repository/i.test(top.stderr)) return null;
    throw new Error(`git in ${dir}: ${gitSaid(top)}`);
  }
  const [common, own, ...rest] = top.stdout.replace(/\n$/, '').split('\n');
  const here = rest.join('\n');
  if (list.code !== 0) throw new Error(`git worktree list: ${gitSaid(list)}`);
  const worktrees = parseWorktrees(list.stdout);
  const main = worktrees.find((w) => w.main && !w.bare);
  // A submodule's first entry is its git folder, not the checkout.
  const isCheckout = main && fs.existsSync(path.join(main.path, '.git'));
  return {
    top: here,
    main: isCheckout ? main.path : here,
    shared: path.basename(common) === '.git' ? path.dirname(common) : common,
    linked: common !== own,
    worktrees,
  };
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
  // `a:b` would write another branch, and `--upload-pack=…` run a program.
  if (!(await isBranchName(git, dir, branch))) return `"${branch}" is no name of a branch`;
  const r = await git(dir, ['fetch', '--quiet', '--no-tags', '--', remote, `refs/heads/${branch}`], 60_000);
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

/** A file as it is in a commit that has it (`rootFiles`). */
export const fileAt = async (git: Git, dir: string, commit: string, file: string): Promise<string> => {
  const r = await git(dir, ['show', `${commit}:${file}`]);
  if (r.code !== 0) throw new Error(`git show ${file}: ${gitSaid(r)}`);
  return r.stdout;
};

/** What lies at the top of a commit; every git call is a process, so one question for all names. */
export const rootFiles = async (git: Git, dir: string, commit: string): Promise<Set<string>> => {
  const r = await git(dir, ['ls-tree', '-z', '--name-only', '--full-tree', commit]);
  if (r.code !== 0) throw new Error(`git ls-tree: ${gitSaid(r)}`);
  return new Set(paths(r));
};

/** Which of these files a commit has. */
export const filesAt = async (git: Git, dir: string, commit: string, files: string[]): Promise<string[]> =>
  paths(await git(dir, ['ls-tree', '-z', '--name-only', '--full-tree', commit, '--', ...files]));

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

/**
 * Make a worktree on a new branch, or leave nothing behind and throw.
 *
 * It is made with a lock whose reason only this call knows. When git fails
 * half way (a post-checkout hook), that lock is the proof that the folder is
 * ours to remove: another call, or a person, may have made one with the same
 * name since we looked.
 */
export const addWorktree = async (
  git: Git,
  repo: string,
  at: { path: string; branch: string; commit: string },
): Promise<void> => {
  const mine = `codev-${crypto.randomUUID()}`;
  const r = await git(
    repo,
    // --no-track: a plain `git push` must not aim at the branch it came from.
    ['worktree', 'add', '--lock', '--reason', mine, '--no-track', '-b', at.branch, '--', at.path, at.commit],
    1_800_000,
  );
  if (r.code === 0) {
    await git(repo, ['worktree', 'unlock', at.path]);
    return;
  }
  const said = r.stderr.split('\n').find((l) => /^(fatal|error): /.test(l));
  const why = `git worktree add: ${(said ?? gitSaid(r)).replace(/^(fatal|error): /, '')}`;
  const ours = (await repoOf(git, repo))?.worktrees.some((w) => w.path === at.path && w.locked === mine);
  if (ours) {
    await git(repo, ['worktree', 'unlock', at.path]);
    await removeWorktree(git, repo, at.path, true);
  }
  // git makes the branch first, so it can be there without a worktree; but not
  // when the branch itself is what was there before.
  if (ours || !/branch named .* already exists/.test(r.stderr)) await dropBranch(git, repo, at);
  throw new Error(why);
};

/**
 * Take back a branch that was just made: not when a worktree has it checked
 * out, and only while it is at the commit it was made from (git compares and
 * deletes in one step).
 */
export const dropBranch = async (
  git: Git,
  repo: string,
  at: { branch: string; commit: string },
): Promise<void> => {
  if ((await repoOf(git, repo))?.worktrees.some((w) => w.branch === at.branch)) return;
  await git(repo, ['update-ref', '--no-deref', '-d', `refs/heads/${at.branch}`, at.commit]);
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
  /** A rebase, merge or the like that is not finished: git keeps part of it (an autostash) with the worktree. */
  inProgress: string[];
  /** git's own lines for the changed files, with the object ids: staging a part of a file changes nothing else. */
  entries: string[];
  /**
   * Repositories of their own inside it: submodules, and what somebody cloned
   * or began in a tracked folder. git says nothing of what is in them, and a
   * submodule keeps its commits in the worktree's own git folder.
   */
  repositories: string[];
  /** Commits that only the worktree's own log of HEAD still names: it is deleted with the worktree. */
  onlyInLog: string[];
}

/**
 * Folders and files a tool makes again. Only for what git ignores, and only
 * when the entry itself is one: an ignored `.env` inside a tracked `build/` is
 * somebody's file. Whatever is not in this list is named to the user.
 */
const MADE_AGAIN_FILES = new Set(['.DS_Store', '.eslintcache', '.stylelintcache']);
const MADE_AGAIN = new Set([
  'node_modules', 'dist', 'build', 'out', 'target', 'coverage',
  '__pycache__', '.venv', 'venv', '.pytest_cache', '.mypy_cache', '.ruff_cache',
  '.next', '.nuxt', '.svelte-kit', '.output', '.turbo', '.cache', '.parcel-cache', '.vite',
  '.webpack', '.nyc_output', '.gradle',
]);

/**
 * Does a tool make this ignored path again? `own`: what the user says so of,
 * paths from the top of the repository (`git config --add codev.madeagain
 * cli-dist/`). Pure.
 */
export const isMadeAgain = (p: string, own: string[] = []): boolean => {
  const last = path.basename(p);
  return (
    (p.endsWith('/') ? MADE_AGAIN.has(last) : MADE_AGAIN_FILES.has(last) || /\.(tsbuildinfo|pyc)$/.test(last)) ||
    own.some((o) => p === o || (o.endsWith('/') && p.startsWith(o)))
  );
};

/** A file's content as a short string; null for one that is not there or too big to be worth it. */
export const hashOf = (file: string): string | null => {
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) return `link:${fs.readlinkSync(file)}`;
    if (!st.isFile() || st.size > 64 * 1024 * 1024) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(file, 'latin1'), 'latin1').digest('hex');
  } catch {
    return null;
  }
};

/** The new commits a log of git names. */
const loggedIn = (file: string): string[] =>
  fs
    .readFileSync(file, 'utf-8')
    .split('\n')
    .map((l) => l.split(' ')[1] ?? '')
    .filter((c) => /^[0-9a-f]{40,64}$/.test(c));

/**
 * Commits made at a detached HEAD and left again, or on a branch that was
 * deleted: no branch, tag or remote leads to them. What a branch's own log has
 * is not meant (every rebase leaves such commits, and that log stays).
 */
const onlyInLog = async (git: Git, dir: string, ownDir: string): Promise<string[]> => {
  const log = path.join(ownDir, 'logs', 'HEAD');
  if (!fs.existsSync(log)) return [];
  const common = path.resolve(ownDir, fs.readFileSync(path.join(ownDir, 'commondir'), 'utf-8').trim());
  const heads = path.join(common, 'logs', 'refs', 'heads');
  const kept = new Set(
    fs.existsSync(heads) ? filesIn(heads, '.').flatMap((f) => loggedIn(path.join(heads, f))) : [],
  );
  const alone = [...new Set(loggedIn(log))].filter((c) => !kept.has(c));
  const lost = new Set<string>();
  // In parts: a command line has an end.
  for (let i = 0; i < alone.length; i += 4000) {
    const r = await git(dir, ['rev-list', '--ignore-missing', ...alone.slice(i, i + 4000), '--not', '--all']);
    if (r.code !== 0) throw new Error(`git rev-list in ${dir}: ${gitSaid(r)}`);
    for (const c of r.stdout.split('\n')) if (c) lost.add(c);
  }
  return [...lost];
};

/** What the user says a build makes again, for this repository or for all. */
export const madeAgainIn = async (git: Git, dir: string): Promise<string[]> =>
  paths(await git(dir, ['config', '-z', '--get-all', 'codev.madeagain']));

/** A linked worktree's own git folder: its `.git` is a file that names it. */
const gitDirOf = (dir: string): string => {
  const m = /^gitdir: (.+)$/m.exec(fs.readFileSync(path.join(dir, '.git'), 'utf-8'));
  if (!m) throw new Error(`${path.join(dir, '.git')} names no git folder`);
  return path.resolve(dir, m[1]);
};

/** What git leaves in a worktree's own folder while something is half done. */
const UNFINISHED: [string, string][] = [
  ['rebase-merge', 'a rebase'],
  ['rebase-apply', 'a rebase'],
  ['MERGE_HEAD', 'a merge'],
  ['CHERRY_PICK_HEAD', 'a cherry-pick'],
  ['REVERT_HEAD', 'a revert'],
  ['BISECT_LOG', 'a bisect'],
];

/**
 * Is a repository of its own in a build folder, or one level below? A clone of
 * the published pages often lives in `dist/`: no build makes its commits again.
 */
const hasRepository = (dir: string, p: string): boolean => {
  if (!p.endsWith('/') || path.basename(p) === 'node_modules') return false;
  const at = path.join(dir, p);
  const has = (d: string) =>
    fs.existsSync(path.join(d, '.git')) ||
    ['HEAD', 'objects', 'refs'].every((f) => fs.existsSync(path.join(d, f))); // a bare one
  const below = (d: string) =>
    fs.existsSync(d) &&
    fs.readdirSync(d, { withFileTypes: true }).some((e) => e.isDirectory() && has(path.join(d, e.name)));
  // `pip install -e git+…` clones into `<venv>/src/<package>`, and people edit there.
  return has(at) || below(at) || below(path.join(at, 'src'));
};

/** Also a link that leads nowhere. */
const isThere = (p: string): boolean => {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/** The files under a folder, relative to `dir`; links are not followed. */
const filesIn = (dir: string, folder: string): string[] =>
  fs.readdirSync(path.join(dir, folder), { withFileTypes: true }).flatMap((e) => {
    const p = path.join(folder, e.name);
    return e.isDirectory() ? filesIn(dir, p) : [p];
  });

/**
 * What would be gone with this worktree, or nobody else has. `copied`: the
 * files `start` put there with their hashes; one that has not changed since is
 * no loss, and neither is one that the main checkout has just the same.
 * `madeAgain`: see `madeAgainIn`, the same for every worktree of a repository.
 * Throws when git cannot say: "nothing left" must never be a guess.
 */
export const leftIn = async (
  git: Git,
  dir: string,
  main: string,
  copied: Record<string, string> = {},
  madeAgain: string[] = [],
): Promise<Left> => {
  const [status, unpushed, hidden] = await Promise.all([
    git(
      dir,
      // `matching`: a folder that a rule names is one entry, not its thousands of files.
      ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none'],
      300_000,
    ),
    git(dir, ['rev-list', '--count', 'HEAD', '--not', '--remotes']),
    git(dir, ['ls-files', '-v', '-s', '-z']),
  ]);
  if (status.code !== 0) throw new Error(`git status in ${dir}: ${gitSaid(status)}`);
  const left: Left = { head: '', branch: '', changed: [], untracked: [], ignored: [], unpushed: 0, links: [], inProgress: [], entries: [], repositories: [], onlyInLog: [] };
  const ignored: string[] = [];
  const items = status.stdout.split('\0');
  for (let i = 0; i < items.length; i++) {
    const l = items[i];
    if (/^[12u] /.test(l)) left.entries.push(l);
    if (l.startsWith('# branch.oid ')) left.head = l.slice(13);
    else if (l.startsWith('# branch.head ')) left.branch = l.slice(14) === '(detached)' ? '' : l.slice(14);
    else if (l.startsWith('? ')) {
      const f = l.slice(2);
      const isLink = path.basename(f) === 'node_modules' && hashOf(path.join(dir, f))?.startsWith('link:');
      (isLink ? left.links : left.untracked).push(f);
    }
    else if (l.startsWith('! ')) ignored.push(l.slice(2));
    else if (l.startsWith('1 ')) left.changed.push(l.split(' ').slice(8).join(' '));
    else if (l.startsWith('u ')) left.changed.push(l.split(' ').slice(10).join(' '));
    else if (l.startsWith('2 ')) {
      left.changed.push(l.split(' ').slice(9).join(' '));
      i++; // the old name follows as an item of its own
    }
  }
  if (hidden.code !== 0) throw new Error(`git ls-files in ${dir}: ${gitSaid(hidden)}`);
  // `git update-index --skip-worktree` or `--assume-unchanged`: git no longer
  // looks at such a file, and says nothing when it was changed.
  const folders = new Set<string>();
  const inside = new Set<string>();
  const isFilled = (p: string) => {
    try {
      return fs.readdirSync(path.join(dir, p)).length > 0;
    } catch {
      return false; // not checked out
    }
  };
  for (const l of paths(hidden)) {
    const tab = l.indexOf('\t'); // `H 100644 <object> 0<tab>path`
    const p = l.slice(tab + 1);
    if (/^[a-zS] /.test(l) && isThere(path.join(dir, p))) left.changed.push(p);
    // A submodule, or a repository that was added like one. Its folder can be
    // unfilled and still hold files: git shows them nowhere.
    if (l.slice(2, 8) === '160000' && isFilled(p)) inside.add(p);
    for (let d = path.posix.dirname(p); d !== '.' && !folders.has(d); d = path.posix.dirname(d)) folders.add(d);
  }
  for (const d of folders) if (fs.existsSync(path.join(dir, d, '.git'))) inside.add(d);
  const ownDir = gitDirOf(dir);
  left.inProgress = UNFINISHED.filter(([f]) => fs.existsSync(path.join(ownDir, f))).map(([, what]) => what);
  // Submodules that were filled once: their commits stay here after a deinit.
  if (isFilled(path.relative(dir, path.join(ownDir, 'modules')))) inside.add(path.join(ownDir, 'modules'));
  left.repositories = [...inside];
  left.onlyInLog = await onlyInLog(git, dir, ownDir);
  // git names a folder and then folders in it: the first says it all.
  const inListed = (p: string) => ignored.some((x) => x !== p && x.endsWith('/') && p.startsWith(x));
  // With a bare repository there is no main checkout, and `main` is this very
  // worktree: compared with itself nothing would ever be a loss.
  const other = fs.realpathSync(main) === fs.realpathSync(dir) ? null : main;
  const isLoss = (p: string): boolean => {
    const now = hashOf(path.join(dir, p));
    const there = other ? hashOf(path.join(other, p)) : null;
    // As it was copied is enough only while the main checkout still has one:
    // else this may be the last copy.
    return now === null || there === null || (now !== there && now !== copied[p]);
  };
  left.ignored = ignored
    .filter((p) => !inListed(p) && (!isMadeAgain(p, madeAgain) || hasRepository(dir, p)))
    .flatMap((p) => {
      if (!p.endsWith('/')) return isLoss(p) ? [p] : [];
      // A whole folder, unless files of it were copied here: then by file.
      return Object.keys(copied).some((c) => c.startsWith(p)) ? filesIn(dir, p).filter(isLoss) : [p];
    });
  // A repository without a commit yet has nothing to count.
  if (/^[0-9a-f]{40,64}$/.test(left.head)) {
    if (unpushed.code !== 0) throw new Error(`git rev-list in ${dir}: ${gitSaid(unpushed)}`);
    left.unpushed = Number(firstLine(unpushed.stdout));
  }
  return left;
};
