import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  askGitForBranch,
  branchByFiles,
  loadProjectBranches,
} from './project-branches';

// A real repository in a folder whose name holds a double quote, a command
// substitution and a backtick. Run through a shell (the form before #275),
// the quote ends the argument early and the rest would be executed; passed
// as one argument, git reads the folder as named.
const MARK = `codev-275-${process.pid}`;
const NASTY = `proj "x$(touch ${MARK}-dollar)y\`touch ${MARK}-tick\`z`;

let root: string;
let repo: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, stdio: 'ignore' });

beforeAll(() => {
  // The real path: macOS reaches its temp folder through a link.
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'codev-branches-')),
  );
  repo = path.join(root, NASTY);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'feat-literal-path');
  git(
    repo,
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'user.name=test',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init',
  );
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
  // Clean up after a failing run of the shell form, wherever it ran.
  for (const dir of [process.cwd(), root])
    for (const f of [`${MARK}-dollar`, `${MARK}-tick`])
      fs.rmSync(path.join(dir, f), { force: true });
});

describe('loadProjectBranches', () => {
  it('passes a folder with ", $(…) and a backtick to git literally', async () => {
    const res = await loadProjectBranches([repo]);
    expect(res).toEqual({ [repo]: 'feat-literal-path' });
    // Nothing in the name was run.
    for (const f of [`${MARK}-dollar`, `${MARK}-tick`])
      expect(fs.existsSync(path.join(process.cwd(), f))).toBe(false);
  });

  it('leaves out a folder that is not a repository, and a detached HEAD', async () => {
    const plain = path.join(root, 'not-a-repo');
    fs.mkdirSync(plain);
    const detached = path.join(root, 'detached');
    fs.mkdirSync(detached);
    git(detached, 'init', '-q', '-b', 'main');
    git(
      detached,
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'user.name=test',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'init',
    );
    git(detached, 'checkout', '-q', '--detach');
    const res = await loadProjectBranches([
      plain,
      path.join(root, 'missing'),
      detached,
    ]);
    expect(res).toEqual({});
  });

  /** `git` is this script for as long as `run` takes; each start is a line in the returned log. */
  const withGit = async (
    does: string,
    run: (say: (does: string) => void) => Promise<void>,
  ): Promise<string[]> => {
    const bin = fs.mkdtempSync(path.join(root, 'bin-'));
    const log = path.join(bin, 'log');
    const say = (what: string) =>
      fs.writeFileSync(
        path.join(bin, 'git'),
        `#!/bin/bash\necho "start $2" >> '${log}'\n${what}\n`,
        { mode: 0o755 },
      );
    const saved = process.env.PATH;
    process.env.PATH = bin;
    try {
      say(does);
      await run(say);
    } finally {
      process.env.PATH = saved;
    }
    return fs.existsSync(log)
      ? fs.readFileSync(log, 'utf-8').trim().split('\n')
      : [];
  };
  const commit = (dir: string) =>
    git(
      dir,
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'user.name=test',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'init',
    );

  it('says what git says, and says nothing where only git can tell', async () => {
    const shop = path.join(root, 'shop');
    fs.mkdirSync(path.join(shop, 'src', 'cart'), { recursive: true });
    git(shop, 'init', '-q', '-b', 'main');
    const unborn = path.join(root, 'unborn');
    fs.mkdirSync(unborn);
    git(unborn, 'init', '-q', '-b', 'feat/購物車');
    commit(shop);
    const tree = path.join(root, 'shop-tree');
    git(shop, 'worktree', 'add', '-q', '-b', 'fix/tree', tree);
    const bisect = path.join(root, 'shop-detached');
    git(shop, 'worktree', 'add', '-q', '--detach', bisect);
    const file = path.join(shop, 'a.txt');
    fs.writeFileSync(file, 'x');
    const said = (dir: string) => {
      try {
        return execFileSync('git', ['-C', dir, 'branch', '--show-current'], {
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
      } catch {
        return '';
      }
    };
    const dirs = [
      repo,
      shop,
      path.join(shop, 'src', 'cart'),
      unborn,
      tree,
      bisect,
      file,
      path.join(shop, 'gone'),
      root,
    ];
    for (const dir of dirs) expect(branchByFiles(dir), dir).toBe(said(dir));
    expect(dirs.map(said).filter(Boolean)).toHaveLength(5);
    const bare = path.join(root, 'bare.git');
    git(root, 'init', '-q', '--bare', '-b', 'trunk', bare);
    const reftable = path.join(root, 'reftable');
    fs.cpSync(shop, reftable, { recursive: true });
    fs.writeFileSync(
      path.join(reftable, '.git', 'HEAD'),
      'ref: refs/heads/.invalid\n',
    );
    expect([bare, reftable, '/Volumes/server/shop'].map(branchByFiles)).toEqual(
      [undefined, undefined, undefined],
    );
    expect(await loadProjectBranches([bare, shop])).toEqual({
      [bare]: 'trunk',
      [shop]: 'main',
    });
  }, 60_000);

  it('looks behind no link itself: it can lead to a server that does not answer', async () => {
    const link = path.join(root, 'link');
    fs.symlinkSync(repo, link);
    // A worktree here, of a repository behind a link.
    const main = path.join(root, 'main-repo');
    fs.mkdirSync(main);
    git(main, 'init', '-q', '-b', 'main');
    commit(main);
    const tree = path.join(root, 'tree-of-linked');
    git(main, 'worktree', 'add', '-q', '-b', 'fix/linked', tree);
    fs.symlinkSync(main, path.join(root, 'main-link'));
    const own = fs.readFileSync(path.join(tree, '.git'), 'utf-8');
    expect(branchByFiles(tree)).toBe('fix/linked');
    fs.writeFileSync(
      path.join(tree, '.git'),
      own.replace('/main-repo/', '/main-link/'),
    );
    const inside = path.join(link, 'src');
    fs.mkdirSync(inside);
    expect([link, inside, tree].map(branchByFiles)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(await loadProjectBranches([link, inside, tree])).toEqual({
      [link]: 'feat-literal-path',
      [inside]: 'feat-literal-path',
      [tree]: 'fix/linked',
    });
  }, 60_000);

  it('a git that does not end holds up nobody, and gets no second one beside it', async () => {
    // Told to end, it does not listen, as one that waits for a dead server.
    const starts = await withGit(
      'if [[ $2 = /Volumes/dead/* ]]; then trap "" TERM; for i in {1..60}; do /bin/sleep 0.1; done; else echo trunk; fi',
      async () => {
        const dead = [1, 2, 3, 4].map((n) => `/Volumes/dead/${n}`);
        const begun = Date.now();
        // Long enough for each to have started: from then on it does not listen.
        const first = dead.map((dir) => askGitForBranch(dir, 2000));
        expect(await askGitForBranch('/Volumes/well/a', 20_000)).toBe('trunk');
        expect(await Promise.all(first)).toEqual(['', '', '', '']);
        // They run for six seconds and more, and nobody has waited for that.
        expect(Date.now() - begun).toBeLessThan(5500);
        expect(await askGitForBranch(dead[0], 2000)).toBe('');
      },
    );
    expect(starts.filter((l) => l === 'start /Volumes/dead/1')).toHaveLength(1);
  }, 60_000);

  it('those that did not get their turn come first the next time', async () => {
    const dirs = Array.from({ length: 6 }, (_, n) => `/Volumes/x/${n}`);
    const starts = await withGit('/bin/sleep 0.3; echo trunk', async () => {
      await Promise.all(dirs.slice(0, 5).map((dir) => askGitForBranch(dir)));
      await loadProjectBranches(dirs);
    });
    // Four run beside each other, and it is one of them.
    expect(starts.slice(5, 9)).toContain(`start ${dirs[5]}`);
  }, 60_000);

  it('what has waited too long for its turn is not started any more', async () => {
    const dirs = Array.from({ length: 9 }, (_, n) => `/Volumes/gone/${n}`);
    const starts = await withGit('exec /bin/sleep 20', async () => {
      const answers = dirs.map((dir) => askGitForBranch(dir, 1500, 1000));
      expect(await Promise.all(answers)).toEqual(dirs.map(() => ''));
    });
    // The first four; when they were given up, the others had waited enough.
    expect(starts).toHaveLength(4);
  }, 60_000);

  it('starts no git for a repository, however often the window gets the focus, and sees a switch of the branch', async () => {
    const dirs = Array.from({ length: 30 }, (_, n) =>
      path.join(root, `many-${n}`),
    );
    for (const dir of dirs) fs.cpSync(repo, dir, { recursive: true });
    const starts = await withGit('echo wrong', async () => {
      for (let focus = 0; focus < 3; focus++)
        expect(Object.values(await loadProjectBranches(dirs))).toEqual(
          dirs.map(() => 'feat-literal-path'),
        );
      fs.writeFileSync(
        path.join(dirs[7], '.git', 'HEAD'),
        'ref: refs/heads/feat-cart\n',
      );
      expect((await loadProjectBranches(dirs))[dirs[7]]).toBe('feat-cart');
    });
    expect(starts).toEqual([]);
  });

  it('where it must ask git: a few at a time, and one for a folder however often it is asked', async () => {
    const bares = Array.from({ length: 12 }, (_, n) =>
      path.join(root, `bare-${n}`),
    );
    git(root, 'init', '-q', '--bare', '-b', 'trunk', bares[0]);
    for (const dir of bares.slice(1))
      fs.cpSync(bares[0], dir, { recursive: true });
    // It says when it ends, too: just before its place is free.
    const lines = await withGit(
      '/bin/sleep 0.1; echo trunk; echo end >> "${0%/*}/log"',
      async () => {
        for (const round of [
          loadProjectBranches(bares),
          loadProjectBranches(bares),
          loadProjectBranches(bares),
        ]) {
          expect(Object.values(await round)).toEqual(bares.map(() => 'trunk'));
        }
      },
    );
    expect(lines.filter((l) => l !== 'end')).toHaveLength(12);
    let most = 0;
    lines.reduce((n, l) => {
      const now = n + (l === 'end' ? -1 : 1);
      most = Math.max(most, now);
      return now;
    }, 0);
    expect(most).toBe(4);
  }, 60_000);

  it('a git that does not answer leaves the branch as it was read before', async () => {
    await withGit('exec /bin/sleep 20', async (say) => {
      expect(await askGitForBranch('/w/shop', 200)).toBe('');
      say('echo feat-cart');
      expect(await askGitForBranch('/w/shop', 30_000)).toBe('feat-cart');
      say('exec /bin/sleep 20');
      expect(await askGitForBranch('/w/shop', 200)).toBe('feat-cart');
      // It did answer: detached now, so there is none.
      say('exit 0');
      expect(await askGitForBranch('/w/shop', 30_000)).toBe('');
    });
  }, 60_000);
});
