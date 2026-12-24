import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { fileScore, foldersOf, isPathQuery, listFiles, pathEntries, rankFiles, topEntries } from './suggest-files';

const made: string[] = [];
const tree = (files: string[]): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-suggest-'));
  made.push(dir);
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), '');
  }
  return dir;
};
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const FILES = [
  'README.md',
  'docs/session-notes.md',
  'src/main.ts',
  'src/main/ipc/lists.ts',
  'src/remote/main-wiring.ts',
  'scripts/split-main-ipc.ts',
  'src/switcher-ui.tsx',
  'src/session-list.ts',
  'src/session-list.test.ts',
  'src/domain.ts',
  'webpack.main.config.ts',
];
const best = (q: string, n = 1) => rankFiles(q, [...FILES, ...foldersOf(FILES)], n);

describe('rankFiles', () => {
  it('puts the file of that name first, before its folder and longer names', () => {
    expect(best('main', 2)).toEqual(['src/main.ts', 'src/main/']);
    expect(best('readme')).toEqual(['README.md']);
  });

  it('matches initials and parts of words, in order', () => {
    expect(best('swui')).toEqual(['src/switcher-ui.tsx']);
    expect(best('maints')).toEqual(['src/main.ts']);
    expect(best('seslist')).toEqual(['src/session-list.ts']);
  });

  it('matches over folders once a slash is typed', () => {
    expect(best('ipc/li')).toEqual(['src/main/ipc/lists.ts']);
    expect(best('docs/')).toEqual(['docs/']);
  });

  it('prefers a match at the start of a word', () => {
    expect(fileScore('main', 'src/remote/main-wiring.ts')).toBeGreaterThan(fileScore('main', 'src/domain.ts'));
  });

  it('goes by the start of names for one or two letters', () => {
    expect(best('m')).toEqual(['src/main.ts']);
    expect(best('sw', 9)).toEqual(['src/switcher-ui.tsx']);
  });

  it('finds the best of many, wherever it is in the list', () => {
    const many = Array.from({ length: 3000 }, (_, i) => `src/x${i}/a-login-b.ts`);
    expect(rankFiles('login', [...many, 'src/login.ts'], 2)[0]).toBe('src/login.ts');
    expect(rankFiles('login', ['src/login.ts', ...many], 2)[0]).toBe('src/login.ts');
  });

  it('leaves out what does not hold every character in order', () => {
    expect(fileScore('niam', 'src/main.ts')).toBe(-1);
    expect(best('zzqq', 5)).toEqual([]);
  });
});

describe('listFiles', () => {
  it('lists tracked files, and new ones that are not ignored when asked', () => {
    const dir = tree(['a.ts', '.gitignore', 'new file.ts', 'out/built.js', 'sub/設定.md']);
    fs.writeFileSync(path.join(dir, '.gitignore'), 'out/\n');
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'add', 'a.ts', 'sub/設定.md']);
    expect(listFiles(dir, false).sort()).toEqual(['a.ts', 'sub/設定.md']);
    expect(listFiles(dir, true).sort()).toEqual(['.gitignore', 'a.ts', 'new file.ts', 'sub/設定.md']);
    // Relative to the folder asked about, not to the repository.
    expect(listFiles(path.join(dir, 'sub'), true)).toEqual(['設定.md']);
  });

  it('lists what a submodule holds, and a repository inside this one once', () => {
    const git = (dir: string, ...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'protocol.file.allow=always', '-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
    const lib = tree(['inside.ts']);
    git(lib, 'init', '-q');
    git(lib, 'add', 'inside.ts');
    git(lib, 'commit', '-qm', 'x');
    const dir = tree(['a.ts', 'nested/b.ts']);
    git(dir, 'init', '-q');
    git(dir, 'submodule', '--quiet', 'add', lib, 'sub');
    git(path.join(dir, 'nested'), 'init', '-q');
    const files = listFiles(dir, true);
    expect(files).toContain('sub/inside.ts');
    expect([...files, ...foldersOf(files)].filter((f) => f === 'nested/')).toHaveLength(1);
  }, 30_000); // seven runs of git: more than 5 s on a busy Mac

  it('walks a folder that is not a repository, without hidden and installed files', () => {
    const dir = tree(['a.txt', 'x/y/b.txt', '.secret/c', 'node_modules/m/index.js']);
    expect(listFiles(dir, true).sort()).toEqual(['a.txt', 'x/y/b.txt']);
  });
});

describe('topEntries', () => {
  it('lists the folder itself, last changed first, without deleted files', () => {
    const dir = tree(['old.ts', 'src/a.ts', 'src/b.ts', 'new.ts']);
    const at = (f: string, s: number) => fs.utimesSync(path.join(dir, f), s, s);
    at('old.ts', 1000);
    at('src', 2000);
    at('new.ts', 3000);
    expect(topEntries(dir, ['old.ts', 'src/a.ts', 'src/b.ts', 'new.ts', 'deleted.ts'], 9)).toEqual([
      'new.ts',
      'src/',
      'old.ts',
    ]);
  });
});

describe('path queries', () => {
  it('tells a path from a search', () => {
    for (const q of ['~/', '~', '/etc', './a', '../b', '..']) expect(isPathQuery(q), q).toBe(true);
    for (const q of ['', 'src/a', '.git', 'a~', '...']) expect(isPathQuery(q), q).toBe(false);
  });

  it('completes entries as typed, hidden ones only when asked for', () => {
    const home = tree(['git/one/x', 'gift.txt', '.zshrc', 'other']);
    expect(pathEntries('~/gi', '/', 9, home)).toEqual(['~/gift.txt', '~/git/']);
    expect(pathEntries('~/.z', '/', 9, home)).toEqual(['~/.zshrc']);
    expect(pathEntries('~', '/', 9, home)).toEqual(['~/gift.txt', '~/git/', '~/other']);
    expect(pathEntries('../o', path.join(home, 'git'), 9, home)).toEqual(['../other']);
    expect(pathEntries('/no/such/dir/', '/', 9, home)).toEqual([]);
  });
});
