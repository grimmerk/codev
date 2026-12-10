import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { ARCHIVE_SUFFIX, readArchiveAccounts, runArchive } from './transcript-archive';
import {
  archiveArgs,
  describeAge,
  findIndexBinary,
  indexAgeMs,
  indexBinaryCandidates,
  rootArgs,
  searchArgs,
  snippetPieces,
  updateArgs,
} from './transcript-search';

describe('finding the codev-index binary', () => {
  it('tries the override, then the app bundle, then a dev build', () => {
    const c = indexBinaryCandidates({
      override: '/custom/bin',
      resourcesPath: '/App/Contents/Resources',
      repoRoot: '/src/codev',
    });
    expect(c).toEqual([
      '/custom/bin',
      '/App/Contents/Resources/codev-index',
      path.join('/src/codev', 'native/codev-index/target/release/codev-index'),
      path.join('/src/codev', 'native/codev-index/target/debug/codev-index'),
    ]);
    const have = new Set([c[2], c[3]]);
    expect(findIndexBinary(c, (p) => have.has(p))).toBe(c[2]);
    expect(findIndexBinary(c, () => false)).toBeNull();
  });

  it('resolves a relative override, so the file checked is the file run', () => {
    expect(indexBinaryCandidates({ override: 'custom-index' })).toEqual([
      path.join(process.cwd(), 'custom-index'),
    ]);
  });
});

describe('arguments', () => {
  it('names each account by label with its projects directory', () => {
    expect(rootArgs([{ label: 'main', dir: '/h/.claude' }, { label: 'w', dir: '/h/.claude-w' }])).toEqual([
      '--root',
      'main=/h/.claude/projects',
      '--root',
      'w=/h/.claude-w/projects',
    ]);
  });

  it('names each account\'s archive directory by its config dir, and skips one with none', () => {
    const accounts = [
      { label: 'main', dir: '/h/.claude' },
      { label: 'w', dir: '/h/.claude-w' },
    ];
    const archived = new Map([['/h/.claude-w', '/h/archive/w-2']]);
    expect(archiveArgs(accounts, archived)).toEqual(['--archive', 'w=/h/archive/w-2']);
    expect(updateArgs('/i', accounts, 20, archived)).toEqual([
      'update',
      '--index',
      '/i',
      '--root',
      'main=/h/.claude/projects',
      '--root',
      'w=/h/.claude-w/projects',
      '--archive',
      'w=/h/archive/w-2',
      '--max-seconds',
      '20',
    ]);
    // No archive: the arguments are what they were.
    expect(updateArgs('/i', accounts)).not.toContain('--archive');
  });

  it('puts the query after --, so a word starting with dashes stays a word', () => {
    const a = searchArgs('/i', '--limit 5', 10);
    expect(a.slice(-2)).toEqual(['--', '--limit 5']);
  });

  it('passes each link: value as its own --link, before --', () => {
    const a = searchArgs('/i', '', 10, 3, ['slack', '-odd']);
    expect(a.slice(-7)).toEqual(['--link', 'slack', '--link', '-odd', '--json', '--', '']);
    expect(searchArgs('/i', 'x', 10)).not.toContain('--link');
  });
});

describe('snippetPieces', () => {
  it('splits text into plain and highlighted pieces', () => {
    expect(snippetPieces('fix the retry loop', [[8, 13]])).toEqual([
      { text: 'fix the ', hit: false },
      { text: 'retry', hit: true },
      { text: ' loop', hit: false },
    ]);
  });

  it('does not trust bad ranges: overlapping, reversed or out of bounds', () => {
    const pieces = snippetPieces('abcdef', [[4, 99], [1, 3], [2, 4], [5, 2], [-3, 1]]);
    expect(pieces.map((p) => p.text).join('')).toBe('abcdef');
    expect(pieces.filter((p) => p.hit).map((p) => p.text)).toEqual(['a', 'bc', 'd', 'ef']);
  });
});

describe('index age', () => {
  it('is infinite when never checked and readable otherwise', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(indexAgeMs(null, now)).toBe(Infinity);
    expect(indexAgeMs('2026-12-10T11:57:00Z', now)).toBe(3 * 60000);
    expect(describeAge(Infinity)).toBe('never built');
    expect(describeAge(3 * 60000)).toBe('3 min ago');
    expect(describeAge(3 * 3600000)).toBe('3 h ago');
  });
});

// The real binary, when a dev build exists (`cargo build --release` in
// native/codev-index; not on CI): the archive the app writes (Node's zstd)
// must be what the index reads (the Rust side parses the frame header).
const repoRoot = path.resolve(__dirname, '..', '..');
const built = findIndexBinary(indexBinaryCandidates({ repoRoot }));

describe.skipIf(!built)('codev-index with the transcript archive', () => {
  it('keeps a deleted transcript searchable while its archived copy exists', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-ft-archive-')));
    try {
      const account = { label: 'main', dir: path.join(tmp, 'claude') };
      const root = path.join(tmp, 'archive');
      const indexDir = path.join(tmp, 'index');
      const slug = '-Users-someone-acme-app';
      const write = (id: string, word: string): string => {
        const dir = path.join(account.dir, 'projects', slug);
        fs.mkdirSync(dir, { recursive: true });
        const p = path.join(dir, `${id}.jsonl`);
        const line = {
          type: 'user',
          cwd: '/Users/someone/acme-app',
          timestamp: '2026-06-01T00:00:00Z',
          message: { role: 'user', content: `the ${word} plan` },
          sessionId: id,
        };
        fs.writeFileSync(p, JSON.stringify(line) + '\n');
        const t = new Date(Date.UTC(2026, 5, 1));
        fs.utimesSync(p, t, t);
        return p;
      };
      const kept = write('aaaaaaaa-0000-4000-8000-000000000001', 'zeppelin');
      const never = write('aaaaaaaa-0000-4000-8000-000000000002', 'quokka');
      const run = (args: string[]) => {
        const r = spawnSync(built!, args, { encoding: 'utf-8' });
        expect(r.status, r.stderr).toBe(0);
        return JSON.parse(r.stdout);
      };
      const update = () => run(updateArgs(indexDir, [account], undefined, readArchiveAccounts(root)));
      const found = (word: string): string[] =>
        run(searchArgs(indexDir, word, 10)).sessions.map((s: { sessionId: string }) => s.sessionId);

      // `kept` is indexed from disk; `never` is archived and deleted first.
      fs.unlinkSync(never);
      update();
      write('aaaaaaaa-0000-4000-8000-000000000002', 'quokka');
      const r0 = await runArchive({ accounts: [account], root, now: Date.UTC(2026, 11, 10) });
      expect(r0.archived).toBe(2);
      expect(fs.existsSync(path.join(root, 'main', slug, 'aaaaaaaa-0000-4000-8000-000000000001' + ARCHIVE_SUFFIX))).toBe(true);
      fs.unlinkSync(kept);
      fs.unlinkSync(never);

      const r = update();
      expect(r.files).toMatchObject({ archived: 2, keptFromArchive: 1, new: 1, deleted: 0 });
      expect(found('zeppelin')).toEqual(['aaaaaaaa-0000-4000-8000-000000000001']);
      expect(found('quokka')).toEqual(['aaaaaaaa-0000-4000-8000-000000000002']);

      // Without the archive the index forgets them, as before.
      const r2 = run(updateArgs(indexDir, [account]));
      expect(r2.files.deleted).toBe(2);
      expect(found('zeppelin')).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!built)('codev-index link: search', () => {
  it('finds a Slack thread read only through a tool call, from its pasted link', () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-ft-links-')));
    try {
      const account = { label: 'main', dir: path.join(tmp, 'claude') };
      const indexDir = path.join(tmp, 'index');
      const dir = path.join(account.dir, 'projects', '-Users-someone-acme-app');
      fs.mkdirSync(dir, { recursive: true });
      const id = 'bbbbbbbb-0000-4000-8000-000000000001';
      const lines = [
        { type: 'user', cwd: '/Users/someone/acme-app', timestamp: '2026-06-01T00:00:00Z', message: { role: 'user', content: 'summarise it' } },
        {
          type: 'assistant',
          timestamp: '2026-06-01T00:00:01Z',
          message: {
            role: 'assistant',
            content: [
              {
                type: 'tool_use',
                id: 't1',
                name: 'mcp__plugin_slack_slack__slack_read_thread',
                input: { channel_id: 'C01ABCDEF', message_ts: '1733812345.123456' },
              },
            ],
          },
        },
      ];
      fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      const run = (args: string[]) => {
        const r = spawnSync(built!, args, { encoding: 'utf-8' });
        expect(r.status, r.stderr).toBe(0);
        return JSON.parse(r.stdout);
      };
      run(updateArgs(indexDir, [account]));
      const url = 'https://acme.slack.com/archives/C01ABCDEF/p1733812399000200?thread_ts=1733812345.123456&cid=C01ABCDEF';
      const res = run(searchArgs(indexDir, '', 10, 3, [url]));
      expect(res.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual([id]);
      expect(res.sessions[0].snippets[0]).toMatchObject({ field: 'link', role: 'assistant' });
      // Not a word anyone said: text search does not see it.
      expect(run(searchArgs(indexDir, 'c01abcdef', 10)).sessions).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
