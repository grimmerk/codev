import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  countSessionChangesSync,
  findDataRepo,
  isDataRepo,
  listSessionChanges,
  MAX_DIFF_BYTES,
  parseChangeLog,
  parseConfigRepo,
  readSessionCommitDiff,
} from './memsaga-changes';

// Synthetic sessions: no real ids, paths or memory content.
const S1 = '11111111-2222-4333-8444-555555555555';
const S2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const S3 = '99999999-8888-4777-8666-555555555555'; // no commits

const git = (repo: string, ...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
  );

/** A commit shaped like memsaga's: subject, file list, then the trailers. */
const commit = (
  repo: string,
  session: string,
  title: string,
  edits: Record<string, string | null>,
): string => {
  const lines: string[] = [];
  for (const [rel, content] of Object.entries(edits)) {
    const abs = path.join(repo, rel);
    if (content === null) {
      fs.rmSync(abs);
      lines.push(`D\t${rel}`);
    } else {
      const existed = fs.existsSync(abs);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      lines.push(`${existed ? 'M' : 'A'}\t${rel}`);
    }
    git(repo, 'add', '--', rel);
  }
  const msg = [
    `[${title}] claude:memory:HOME-x`,
    '',
    lines.join('\n'),
    '',
    'Event: Stop',
    'Account: claude',
    `Session: ${session}`,
    'Cwd: /tmp/project',
    'Agent: main',
    `Session-Title: ${title}`,
  ].join('\n');
  git(repo, 'commit', '-q', '-m', msg);
  return git(repo, 'rev-parse', 'HEAD').trim();
};

let tmp: string;
let repo: string;
const shas: Record<string, string> = {};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-memsaga-'));
  repo = path.join(tmp, 'home', 'git', 'memories');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  fs.mkdirSync(path.join(repo, '.git', 'memsaga')); // what makes it a data repository
  shas.first = commit(repo, S1, 'first', {
    'claude/memory/HOME-x/notes.md': 'one\n',
    'claude/CLAUDE.md': 'rules\n',
  });
  shas.other = commit(repo, S2, 'other session', { 'claude/memory/HOME-y/x.md': 'y\n' });
  shas.second = commit(repo, S1, 'first', {
    'claude/memory/HOME-x/notes.md': 'one\ntwo\n',
    'claude/CLAUDE.md': null,
  });
  // A message that mentions S1 but not as its own Session line.
  git(
    repo,
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    `manual: note\n\nSee Session: ${S1} for context\nSession: none`,
  );
  shas.big = commit(repo, S2, 'big', { 'claude/skills/big.md': 'x'.repeat(80) + '\n' });
  const big = Array.from({ length: 6000 }, (_, i) => `line ${i} ${'y'.repeat(60)}`).join('\n');
  shas.huge = commit(repo, S2, 'huge', { 'claude/skills/big.md': big + '\n' });
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('parseConfigRepo', () => {
  it('reads a top-level repo in either string form', () => {
    expect(parseConfigRepo('repo = "~/git/memories"\nfiles = []')).toBe('~/git/memories');
    expect(parseConfigRepo("repo='/data/m' # mine")).toBe('/data/m');
    expect(parseConfigRepo('repo = "/a \\"b\\""')).toBe('/a "b"');
  });
  it('ignores keys inside a table, comments and empty values', () => {
    expect(parseConfigRepo('files = []\n[[roots]]\nrepo = "/nope"')).toBeNull();
    expect(parseConfigRepo('# repo = "/nope"')).toBeNull();
    expect(parseConfigRepo('repo = ""')).toBeNull();
    expect(parseConfigRepo('')).toBeNull();
  });
});

describe('findDataRepo', () => {
  it('finds ~/git/memories by memsaga\'s detection when nothing names a repo', () => {
    expect(findDataRepo({ home: path.join(tmp, 'home'), env: {} })).toBe(repo);
  });
  it('follows the config file, and MEMSAGA_REPO over it', () => {
    const home = path.join(tmp, 'h2');
    fs.mkdirSync(path.join(home, '.config', 'memsaga'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'memsaga', 'config.toml'), `repo = "${repo}"\n`);
    expect(findDataRepo({ home, env: {} })).toBe(repo);
    const cfg = path.join(tmp, 'alt.toml');
    fs.writeFileSync(cfg, `repo = "${repo}"\n`);
    expect(findDataRepo({ home: path.join(tmp, 'h3'), env: { MEMSAGA_CONFIG: cfg } })).toBe(repo);
    expect(findDataRepo({ home: path.join(tmp, 'h3'), env: { MEMSAGA_REPO: repo } })).toBe(repo);
  });
  it('is null when the named or found folder is not a memsaga data repository', () => {
    const plain = path.join(tmp, 'h4', 'git', 'memories');
    fs.mkdirSync(plain, { recursive: true });
    git(plain, 'init', '-q');
    expect(isDataRepo(plain)).toBe(false);
    expect(findDataRepo({ home: path.join(tmp, 'h4'), env: {} })).toBeNull();
    // Named explicitly: memsaga would refuse it, and so do we (no fallback to detection).
    expect(findDataRepo({ home: path.join(tmp, 'home'), env: { MEMSAGA_REPO: plain } })).toBeNull();
    expect(findDataRepo({ home: path.join(tmp, 'nobody'), env: {} })).toBeNull();
  });
});

describe('listSessionChanges', () => {
  it('lists only the commits whose Session line is this session, newest first', async () => {
    const r = await listSessionChanges(S1, repo);
    expect(r?.error).toBeUndefined();
    expect(r?.repo).toBe(repo);
    expect(r?.truncated).toBe(false);
    expect(r?.changes.map((c) => c.sha)).toEqual([shas.second, shas.first]);
    const [second, first] = r!.changes;
    expect(first.files).toEqual([
      { status: 'A', path: 'claude/CLAUDE.md' },
      { status: 'A', path: 'claude/memory/HOME-x/notes.md' },
    ]);
    expect(second.files).toEqual([
      { status: 'D', path: 'claude/CLAUDE.md' },
      { status: 'M', path: 'claude/memory/HOME-x/notes.md' },
    ]);
    expect(second.event).toBe('Stop');
    expect(second.subject).toBe('[first] claude:memory:HOME-x');
    expect(Number.isNaN(Date.parse(second.at))).toBe(false);
  });

  it('finds nothing for a session with no commits', async () => {
    expect((await listSessionChanges(S3, repo))?.changes).toEqual([]);
  });

  it('refuses an id that is not a session id, and hides without a repository', async () => {
    expect(await listSessionChanges('.*', repo)).toBeNull();
    expect(await listSessionChanges(`${S1}$|^`, repo)).toBeNull();
    expect(await listSessionChanges(S1, null)).toBeNull();
  });

  it('reports a git failure as an error, not as "no changes"', async () => {
    const r = await listSessionChanges(S1, path.join(tmp, 'gone'));
    expect(r?.changes).toEqual([]);
    expect(r?.error).toBeTruthy();
  });

  it('ignores a GIT_DIR exported by the launching shell', async () => {
    const other = path.join(tmp, 'other-repo');
    fs.mkdirSync(other);
    git(other, 'init', '-q');
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(other, '.git');
    try {
      expect((await listSessionChanges(S1, repo))?.changes.length).toBe(2);
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });

  it('still matches when git is configured for fixed-string grep', async () => {
    // The repository's own config, so the test touches no global config.
    git(repo, 'config', 'grep.patternType', 'fixed');
    try {
      expect((await listSessionChanges(S1, repo))?.changes.length).toBe(2);
      expect(await readSessionCommitDiff(S1, shas.second, repo)).not.toBeNull();
    } finally {
      git(repo, 'config', '--unset', 'grep.patternType');
    }
  });
});

describe('parseChangeLog', () => {
  it('keeps the first 200 files of a commit and counts the rest', () => {
    const files = Array.from({ length: 205 }, (_, i) => `A\tf${i}`).join('\n');
    const sha = 'a'.repeat(40);
    const [c] = parseChangeLog(`\x1e${sha}\x1f2026-01-01T00:00:00Z\x1fs\x1fEvent: Stop\n\x1f\n\n${files}\n`);
    expect(c.files.length).toBe(200);
    expect(c.moreFiles).toBe(5);
  });
});

describe('readSessionCommitDiff', () => {
  it('returns the commit\'s patch', async () => {
    const d = await readSessionCommitDiff(S1, shas.second, repo);
    expect(d?.truncated).toBe(false);
    expect(d?.text).toContain('diff --git a/claude/memory/HOME-x/notes.md');
    expect(d?.text).toContain('+two');
    expect(d?.text).toContain('deleted file mode');
  });

  it('refuses a commit of another session', async () => {
    expect(await readSessionCommitDiff(S1, shas.other, repo)).toBeNull();
    expect(await readSessionCommitDiff(S2, shas.first, repo)).toBeNull();
  });

  it('refuses ids that are not ids', async () => {
    expect(await readSessionCommitDiff(S1, 'HEAD', repo)).toBeNull();
    expect(await readSessionCommitDiff(S1, `--output=${path.join(tmp, 'x')}`, repo)).toBeNull();
    expect(await readSessionCommitDiff('nope', shas.first, repo)).toBeNull();
  });

  it('cuts a large diff at the cap', async () => {
    const d = await readSessionCommitDiff(S2, shas.huge, repo);
    expect(d?.truncated).toBe(true);
    expect(Buffer.byteLength(d!.text)).toBeLessThanOrEqual(MAX_DIFF_BYTES + 128);
    expect(d?.text.startsWith('diff --git')).toBe(true);
  });
});

describe('countSessionChangesSync', () => {
  it('counts every session in one call, 0 for none, and skips non-ids', () => {
    expect(countSessionChangesSync([S1, S2, S3, 'not-an-id'], repo)).toEqual({
      [S1]: 2,
      [S2]: 3,
      [S3]: 0,
      'not-an-id': 0,
    });
  });
  it('is undefined without a repository and null when git fails', () => {
    expect(countSessionChangesSync([S1], null)).toBeUndefined();
    expect(countSessionChangesSync([S1], path.join(tmp, 'gone'))).toBeNull();
  });
});
