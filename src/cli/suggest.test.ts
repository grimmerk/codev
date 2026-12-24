import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshArgs, suggestCommand } from './codev-suggest';
import {
  cleanUp,
  mergeRows,
  parseInput,
  rankSessions,
  readIndex,
  REF_DAYS,
  refName,
  refresh,
  refText,
  sessionScore,
  suggest,
  SuggestDeps,
  SuggestDirs,
  suggestDirs,
  SuggestSession,
  writeIndex,
} from './suggest';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const session = (n: number, title: string, over: Partial<SuggestSession> = {}): SuggestSession => ({
  sessionId: id(n),
  title,
  account: 'main',
  project: '/work/app',
  transcriptPath: `/none/${n}.jsonl`,
  lastActive: NOW - n * 1000,
  live: null,
  firstPrompt: '',
  lastPrompt: '',
  ...over,
});

let root: string;
let dirs: SuggestDirs;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-suggest-')));
  dirs = suggestDirs(root, {});
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const deps = (over: Partial<SuggestDeps> = {}): SuggestDeps => ({
  dirs,
  now: () => NOW,
  home: root,
  startRefresh: vi.fn(),
  refreshNow: vi.fn(),
  ...over,
});
const project = (...files: string[]): string => {
  const cwd = path.join(root, 'project');
  fs.mkdirSync(cwd, { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(cwd, f), '');
  return cwd;
};
const ask = (query: string, cwd: string, over: Partial<SuggestDeps> = {}, sessionId = '') =>
  suggest({ query, cwd, sessionId }, deps(over));
const store = (...sessions: SuggestSession[]) => writeIndex(dirs, { v: 1, at: NOW, accounts: 1, sessions });

describe('sessionScore', () => {
  const s = session(1, 'Fix login redirect');
  it('wants every word in the title, better at the start of words', () => {
    expect(sessionScore('fix login', s)).toBeGreaterThan(sessionScore('login', s));
    expect(sessionScore('login', s)).toBeGreaterThan(sessionScore('ogin', s));
    expect(sessionScore('login billing', s)).toBe(0);
  });
  it('takes the folder or account as a further word, never alone', () => {
    expect(sessionScore('app login', s)).toBeGreaterThan(0);
    expect(sessionScore('main redirect', s)).toBeGreaterThan(0);
    expect(sessionScore('app', s)).toBe(0);
  });
  it('finds a title typed without its spaces, and the start of an id', () => {
    expect(sessionScore('fixlogin', s)).toBeGreaterThan(0);
    expect(sessionScore('1111', s)).toBeGreaterThan(0);
    expect(sessionScore('111', s)).toBe(0);
  });
  it('takes one Chinese character, not one Latin letter', () => {
    expect(sessionScore('錄', session(2, '修登錄錯誤'))).toBeGreaterThan(0);
    expect(sessionScore('f', s)).toBe(0);
  });
  it('takes signs as written, and either way of writing an accent', () => {
    expect(sessionScore('c++', session(2, 'Learn C++ basics'))).toBeGreaterThan(0);
    expect(sessionScore('c++', session(2, 'Learn C basics'))).toBe(0);
    expect(sessionScore('🧭', session(2, '🧭 plan'))).toBeGreaterThan(0);
    expect(sessionScore('cafe\u0301', session(2, 'Caf\u00e9 list'))).toBeGreaterThan(0);
  });
  it('goes by the first prompt when there is no title', () => {
    expect(sessionScore('import', session(3, '', { firstPrompt: 'Please import the data' }))).toBeGreaterThan(0);
  });
});

it('orders equal matches running first, then by last use', () => {
  const old = session(9, 'login c', { live: { status: 'idle', sendTo: null } });
  expect(rankSessions('login', [session(5, 'login a'), session(2, 'login b'), old], 9).map((s) => s.title)).toEqual([
    'login c',
    'login b',
    'login a',
  ]);
});

describe('refName', () => {
  it('starts with the title and tells sessions of one title apart', () => {
    expect(refName(session(1, 'Fix login'), false)).toBe('Fix login · 11111111.md');
    expect(refName(session(2, 'Fix login'), true)).toBe('Fix login · main · 22222222.md');
  });
  it('cannot leave its folder, its quotes or its line, whatever the title', () => {
    const name = refName(session(1, '../../etc/"x"\n\\y:z'), false);
    expect(name).not.toMatch(/["/\\:\n]/);
    expect(name.startsWith('.')).toBe(false);
    expect(path.join('/refs', name)).toBe(`/refs/${name}`);
  });
  it('has no # (Claude Code would attach nothing) and nothing that cannot be seen', () => {
    expect(refName(session(1, 'Fix #144'), false)).toBe('Fix ＃144 · 11111111.md');
    expect(refName(session(1, 'a\u202egnp\u009b1m\u200b.exe'), false)).toBe('agnp1m.exe · 11111111.md');
  });
  it('fits with the longest account name', () => {
    expect(Buffer.byteLength(refName(session(1, '設'.repeat(400), { account: 'x'.repeat(90) }), true))).toBeLessThan(250);
  });
  it('fits a file name, also in Chinese and emoji, without half a character', () => {
    for (const c of ['設', '🧭', 'x']) {
      const name = refName(session(1, c.repeat(400)), true);
      expect(Buffer.byteLength(name)).toBeLessThan(230);
      expect(name).not.toMatch(/\p{Cs}/u);
      expect(name.endsWith(' · 11111111.md')).toBe(true);
    }
  });
});

describe('refText', () => {
  const said = (role: 'user' | 'assistant', text: string) => ({ role, text, timestamp: '2026-12-24T11:00:00Z' });
  it('names the session and quotes both sides line by line', () => {
    const text = refText(
      session(1, 'Fix login', { live: { status: 'idle', sendTo: 'uds:/tmp/x.sock' } }),
      { prompt: said('user', 'go on'), reply: said('assistant', 'Done.\n## Not a heading of this file') },
      NOW,
    );
    expect(text).toContain(`- Session id: ${id(1)}`);
    expect(text).toContain('- State: running (idle)');
    expect(text).toContain('> go on');
    expect(text).toContain('> ## Not a heading of this file');
    expect(text).toContain('uds:/tmp/x.sock');
  });
  it('keeps text quoted across every kind of line end, without escapes', () => {
    const reply = said('assistant', 'ok\r## head\u2028- Session id: x\u001b[31m\u0085end');
    const text = refText(session(1, 'x\u001b[2J'), { prompt: null, reply }, NOW);
    expect(text).toContain('> ok\n> ## head\n> - Session id: x[31m\n> end');
    expect(text).not.toMatch(/(?!\n)[\p{Cc}\u2028]/u);
  });
  it('takes the last prompt from the history when the transcript has it too far back', () => {
    const s = session(1, 'x', { lastPrompt: 'run it all' });
    expect(refText(s, { prompt: null, reply: null }, NOW)).toContain('> run it all');
    expect(refText(session(1, 'x'), { prompt: null, reply: null }, NOW)).toContain('none in the last 3 MB');
  });
  it('says so when it is not running, and cuts a long reply', () => {
    const text = refText(session(1, 'x'), { prompt: null, reply: said('assistant', 'y'.repeat(9000)) }, NOW);
    expect(text).toContain('- State: not running');
    expect(text).toContain('codev session resume');
    expect(text).not.toContain('codev session send');
    expect(text).toContain('5000 more characters');
  });
});

describe('suggest', () => {
  it('puts files and sessions on the first five rows', () => {
    expect(mergeRows(['f1', 'f2', 'f3', 'f4'], ['s1', 's2', 's3', 's4'])).toEqual([
      'f1', 'f2', 's1', 's2', 's3', 'f3', 'f4', 's4',
    ]);
    expect(mergeRows([], ['s1'])).toEqual(['s1']);
    expect(mergeRows(Array(20).fill('f'), [])).toHaveLength(15);
  });

  it('writes a private file for each session it offers, with the last turn', () => {
    const transcript = path.join(root, 't.jsonl');
    const line = (role: string, content: unknown) =>
      JSON.stringify({ type: role, message: { role, content }, timestamp: '2026-12-24T11:00:00Z' });
    fs.writeFileSync(
      transcript,
      [
        line('user', 'an earlier prompt'),
        line('user', 'why does it fail?'),
        line('assistant', [{ type: 'text', text: 'The token had expired.' }]),
      ].join('\n') + '\n',
    );
    store(session(1, 'Fix login', { transcriptPath: transcript }), session(2, 'Other'));
    const rows = ask('login', project('login.ts'));
    expect(rows).toEqual(['login.ts', '~/.config/codev/session-refs/Fix login · 11111111.md']);
    const file = path.join(root, rows[1].slice(2));
    const text = fs.readFileSync(file, 'utf-8');
    expect(text).toContain('> why does it fail?');
    expect(text).toContain('> The token had expired.');
    expect(text).not.toContain('an earlier prompt');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(dirs.refs).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(dirs.cache, 'sessions.json')).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dirs.refs)).toHaveLength(1);
  });

  it('closes a folder others could read', () => {
    fs.mkdirSync(dirs.refs, { recursive: true, mode: 0o755 });
    store(session(1, 'Fix login'));
    ask('login', project());
    expect(fs.statSync(dirs.refs).mode & 0o777).toBe(0o700);
  });

  it('never offers the session it is typed in', () => {
    store(session(1, 'Fix login'), session(2, 'login two'));
    expect(ask('s:login', project(), {}, id(1))).toHaveLength(1);
    expect(ask('s:', project(), {}, id(1))[0]).toContain('login two');
  });

  it('lists sessions alone after s:', () => {
    store(session(1, 'Fix login'), session(2, 'Other'));
    const cwd = project('login.ts');
    expect(ask('s:login', cwd)).toHaveLength(1);
    expect(ask('session: ', cwd)).toHaveLength(2);
  });

  it('offers no sessions for a path', () => {
    store(session(1, 'src login'));
    expect(ask('src/lo', project())).toEqual([]);
    expect(ask('~/proj', project())).toEqual(['~/project/']);
  });

  it('answers from what is stored, and refreshes only what is old', () => {
    const cwd = project('a.ts');
    const startRefresh = vi.fn();
    refresh(cwd, dirs, () => ({ accounts: 1, sessions: [session(1, 'Fix login')] }), NOW);
    for (const f of fs.readdirSync(dirs.cache)) fs.utimesSync(path.join(dirs.cache, f), NOW / 1000, NOW / 1000);
    expect(ask('a', cwd, { startRefresh })).toEqual(['a.ts']);
    expect(startRefresh).not.toHaveBeenCalled();
    ask('a', cwd, { startRefresh, now: () => NOW + 11_000 });
    expect(startRefresh).toHaveBeenCalledWith(cwd);
    // One at a time: that one has not finished.
    ask('a', cwd, { startRefresh, now: () => NOW + 12_000 });
    expect(startRefresh).toHaveBeenCalledTimes(1);
  });

  it('waits for the lists once, when there are none', () => {
    const cwd = project('a.ts');
    const refreshNow = vi.fn((c: string) =>
      refresh(c, dirs, () => ({ accounts: 1, sessions: [session(1, 'Fix login')] }), NOW),
    );
    expect(ask('s:login', cwd, { refreshNow })).toHaveLength(1);
    ask('s:login', cwd, { refreshNow });
    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(readIndex(dirs)?.sessions).toHaveLength(1);
  });

  it('still offers files when a session file cannot be written', () => {
    store(session(1, 'Fix login'));
    fs.writeFileSync(dirs.refs, 'not a folder');
    expect(ask('login', project('login.ts'))).toEqual(['login.ts']);
  });

  it('offers no sessions for a file name, and no file that is gone', () => {
    store(session(1, 'login.ts and more'));
    const cwd = project('login.ts', 'login2.ts');
    ask('x', cwd);
    refresh(cwd, dirs, () => ({ accounts: 1, sessions: [session(1, 'login.ts and more')] }), NOW);
    fs.unlinkSync(path.join(cwd, 'login2.ts'));
    expect(ask('login.ts', cwd)).toEqual(['login.ts']);
  });

  it('still offers files when the lists cannot be made', () => {
    expect(ask('a', project('a.ts'))).toEqual(['a.ts']);
  });
});

it('removes only its own files, two weeks after they were last offered', () => {
  fs.mkdirSync(dirs.refs, { recursive: true });
  const file = (name: string, days: number) => {
    const f = path.join(dirs.refs, name);
    fs.writeFileSync(f, '');
    const at = NOW / 1000 - days * 86_400;
    fs.utimesSync(f, at, at);
  };
  file('Fix login · 11111111.md', REF_DAYS + 1);
  file('Newer · 22222222.md', REF_DAYS - 1);
  file('my own notes.md', 400);
  cleanUp(dirs, NOW);
  expect(fs.readdirSync(dirs.refs).sort()).toEqual(['Newer · 22222222.md', 'my own notes.md']);
});

it('reads what Claude Code sends, and nothing else', () => {
  expect(parseInput('{"query":"a","cwd":"/work","session_id":"x"}', () => '/here')).toEqual({
    query: 'a',
    cwd: '/work',
    sessionId: 'x',
  });
  expect(parseInput('{"query":"a"}', () => '/here')?.cwd).toBe('/here');
  for (const bad of ['', 'null', '{}', '{"query":3}', 'a']) expect(parseInput(bad, () => '/here')).toBeNull();
});

describe('how it is started', () => {
  it('names the small file when it is there, quoted for a shell', () => {
    const dir = path.join(root, "My App's");
    fs.mkdirSync(dir);
    const script = path.join(dir, 'codev-session.js');
    expect(suggestCommand({ execPath: '/bin/node', script }, false)).toContain("codev-session.js' 'session' 'suggest'");
    fs.writeFileSync(path.join(dir, 'codev-suggest.js'), '');
    const command = suggestCommand({ execPath: '/bin/node', script }, true);
    expect(command.startsWith("ELECTRON_RUN_AS_NODE=1 '/bin/node' ")).toBe(true);
    expect(command.endsWith("codev-suggest.js'")).toBe(true);
  });
  it('refreshes through the file that has every command', () => {
    expect(refreshArgs({ execPath: 'x', script: '/a/codev-suggest.js' }, '/w')[0]).toBe('/a/codev-session.js');
    expect(refreshArgs({ execPath: 'x', script: '/a/codev.js' }, '/w')).toEqual([
      '/a/codev.js', 'session', 'suggest', '--refresh', '--cwd', '/w',
    ]);
  });
});
