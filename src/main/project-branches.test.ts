import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadProjectBranches, readCurrentBranch } from './project-branches';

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
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-branches-'));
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

  it('a git that does not answer leaves the branch as it was read before', async () => {
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const fakeGit = (does: string) => fs.writeFileSync(path.join(bin, 'git'), `#!/bin/bash\n${does}\n`, { mode: 0o755 });
    const saved = process.env.PATH;
    process.env.PATH = bin;
    try {
      fakeGit('exec /bin/sleep 20');
      expect(await readCurrentBranch('/w/shop', 200)).toBe('');
      fakeGit('echo feat-cart');
      expect(await readCurrentBranch('/w/shop', 30_000)).toBe('feat-cart\n');
      fakeGit('exec /bin/sleep 20');
      expect(await readCurrentBranch('/w/shop', 200)).toBe('feat-cart\n');
      // It did answer: detached now, so there is none.
      fakeGit('exit 0');
      expect(await readCurrentBranch('/w/shop', 30_000)).toBe('');
    } finally {
      process.env.PATH = saved;
    }
  }, 60_000);
});
