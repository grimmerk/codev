import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  anchorMemoryDir,
  memoryProjectRoot,
  memorySettingsJson,
  memoryShellHelper,
  memorySlug,
  repositoryRootByFiles,
} from './memory-dir';

const ANCHOR = '/Users/probe/.claude';

let base: string;
let repo: string;
let subdir: string;
let worktree: string;
let plain: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

beforeAll(() => {
  // realpath: macOS tmpdirs are symlinked, and git reports the resolved path
  // while `path.resolve` does not — a test artefact, not a product rule.
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'memdir-')));
  repo = path.join(base, 'repo');
  subdir = path.join(repo, 'src', 'deep');
  worktree = path.join(base, 'repo-wt');
  plain = path.join(base, 'not-a-repo');
  fs.mkdirSync(subdir, { recursive: true });
  fs.mkdirSync(plain, { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'probe@example.com');
  git(repo, 'config', 'user.name', 'probe');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'root');
  git(repo, 'worktree', 'add', '-q', '--detach', worktree);
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

describe('memorySlug', () => {
  it('replaces every non-alphanumeric byte and keeps case', () => {
    expect(memorySlug('/Users/g/git/codev')).toBe('-Users-g-git-codev');
    // A path that already contains a dash-heavy segment doubles up, exactly as
    // Claude Code's own directories do.
    expect(memorySlug('/private/tmp/-Users-g/x')).toBe(
      '-private-tmp--Users-g-x',
    );
  });
});

describe('memoryProjectRoot', () => {
  it('is the repository root from the root, a subdirectory, or a worktree', () => {
    expect(memoryProjectRoot(repo)).toBe(repo);
    expect(memoryProjectRoot(subdir)).toBe(repo);
    // The case the whole feature rests on: a linked worktree keys on the MAIN
    // repository, so both share one memory.
    expect(memoryProjectRoot(worktree)).toBe(repo);
  });

  it('falls back to the directory itself outside a repository', () => {
    expect(memoryProjectRoot(plain)).toBe(plain);
  });

  it('needs no git for it: one that hangs or is broken moves no memory and holds up no launch', () => {
    const bin = path.join(base, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'git'), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
    const saved = process.env.PATH;
    process.env.PATH = bin;
    try {
      expect([subdir, worktree, plain].map(memoryProjectRoot)).toEqual([repo, repo, plain]);
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe('repositoryRootByFiles: what git says, without git', () => {
  /** Git's own word, not `memoryProjectRoot`'s, which goes by the files. */
  const gitRoot = (cwd: string) => path.dirname(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());

  it('in a repository, its folders, a linked worktree, a submodule, a repository with its git dir elsewhere', () => {
    const inWorktree = path.join(worktree, 'src');
    fs.mkdirSync(inWorktree, { recursive: true });
    const outer = path.join(base, 'outer');
    fs.mkdirSync(outer);
    git(outer, 'init', '-q');
    git(outer, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repo, 'inner');
    const apart = path.join(base, 'apart');
    fs.mkdirSync(apart);
    git(apart, 'init', '-q', `--separate-git-dir=${path.join(base, 'elsewhere.git')}`);
    const link = path.join(base, 'link-to-sub');
    fs.symlinkSync(subdir, link);
    for (const cwd of [repo, subdir, worktree, inWorktree, outer, path.join(outer, 'inner'), apart, link]) {
      expect(repositoryRootByFiles(cwd), `cwd=${cwd}`).toBe(gitRoot(cwd));
    }
  }, 60_000); // some twenty runs of git, slow on a busy Mac

  it('none outside a repository', () => {
    const nested = path.join(plain, 'a', 'b');
    fs.mkdirSync(nested, { recursive: true });
    expect([plain, nested].map(repositoryRootByFiles)).toEqual([null, null]);
  });

  it('claims nothing where only git can tell: never the repository around it', () => {
    const bare = path.join(base, 'bare.git');
    fs.mkdirSync(bare);
    git(bare, 'init', '-q', '--bare');
    // Below a real repository, so that a wrong step up would find one.
    const odd = (name: string, make: (dotGit: string) => void) => {
      const dir = path.join(repo, name);
      fs.mkdirSync(dir);
      make(path.join(dir, '.git'));
      return dir;
    };
    const cases = [
      bare,
      path.join(bare, 'refs'),
      path.join(repo, '.git'),
      odd('junk', (g) => fs.writeFileSync(g, 'junk')),
      odd('missing', (g) => fs.writeFileSync(g, 'gitdir: /nowhere/at/all\n')),
      odd('empty', (g) => fs.mkdirSync(g)),
      odd('linked', (g) => fs.symlinkSync(path.join(base, 'bare.git'), g)),
    ];
    for (const cwd of cases) expect(repositoryRootByFiles(cwd), `cwd=${cwd}`).toBeUndefined();
  }, 30_000);

  it('does not wait for a named pipe', () => {
    const pipes = path.join(repo, 'pipes');
    fs.mkdirSync(path.join(pipes, 'objects'), { recursive: true });
    execFileSync('mkfifo', [path.join(pipes, 'HEAD')]);
    expect(repositoryRootByFiles(pipes)).toBe(repo);
  });
});

describe('the shell helper agrees with the TypeScript rule', () => {
  // One rule, two implementations (TypeScript for CodeV's own launches, shell
  // for the generated accounts.sh dispatcher). Pin them together or they drift.
  const runHelper = (cwd: string): string => {
    const script = path.join(base, 'helper.sh');
    fs.writeFileSync(
      script,
      `${memoryShellHelper(ANCHOR)}\n_codev_memory_settings\n`,
    );
    return execFileSync('zsh', [script], {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  };

  it('produces the same payload for a repo, a subdirectory, a worktree and a plain directory', () => {
    for (const cwd of [repo, subdir, worktree, plain]) {
      expect(runHelper(cwd), `cwd=${cwd}`).toBe(
        memorySettingsJson(anchorMemoryDir(ANCHOR, cwd)),
      );
    }
  });

  it('agrees on newline, trailing-newline, BMP and astral paths', () => {
    // The shell side's failure modes. The astral one is why the helper
    // normalises with perl rather than sed: Claude Code counts UTF-16 code
    // units, so a surrogate pair becomes TWO dashes (measured against a real
    // session run in such a directory), and sed would emit one. The TRAILING
    // newline is why `pwd -P` runs behind an `x` sentinel: `$(…)` strips every
    // trailing newline and `process.cwd()` does not.
    for (const name of [
      'line\nbreak',
      'trailing-newline\n',
      'ünïcøde',
      'emoji-\u{1F600}-dir',
    ]) {
      const dir = path.join(base, name);
      fs.mkdirSync(dir, { recursive: true });
      expect(runHelper(dir), `cwd=${JSON.stringify(name)}`).toBe(
        memorySettingsJson(anchorMemoryDir(ANCHOR, dir)),
      );
    }
  });

  it('uses the physical path when a directory is reached through a symlink', () => {
    // `cd` through a symlink leaves $PWD logical, and Claude Code files the
    // session under the physical path — measured against a real session whose
    // shell sat in /tmp. `zsh -c 'cd …'` reproduces the logical $PWD that
    // execFileSync's own cwd option cannot.
    const real = path.join(base, 'real-dir');
    const link = path.join(base, 'link-to-dir');
    fs.mkdirSync(real, { recursive: true });
    fs.symlinkSync(real, link);
    const script = path.join(base, 'helper-link.sh');
    fs.writeFileSync(
      script,
      `${memoryShellHelper(ANCHOR)}\ncd ${JSON.stringify(link)}\n_codev_memory_settings\n`,
    );
    const out = execFileSync('zsh', [script], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    expect(out).toBe(memorySettingsJson(anchorMemoryDir(ANCHOR, real)));
    expect(JSON.parse(out).autoMemoryDirectory).toContain(memorySlug(real));
    // And the TypeScript side resolves the link the same way.
    expect(memoryProjectRoot(link)).toBe(real);
  });

  it('ignores inherited git discovery variables', () => {
    // A launching shell exporting GIT_DIR must not key the memory to another
    // repository — and the fix must UNSET it, since an empty GIT_DIR makes
    // git fail outright and silently sends both sides to the $PWD fallback.
    const poisoned = {
      ...process.env,
      GIT_DIR: path.join(base, 'nowhere', '.git'),
      GIT_CEILING_DIRECTORIES: base,
    };
    const script = path.join(base, 'helper-env.sh');
    fs.writeFileSync(
      script,
      `${memoryShellHelper(ANCHOR)}\n_codev_memory_settings\n`,
    );
    const out = execFileSync('zsh', [script], {
      cwd: subdir,
      encoding: 'utf-8',
      env: poisoned,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    expect(out).toBe(memorySettingsJson(anchorMemoryDir(ANCHOR, subdir)));
    expect(JSON.parse(out).autoMemoryDirectory).toContain(memorySlug(repo));
  });

  it('emits valid JSON naming a directory under the anchor account', () => {
    const parsed = JSON.parse(runHelper(repo));
    expect(parsed.autoMemoryDirectory).toBe(
      `${ANCHOR}/projects/${memorySlug(repo)}/memory`,
    );
  });
});
