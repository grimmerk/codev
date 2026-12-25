import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CodexCliDeps, isCodexCommand, runCodexSessionCli } from './codex-session-cli';
import { startCodexServer } from './codex-server';
import { CodexRunningDeps, DAEMON_READ_MS, openFilesByLsof, readRunningCodexThreads } from './codex-running';
import {
  codexResumeCommand,
  kindOf,
  messagesOfTurn,
  CodexReadDeps,
  promptTitle,
  queryReadOnly,
  readCodexMessages,
  readCodexSessions,
  readHomeSessions,
  runningStateOf,
  stateDbOf,
} from './codex-sessions';

// Record and row shapes: codex-cli 0.180.0, read on 2026-12-24. Everything in
// them is invented.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-codex-sessions-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const id = (n: number) => `01a2aaaa-0000-7000-8000-${String(n).padStart(12, '0')}`;
let home: { label: string; home: string };
let work: { label: string; home: string };
let project: string;
beforeEach(() => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 't-')));
  home = { label: 'main', home: path.join(root, 'codex') };
  work = { label: 'work', home: path.join(root, "codex wo'rk") };
  project = path.join(root, 'proj');
  for (const d of [home.home, work.home, project]) fs.mkdirSync(d, { recursive: true });
});

const rollout = (n: number): string => {
  const file = path.join(home.home, `rollout-${id(n)}.jsonl`);
  fs.writeFileSync(file, '');
  return file;
};

/** No daemon and a table with these rows, unless said otherwise. */
const readDeps = (rows: Record<string, unknown>[] | Error, over: Partial<CodexReadDeps> = {}): CodexReadDeps => ({
  socketOf: () => null,
  connect: async () => Promise.reject(new Error('refused')),
  start: async () => Promise.reject(new Error('no codex')),
  query: async () => {
    if (rows instanceof Error) throw rows;
    return rows;
  },
  ...over,
});
/** A Codex server that answers from `answer`, and records what it was asked. */
const server = (answer: (method: string, params: any) => unknown) => {
  const asked: [string, any][] = [];
  let closed = 0;
  const rpc = {
    info: {},
    close: () => void closed++,
    request: async (m: string, p: any) => {
      asked.push([m, p]);
      return answer(m, p);
    },
  };
  return { rpc, asked, closed: () => closed };
};
const table = (h = home) => fs.writeFileSync(path.join(h.home, 'state_5.sqlite'), '');

const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  source: 'vscode',
  thread_source: 'user',
  originator: 'codex-tui',
  cwd: project,
  title: 'fix the billing page',
  name: null,
  first_user_message: 'fix the billing page\nit is broken',
  created_at: 1_000,
  updated_at: 1_000 + n,
  archived: 0,
  git_branch: 'main',
  model: 'gpt-x',
  rollout_path: rollout(n),
  ...over,
});

describe('what a thread is', () => {
  it('a person talks in it unless exec or another thread started it', () => {
    expect(kindOf('cli', null)).toBe('interactive');
    expect(kindOf('vscode', 'user')).toBe('interactive');
    expect(kindOf('exec', 'user')).toBe('exec');
    expect(kindOf('{"subagent":{"other":"x"}}', 'subagent')).toBe('subagent');
    expect(kindOf({ subagent: 'review' }, null)).toBe('subagent');
    expect(kindOf('vscode', 'guardian_review')).toBe('subagent');
    expect(kindOf('{"custom":"chatgpt"}', 'user')).toBe('interactive');
    expect(kindOf('{odd', null)).toBe('interactive');
    expect(kindOf('vscode', 'user', 'codex-tui')).toBe('interactive');
    expect(kindOf('vscode', null, 'Claude Code')).toBe('exec'); // the Codex plugin for Claude Code
  });

  it('is titled by its name, else by the first line of its first prompt', async () => {
    const rows = [row(1, { name: ' Billing ' }), row(2), row(3, { first_user_message: '', title: '', preview: '' })];
    table();
    const { sessions } = await readHomeSessions(home, {}, readDeps(rows));
    expect(sessions.map((s) => [s.title, s.titleKind])).toEqual([
      ['Billing', 'name'],
      ['fix the billing page', 'prompt'],
      ['', 'none'],
    ]);
    expect([...promptTitle('\n\n ' + '字'.repeat(200))]).toHaveLength(80);
  });

  it('a row without a usable id is no thread', async () => {
    table();
    const bare = { source: 'cli', cwd: '', updated_at: 0, archived: 0 };
    const { sessions } = await readHomeSessions(home, {}, readDeps([{ ...bare, id: 'x' }, { ...bare, id: null }, { ...bare, id: id(7) }]));
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ sessionId: id(7), kind: 'interactive', project: '', rolloutPath: null, title: '' });
  });
});

describe('the thread table', () => {
  it('is the state file with the highest number', () => {
    for (const f of ['state_5.sqlite', 'state_12.sqlite', 'state_12.sqlite-wal', 'logs_20.sqlite']) fs.writeFileSync(path.join(home.home, f), '');
    expect(path.basename(stateDbOf(home.home) as string)).toBe('state_12.sqlite');
    expect(stateDbOf(path.join(home.home, 'nope'))).toBeNull();
  });

  it.skipIf(!fs.existsSync('/usr/bin/sqlite3'))('is read without being written, also in write-ahead mode with no log', async () => {
    const db = path.join(work.home, 'state_1.sqlite'); // a folder with a space and a quote
    execFileSync('/usr/bin/sqlite3', [db, `pragma journal_mode=wal; create table threads(id text, source text); insert into threads values ('${id(1)}','cli');`]);
    for (const ext of ['-wal', '-shm']) fs.rmSync(db + ext, { force: true });
    const before = fs.readdirSync(work.home);
    expect(await queryReadOnly(db, 'select * from threads')).toEqual([{ id: id(1), source: 'cli' }]);
    expect(await queryReadOnly(db, "select * from threads where id='none'")).toEqual([]);
    await expect(queryReadOnly(db, 'delete from threads')).rejects.toThrow(/readonly/);
    await expect(queryReadOnly(db, 'select * from nope')).rejects.toThrow(/no such table/);
    expect(fs.readdirSync(work.home)).toEqual(before);
  });

  it.skipIf(!fs.existsSync('/usr/bin/sqlite3'))('is never read without the log that holds its newest rows', async () => {
    const live = path.join(home.home, 'live.sqlite');
    const db = path.join(home.home, 'state_1.sqlite');
    // Copied while it is open, as a running Codex leaves it: one row in the file, one in the log.
    execFileSync('/usr/bin/sqlite3', [
      live,
      'pragma journal_mode=wal; create table threads(id text); insert into threads values (1); pragma wal_checkpoint; insert into threads values (2);',
      `.shell cp '${live}' '${db}'`,
      `.shell cp '${live}-wal' '${db}-wal'`,
    ]);
    expect(await queryReadOnly(db, 'select count(*) n from threads')).toEqual([{ n: 2 }]);
  });

  it('is read again when a log appeared while it was read without one', async () => {
    const db = path.join(home.home, 'state_1.sqlite');
    const bin = path.join(home.home, 'fake-sqlite3');
    fs.writeFileSync(db, 'x');
    fs.writeFileSync(bin, `#!/bin/bash\ncase "$*" in *immutable*) echo x > '${db}-wal'; echo '[{"n":1}]';; *) echo '[{"n":2}]';; esac\n`, { mode: 0o755 });
    expect(await queryReadOnly(db, 'q', bin)).toEqual([{ n: 2 }]);
  });

  it('is not believed when a column it needs is gone', async () => {
    table();
    const { cwd: _gone, ...renamed } = row(1);
    const l = await readHomeSessions(home, {}, readDeps([renamed]));
    expect(l.sessions).toEqual([]);
    expect(l.warnings).toEqual([expect.stringMatching(/"main" could not be read.*no column cwd.*no codex/)]);
  });
});

describe('which source answers', () => {
  const stored = (n: number, over = {}) => ({
    id: id(n), name: null, preview: 'fix it', source: 'vscode', threadSource: 'user', originator: 'codex-tui', cwd: project,
    createdAt: 5, updatedAt: 10 + n, path: rollout(n), gitInfo: { branch: 'topic' }, model: 'm', ...over,
  });

  it('a running daemon, page by page, and no second server', async () => {
    table();
    const srv = server((_m, p) => (p.cursor ? { data: [stored(1)], nextCursor: null } : { data: [stored(2)], nextCursor: 'c' }));
    const l = await readHomeSessions(home, {}, readDeps(new Error('the table was read'), { socketOf: () => '/s', connect: async () => srv.rpc }));
    expect(l.warnings).toEqual([]);
    expect(l.sessions.map((s) => [s.sessionId, s.title, s.branch, s.lastActivityMs])).toEqual([
      [id(2), 'fix it', 'topic', 12_000],
      [id(1), 'fix it', 'topic', 11_000],
    ]);
    expect(srv.asked.map(([m, p]) => [m, p.archived, p.sourceKinds, p.cursor])).toEqual([
      ['thread/list', false, undefined, undefined],
      ['thread/list', false, undefined, 'c'],
    ]);
    expect(srv.closed()).toBe(1);
    // Without it Codex lists only the provider in its config.
    expect(srv.asked[0][1].modelProviders).toEqual([]);
  });

  it('every kind: the other sources and the archived ones too', async () => {
    const srv = server((_m, p) => ({ data: [p.archived ? stored(2) : stored(1, { source: { subAgent: 'review' } })] }));
    const l = await readHomeSessions(home, { everyKind: true }, readDeps([], { socketOf: () => '/s', connect: async () => srv.rpc }));
    expect(l.sessions.map((s) => [s.sessionId, s.kind, s.archived])).toEqual([[id(1), 'subagent', false], [id(2), 'interactive', true]]);
    expect(srv.asked[0][1].sourceKinds).toContain('exec');
  });

  it('without a daemon the table; a server of our own only when that fails', async () => {
    table();
    const srv = server(() => ({ data: [stored(1)] }));
    let started = 0;
    const start = async () => {
      started++;
      return srv.rpc;
    };
    expect((await readHomeSessions(home, {}, readDeps([row(3)], { start }))).sessions.map((s) => s.sessionId)).toEqual([id(3)]);
    expect(started).toBe(0);
    expect((await readHomeSessions(home, {}, readDeps(new Error('no such table'), { start }))).sessions.map((s) => s.sessionId)).toEqual([id(1)]);
    expect([started, srv.closed()]).toEqual([1, 1]);
  });

  it('the socket of a daemon that ended is no daemon', async () => {
    table();
    const srv = server(() => ({ data: [stored(1)] }));
    const gone = { socketOf: () => '/s', connect: async () => Promise.reject(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), start: async () => srv.rpc };
    expect((await readHomeSessions(home, {}, readDeps(new Error('locked'), gone))).sessions).toHaveLength(1);
    const said = server(() => ({ data: [] }));
    expect(await readCodexMessages({ home, sessionId: id(1) }, 1, readDeps([], { ...gone, start: async () => said.rpc }))).toEqual([]);
  });

  it('a daemon that does not answer: the table, and still no second server', async () => {
    table();
    const start = async () => {
      throw new Error('started a second server');
    };
    const l = await readHomeSessions(home, {}, readDeps([row(3)], { socketOf: () => '/s', start }));
    expect(l).toMatchObject({ sessions: [{ sessionId: id(3) }], warnings: [] });
    const none = await readHomeSessions(home, {}, readDeps(new Error('locked'), { socketOf: () => '/s', start }));
    expect(none.warnings[0]).toMatch(/refused.*locked/);
    expect(none.warnings[0]).not.toMatch(/second/);
  });

  it('a home that never ran Codex is empty, starts nothing and warns of nothing', async () => {
    expect(await readCodexSessions([home, work], {}, readDeps(new Error('x')))).toEqual({ sessions: [], warnings: [] });
  });
});

describe('what was said', () => {
  const turn = (n: number) => ({
    startedAt: n * 10,
    completedAt: n * 10 + 5,
    items: [
      { type: 'userMessage', content: [{ type: 'text', text: `q${n}` }, { type: 'image' }, { type: 'text', text: 'more' }] },
      { type: 'commandExecution', command: 'ls' },
      { type: 'agentMessage', text: `a${n}`, phase: 'final_answer' },
    ],
  });

  it('is what the person wrote and the answer, with their times', () => {
    expect(messagesOfTurn(turn(1))).toEqual([
      { role: 'user', text: 'q1\nmore', timestamp: '1970-01-01T00:00:10.000Z' },
      { role: 'assistant', text: 'a1', timestamp: '1970-01-01T00:00:15.000Z' },
    ]);
    for (const odd of [null, {}, { items: [null, { type: 'userMessage' }, { type: 'agentMessage', text: 3 }] }]) expect(messagesOfTurn(odd)).toEqual([]);
  });

  it('comes oldest first, over as many pages as it takes', async () => {
    const srv = server((_m, p) => (p.cursor ? { data: [turn(1)] } : { data: [turn(3), turn(2)], nextCursor: 'c' }));
    const read = (count: number) => readCodexMessages({ home, sessionId: id(1) }, count, readDeps([], { start: async () => srv.rpc }));
    expect((await read(5)).map((m) => m.text.slice(0, 2))).toEqual(['a1', 'q2', 'a2', 'q3', 'a3']);
    expect((await read(2)).map((m) => m.text.slice(0, 2))).toEqual(['q3', 'a3']);
    // Never `thread/resume`: that would load the thread.
    expect(new Set(srv.asked.map(([m]) => m))).toEqual(new Set(['thread/turns/list']));
  });
});

describe('a Codex server of our own', () => {
  const script = (body: string) => {
    const f = path.join(home.home, 'codex');
    fs.writeFileSync(f, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    return f;
  };

  it('answers over its pipes, skips what is no answer, and is gone after close', async () => {
    const pidFile = path.join(home.home, 'pid');
    const bin = script(
      `echo $$ > '${pidFile}'; echo "$CODEX_HOME $*" > '${pidFile}.args'\n` +
        `while read -r l; do case "$l" in *'"initialize"'*) echo 'log line'; echo '{"method":"x"}'; echo '{"id":1,"result":{"ok":1}}';; ` +
        `*thread/list*) echo '{"id":2,"method":"ask"}'; echo '{"id":2,"result":{"data":[]}}';; *nope*) echo '{"id":3,"error":{"message":"no such method"}}';; esac; done`,
    );
    // How long is not what this is about: a shell can take seconds to start or to end.
    const rpc = await startCodexServer(home.home, { bin, timeoutMs: 60_000 });
    expect(rpc.info).toEqual({ ok: 1 });
    expect(await rpc.request('thread/list', {})).toEqual({ data: [] });
    await expect(rpc.request('nope', {})).rejects.toThrow('no such method');
    expect(fs.readFileSync(`${pidFile}.args`, 'utf-8')).toBe(`${home.home} app-server --listen stdio:// -c mcp_servers={}\n`);
    rpc.close();
    await expect(rpc.request('x', {})).rejects.toThrow();
    const pid = Number(fs.readFileSync(pidFile, 'utf-8'));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 60_000 });
  }, 120_000);

  it('one that ends, says nothing, or is not there: an error', async () => {
    await expect(startCodexServer(home.home, { bin: script('exit 3') })).rejects.toThrow();
    await expect(startCodexServer(home.home, { bin: script('sleep 5'), timeoutMs: 100 })).rejects.toThrow(/timed out/);
    await expect(startCodexServer(home.home, { bin: '/no/codex' })).rejects.toThrow();
    await expect(startCodexServer(home.home, { bin: null })).rejects.toThrow(/PATH/);
  });
});

const thread = (n: number, status = 'idle') => ({
  home, id: id(n), name: null, cwd: project, status, activeFlags: [], preview: '', updatedAt: 0,
});

describe('running and resuming', () => {
  it('a daemon that did not answer means "not known", never "not running"', () => {
    const s = { home, sessionId: id(1) };
    expect(runningStateOf(s, new Map([[home.home, { asked: true, threads: [thread(1)], held: [], unread: [] }]])).state).toBe('running');
    expect(runningStateOf(s, new Map([[home.home, { asked: true, threads: [thread(1, 'notLoaded')], held: [], unread: [] }]])).state).toBe('stopped');
    expect(runningStateOf(s, new Map([[home.home, { asked: false, threads: [], held: [], unread: [] }]])).state).toBe('unknown');
    expect(runningStateOf(s, new Map()).state).toBe('unknown');
  });

  it('open in a Codex app: running, but not reachable', () => {
    const app = new Map([[home.home, { asked: true, threads: [] as any[], held: [id(1)], unread: [] }]]);
    expect(runningStateOf({ home, sessionId: id(1) }, app)).toMatchObject({ state: 'running', reachable: false });
    expect(runningStateOf({ home, sessionId: id(2) }, app).state).toBe('stopped');
  });

  it("names the thread's own home and folder, quoted for the shell", () => {
    expect(codexResumeCommand({ home: work, sessionId: id(1), project: '/tmp/a b' })).toBe(
      `cd '/tmp/a b' && CODEX_HOME='${work.home.replace("'", "'\\''")}' command codex resume ${id(1)}`,
    );
    expect(codexResumeCommand({ home, sessionId: '$(x)', project: '' })).toBeNull();
  });
});

describe('readRunningCodexThreads', () => {
  const lock = (n: number) => {
    const dir = path.join(home.home, 'thread-writer-locks');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.coordination.lock'), '');
    fs.writeFileSync(path.join(dir, `${id(n)}.lock`), '');
  };
  const rpc = (over: (m: string, p: any) => unknown) => ({
    info: {}, close: () => undefined, request: async (m: string, p: any) => over(m, p),
  });
  const read = async (over: Partial<CodexRunningDeps>) =>
    (await readRunningCodexThreads([home], {
      socketOf: () => null, connect: async () => Promise.reject(new Error('x')), openFiles: async () => [], ...over,
    })).get(home.home)!;

  it('a held lock is a running thread, a file nobody holds is not', async () => {
    lock(1);
    lock(2);
    const r = await read({ openFiles: async (f) => f.filter((x) => x.includes(id(2))).map((x) => `/private${x}`) });
    expect(r).toEqual({ asked: true, threads: [], held: [id(2)], unread: [] });
  });

  it('nothing could tell: not known', async () => {
    const dead = { socketOf: () => '/s' };
    expect((await read(dead)).asked).toBe(false); // no locks, and the daemon refused
    lock(1);
    expect((await read(dead)).asked).toBe(true); // the locks tell
    const noLsof = { openFiles: async () => Promise.reject(new Error('ENOENT')) };
    expect((await read({ ...dead, ...noLsof })).asked).toBe(false);
    // Without a daemon, and also with one: it does not know what an app has open.
    expect((await read(noLsof)).asked).toBe(false);
    const daemon = { socketOf: () => '/s', connect: async () => rpc(() => ({ data: [] })) as any };
    expect((await read({ ...daemon, ...noLsof })).asked).toBe(false);
  });

  it('nothing to ask (an older Codex, no daemon, or the socket of one that ended): not running', async () => {
    expect((await read({})).asked).toBe(true);
    const gone = { socketOf: () => '/s', connect: async () => Promise.reject(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })) };
    expect((await read(gone)).asked).toBe(true);
  });

  it('a loaded thread the daemon says nothing more about still counts as open', async () => {
    const r = await read({
      socketOf: () => '/s',
      connect: async () => rpc((m) => {
        if (m === 'thread/loaded/list') return { data: [id(1)] };
        throw new Error('timed out');
      }) as any,
    });
    expect(r).toEqual({ asked: true, threads: [], held: [], unread: [id(1)] });
    expect(runningStateOf({ home, sessionId: id(1) }, new Map([[home.home, r]])).state).toBe('running');
  });

  it('a daemon that falls silent is left after its time, not once per thread', async () => {
    vi.useFakeTimers();
    try {
      // As the real client: a request waits 5 s, and fails at once when closed.
      let closed = false;
      const waiting = new Set<() => void>();
      const silent = {
        info: {},
        close: () => { closed = true; waiting.forEach((f) => f()); },
        request: async (m: string) => {
          if (m === 'thread/loaded/list') return { data: Array.from({ length: 30 }, (_x, i) => id(i)) };
          if (closed) throw new Error('connection closed');
          return new Promise((_r, reject) => { const f = () => reject(new Error('gone')); waiting.add(f); setTimeout(f, 5000); });
        },
      };
      let r: any;
      void read({ socketOf: () => '/s', connect: async () => silent as any }).then((x) => (r = x));
      await vi.advanceTimersByTimeAsync(DAEMON_READ_MS + 1);
      expect(r?.unread).toHaveLength(30);
    } finally {
      vi.useRealTimers();
    }
  });

  it.skipIf(!fs.existsSync('/usr/sbin/lsof'))('lsof names the files that are open', async () => {
    lock(1);
    lock(2);
    const file = (n: number) => path.join(home.home, 'thread-writer-locks', `${id(n)}.lock`);
    const fd = fs.openSync(file(1), 'r');
    try {
      expect((await openFilesByLsof([file(1), file(2)])).map((f) => path.basename(f))).toEqual([`${id(1)}.lock`]);
    } finally {
      fs.closeSync(fd);
    }
    await expect(openFilesByLsof([file(1)], '/no/lsof')).rejects.toThrow();
  });
});

describe('codev session … for Codex', () => {
  const run = async (argv: string[], over: Partial<CodexCliDeps> = {}, rows: Record<string, unknown>[] = [row(1), row(2, { name: 'Billing' })]) => {
    table();
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCodexSessionCli(argv, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      cwd: () => project,
      homes: () => [home, work],
      read: (homes, opts) => readCodexSessions(homes, opts, readDeps(rows)),
      messages: async (t, n) => [{ role: 'assistant', text: `${t.sessionId} ${n}`, timestamp: null }],
      running: async () => new Map([home, work].map((h) => [h.home, { asked: true, threads: [], held: [], unread: [] }])),
      ...over,
    });
    return { code, out, err, json: () => JSON.parse(out[0]) };
  };
  const running = (n: number) => ({
    running: async () => new Map([[home.home, { asked: true, threads: [thread(n, 'active')], held: [], unread: [] }], [work.home, { asked: true, threads: [], held: [], unread: [] }]]),
  });

  it('takes only what names Codex', () => {
    for (const yes of [['list', '--codex'], ['session', 'ls', '--pretty', '--codex'], ['show', 'codex:x'], ['view', '--last', '3', 'codex:x'], ['resume', 'codex:main/x']]) {
      expect(isCodexCommand(yes)).toBe(true);
    }
    for (const no of [['list'], ['show', 'codex'], ['show', 'my', 'codex:x'], ['show', '--', 'codex:x'], ['send', 'codex:x', 'hi'], ['view', '--last', 'codex:x', 'title'], []]) {
      expect(isCodexCommand(no)).toBe(false);
    }
  });

  it('lists newest first, and what it leaves out on request', async () => {
    const rows = [row(1), row(2), row(3, { source: 'exec' }), row(4, { source: '{"subagent":"x"}' }), row(5, { archived: 1 }), row(6, { originator: 'Claude Code' })];
    const r = await run(['list', '--codex'], running(1), rows);
    expect(r.json()).toMatchObject({ total: 2 });
    expect(r.json().sessions.map((s: any) => [s.sessionId, s.live, s.status, s.sendTo])).toEqual([
      [id(2), false, null, null],
      [id(1), true, 'active', `codex:main/${id(1)}`],
    ]);
    expect((await run(['list', '--codex', '--every-kind'], {}, rows)).json()).toMatchObject({ total: 6 });
    expect((await run(['list', '--codex', '--live'], running(1), rows)).json().sessions).toHaveLength(1);
  });

  it('a thread whose state is not known is in neither --live nor --not-live', async () => {
    const silent = { running: async () => new Map([[home.home, { asked: false, threads: [], held: [], unread: [] }]]) };
    expect((await run(['list', '--codex'], silent)).json().sessions[0].live).toBeNull();
    expect((await run(['list', '--codex', '--live'], silent)).json().total).toBe(0);
    expect((await run(['list', '--codex', '--not-live'], silent)).json().total).toBe(0);
  });

  it('filters by folder and account', async () => {
    const rows = [row(1), row(2, { cwd: '/elsewhere' })];
    expect((await run(['list', '--codex', '--path', '.'], {}, rows)).json().sessions.map((s: any) => s.sessionId)).toEqual([id(1)]);
    expect((await run(['list', '--codex', '--account', 'work'], {}, rows)).json().total).toBe(0);
    expect((await run(['list', '--codex', '--account', 'nope'])).code).toBe(2);
  });

  it('finds a thread by title, id prefix, account and folder; a hidden kind only when nothing else fits', async () => {
    const rows = [row(1, { name: 'Billing' }), row(2, { name: 'Billing', source: 'exec' }), row(3, { name: 'other', source: 'exec', cwd: '/e' })];
    const ids = async (t: string) => (await run(['show', t], {}, rows)).json().sessions.map((s: any) => s.sessionId);
    expect(await ids('codex:billing')).toEqual([id(1)]);
    expect(await ids('codex:main/billing')).toEqual([id(1)]);
    expect(await ids(`codex:${id(2)}`)).toEqual([id(2)]);
    expect(await ids('codex:other')).toEqual([id(3)]);
    expect(await ids('codex:.')).toEqual([id(1)]);
    expect(await ids('codex:/e')).toEqual([id(3)]); // only a hidden kind there
  });

  it('a title that looks like a path is found, but only as the whole title', async () => {
    const rows = [row(1, { name: '.NET upgrade' }), row(2, { name: 'why /no/such fails' })];
    expect((await run(['show', 'codex:.NET upgrade'], {}, rows)).json().sessions[0].sessionId).toBe(id(1));
    expect((await run(['show', 'codex:/no/such'], {}, rows)).code).toBe(1);
  });

  it('after `--` everything is the title', async () => {
    const r = await run(['show', 'codex:', '--', '--pretty'], {}, [row(1, { name: '--pretty' })]);
    expect(r.json().sessions[0].sessionId).toBe(id(1));
  });

  it('show gives a resume command only where resume would', async () => {
    const cmd = async (over: Partial<CodexCliDeps>, r: Record<string, unknown> = {}) => (await run(['show', `codex:${id(2)}`], over, [row(2, r)])).json().sessions[0].resumeCommand;
    expect(await cmd({})).toMatch(/codex resume/);
    expect(await cmd(running(2))).toBeNull();
    expect(await cmd({ running: async () => new Map([[home.home, { asked: false, threads: [], held: [], unread: [] }]]) })).toBeNull();
    for (const r of [{ archived: 1 }, { rollout_path: '/gone.jsonl' }, { cwd: '/no/such/folder' }]) expect(await cmd({}, r)).toBeNull();
  });

  it('with an account that could not be read, resume wants the exact thread', async () => {
    const part = { read: async (homes: any, opts: any) => ({ ...(await readCodexSessions(homes, opts, readDeps([row(2, { name: 'Billing' })]))), warnings: ['Codex account "work" could not be read'] }) };
    const vague = await run(['resume', 'codex:Billing'], part);
    expect([vague.code, vague.out]).toEqual([1, []]);
    expect(vague.err.join('\n')).toContain(`codev session resume 'codex:main/${id(2)}'`);
    expect((await run(['resume', `codex:${id(2)}`], part)).code).toBe(0);
    expect((await run(['resume', 'codex:main/Billing'], part)).code).toBe(0);
    expect((await run(['view', 'codex:Billing'], part)).code).toBe(0); // it reads only, and warns
    const cmd = async (t: string) => (await run(['show', t], part)).json().sessions[0].resumeCommand;
    expect(await cmd('codex:Billing')).toBeNull();
    expect(await cmd('codex:main/Billing')).toMatch(/codex resume/);
  });

  it('finds an account-qualified title', async () => {
    const rows = [row(1, { name: 'Billing' })];
    const none = await run(['show', 'codex:work/billing'], {}, rows);
    expect([none.code, none.out]).toEqual([1, []]);
  });

  it('view prints the last messages', async () => {
    expect((await run(['view', '--last', '1', 'codex:billing'], {}, [row(1, { name: 'Billing' })])).json().messages).toEqual([
      { role: 'assistant', text: `${id(1)} 1`, timestamp: null },
    ]);
  });

  it('resume prints the command alone on stdout', async () => {
    const r = await run(['resume', 'codex:Billing']);
    expect(r.code).toBe(0);
    expect(r.out).toEqual([`cd '${project}' && CODEX_HOME='${home.home}' command codex resume ${id(2)}`]);
  });

  it('resume opens nothing that runs, may run, is archived, ambiguous, or has no folder', async () => {
    const cases: [string, Partial<CodexCliDeps>, Record<string, unknown>[] | undefined, RegExp][] = [
      ['codex:Billing', running(2), undefined, /is running.*codev session send 'codex:main/],
      ['codex:Billing', { running: async () => new Map([[home.home, { asked: false, threads: [], held: [], unread: [] }]]) }, undefined, /could not say/],
      ['codex:Billing', { running: async () => new Map([[home.home, { asked: true, threads: [], held: [id(2)], unread: [] }]]) }, undefined, /open in another Codex/],
      ['codex:Billing', {}, [row(2, { name: 'Billing', archived: 1 })], /archived.*unarchive/],
      ['codex:b', {}, [row(1, { name: 'ab' }), row(2, { name: 'bc' })], /not guessing/],
      ['codex:Billing', {}, [row(2, { name: 'Billing', cwd: '/no/such/folder' })], /folder no longer exists/],
      ['codex:Billing', {}, [row(2, { name: 'Billing', cwd: rollout(9) })], /folder no longer exists/],
      ['codex:Billing', {}, [row(2, { name: 'Billing', rollout_path: '/gone.jsonl' })], /transcript is gone/],
      ['codex:nothing', {}, undefined, /No Codex thread matches/],
    ];
    for (const [target, over, rows, why] of cases) {
      const r = await run(['resume', target], over, rows);
      expect(r.code).not.toBe(0);
      expect(r.out).toEqual([]);
      expect(r.err.join('\n')).toMatch(why);
    }
  });

  it('a warning goes to stderr, never into the answer', async () => {
    const r = await run(['list', '--codex'], { read: async () => ({ sessions: [], warnings: ['half of it'] }) });
    expect(r.json().total).toBe(0);
    expect(JSON.parse(r.err[0])).toEqual({ warning: 'half of it' });
  });

  it('an unknown option is refused, not ignored', async () => {
    expect((await run(['resume', '--force', 'codex:Billing'])).code).toBe(2);
    expect((await run(['list', '--codex', '--limit', '0'])).code).toBe(2);
    expect((await run(['list', '--codex', '--path', '--pretty'])).code).toBe(2);
  });
});
