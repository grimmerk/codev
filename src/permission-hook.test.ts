/**
 * The permission hook end to end, on temp files: the real zsh script run as
 * Claude Code runs it (hook input on stdin, decision on stdout), against a
 * real PermissionServer on a Unix socket. Plus the settings.json install and
 * removal. Nothing here touches the real ~/.claude.
 *
 * What must hold: the hook prints a decision only when the pill decided that
 * exact request; in every other case it prints nothing (Claude Code then
 * shows its own prompt), and with no CodeV listening it returns at once.
 */
import { spawn } from 'child_process';
import * as net from 'net';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  answerOutput,
  decisionOutput,
  HOOK_TIMEOUT_SEC,
  MAX_REQUEST_BYTES,
  PermissionBroker,
  type PendingView,
} from './permission-approval';
import {
  installPermissionHookAt,
  isPermissionHookRegistered,
  PERMISSION_HOOK_SCRIPT,
  permissionHookScript,
  permissionSocketPath,
  removePermissionHookAt,
} from './permission-hook';
import { PermissionServer, type PermissionServerDeps, pidsThatAsked, prepareSocketDir } from './permission-server';

let tmp: string;
let script: string;

beforeEach(() => {
  // Short path: a Unix socket path is limited to ~104 bytes on macOS.
  tmp = fs.mkdtempSync(path.join('/tmp', 'cvp-'));
  script = path.join(tmp, 'hook.sh');
  fs.writeFileSync(script, PERMISSION_HOOK_SCRIPT, { mode: 0o755 });
});

/** Servers and hook processes a test started: stopped even when it fails. */
const servers: PermissionServer[] = [];
const children: ReturnType<typeof spawn>[] = [];

afterEach(async () => {
  for (const c of children.splice(0)) if (c.exitCode === null) c.kill('SIGKILL');
  for (const s of servers.splice(0)) await s.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const hookInput = (over: Record<string, unknown> = {}) =>
  JSON.stringify(
    {
      session_id: 'sess-1',
      transcript_path: path.join(tmp, 't.jsonl'),
      cwd: tmp,
      permission_mode: 'default',
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'echo "hi"\nls' },
      ...over,
    },
    null,
    2, // pretty, with raw newlines: the hook must flatten it
  );

/** The hook script for `sock` (the installed one has codev.sock written in). */
let scriptSeq = 0;
const scriptFor = (sock: string): string => {
  const p = path.join(tmp, `hook-${++scriptSeq}.sh`);
  fs.writeFileSync(p, permissionHookScript(sock), { mode: 0o755 });
  return p;
};

/** Run the hook as Claude Code does. */
const runHook = (sock: string, input = hookInput()) =>
  new Promise<{ code: number | null; out: string; ms: number }>((resolve) => {
    const t0 = Date.now();
    const p = spawn(scriptFor(sock), []);
    children.push(p);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('exit', (code) => resolve({ code, out, ms: Date.now() - t0 }));
    // The hook may end before it has read this: EPIPE then, and that is fine.
    p.stdin.on('error', () => undefined);
    p.stdin.end(input);
  });

const startServer = async (over: number | Pick<PermissionServerDeps, 'pidsOf' | 'isAlive'> = 10_000) => {
  const holdMs = typeof over === 'number' ? over : 10_000;
  const sock = path.join(tmp, 's', 'codev.sock');
  const views: PendingView[][] = [];
  const waiters: ((v: PendingView[]) => void)[] = [];
  const broker = new PermissionBroker({
    now: () => Date.now(),
    randomHex: () => Math.random().toString(16).slice(2).padEnd(32, '0'),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    onChange: (v) => {
      views.push(v);
      if (v.length > 0) waiters.splice(0).forEach((w) => w(v));
    },
    holdMs,
  });
  const server = new PermissionServer({ socketPath: sock, broker, ...(typeof over === 'number' ? {} : over) });
  servers.push(server);
  await server.start();
  const nextPending = () => new Promise<PendingView[]>((r) => waiters.push(r));
  return { sock, broker, server, views, nextPending };
};

describe('pidsThatAsked', () => {
  const regs = [
    { pid: 1, sessionId: 's', accountDir: '/h/.claude' },
    { pid: 2, sessionId: 's', accountDir: '/h/.claude-side' },
    { pid: 3, sessionId: 'other', accountDir: '/h/.claude' },
  ];
  const real = (p: string) => p.replace('/h/link', '/h/.claude-side');

  it('only the processes of the account whose transcript the request names', () => {
    expect(pidsThatAsked(regs, 's', '/h/.claude/projects/p/s.jsonl', real)).toEqual([1]);
    expect(pidsThatAsked(regs, 's', '/h/.claude-side/projects/p/s.jsonl', real)).toEqual([2]);
    expect(pidsThatAsked(regs, 's', '/h/link/projects/p/s.jsonl', real)).toEqual([2]);
    // No account fits: nobody is taken for the one that asked, and so nobody for ended.
    expect(pidsThatAsked(regs, 's', '/elsewhere/s.jsonl', real)).toEqual([]);
    expect(pidsThatAsked(regs, 's', '', real)).toEqual([1, 2]);
  });
});

describe('the hook against a real socket', () => {
  const QUESTION = {
    tool_name: 'AskUserQuestion',
    tool_input: {
      questions: [
        { question: '要用哪個顏色？ "a" \\ \'b\'', header: '顏色', multiSelect: false, options: [{ label: '紅', description: 'line\nbreak' }, { label: '藍' }] },
      ],
    },
  };

  it('passes an answer on whole: other scripts, quotes, line breaks', async () => {
    const s = await startServer();
    const pending = s.nextPending();
    const run = runHook(s.sock, hookInput(QUESTION));
    const [p] = await pending;
    expect(p.questions).toHaveLength(1);
    const own = '都不要，用「teal」\nit\'s $HOME `x` \\n 😀';
    expect(s.broker.decide(p.id, p.sessionId, p.nonce, 'answer', [{ picked: [], text: own }])).toBe('applied');
    const { out } = await run;
    const input = JSON.parse(out).hookSpecificOutput.decision.updatedInput;
    expect(input).toEqual({ ...QUESTION.tool_input, answers: { [QUESTION.tool_input.questions[0].question]: own } });
  });

  it('a session that was killed leaves its hook waiting: the card goes within a second or two', async () => {
    const s = await startServer({ pidsOf: () => [1], isAlive: () => alive });
    let alive = true;
    const pending = s.nextPending();
    const run = runHook(s.sock, hookInput(QUESTION));
    const [p] = await pending;
    alive = false;
    expect((await run).out).toBe('');
    expect(s.broker.ended(p.id)).toBe('session-ended');
  });

  it('a question stopped in the pill prints the deny that ends the turn', async () => {
    const s = await startServer();
    const pending = s.nextPending();
    const run = runHook(s.sock, hookInput(QUESTION));
    const [p] = await pending;
    s.broker.decide(p.id, p.sessionId, p.nonce, 'deny');
    expect((await run).out).toBe(decisionOutput('deny', true) + '\n');
  });

  it('drops a changed input for any other tool, and an answer that is cut off', async () => {
    const answer = answerOutput({ questions: [{ question: 'q' }] }, { q: 'a' });
    const sock = path.join(tmp, 'raw.sock');
    let line = answer;
    const server = net.createServer((c) => c.on('data', () => c.end(`${line}\n`)));
    await new Promise<void>((r) => server.listen(sock, () => r()));
    try {
      expect((await runHook(sock, hookInput(QUESTION))).out).toBe(`${answer}\n`);
      const bash = { tool_input: { command: 'x', note: '"tool_name":"AskUserQuestion"' } };
      expect((await runHook(sock, hookInput(bash))).out).toBe('');
      line = answer.slice(0, -1);
      expect((await runHook(sock, hookInput(QUESTION))).out).toBe('');
      line = answer.replace('"questions":[', '"command":[');
      expect((await runHook(sock, hookInput(QUESTION))).out).toBe('');
    } finally {
      server.close();
    }
  });

  it('prints the allow decision the pill made for this request', async () => {
    const s = await startServer();
    const run = runHook(s.sock);
    const [p] = await s.nextPending();
    expect(p.sessionId).toBe('sess-1');
    expect(p.toolName).toBe('Bash');
    expect(p.preview.lines).toEqual(['echo "hi"', 'ls']);
    expect(s.broker.decide(p.id, p.sessionId, p.nonce, 'allow')).toBe('applied');
    const r = await run;
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(decisionOutput('allow'));
    await s.server.stop();
  });

  it('prints the deny decision', async () => {
    const s = await startServer();
    const run = runHook(s.sock);
    const [p] = await s.nextPending();
    s.broker.decide(p.id, p.sessionId, p.nonce, 'deny');
    expect((await run).out.trim()).toBe(decisionOutput('deny'));
    await s.server.stop();
  });

  it('prints nothing for a wrong nonce, and the request stays pending', async () => {
    const s = await startServer(1500);
    const run = runHook(s.sock);
    const [p] = await s.nextPending();
    expect(s.broker.decide(p.id, p.sessionId, 'f'.repeat(32), 'allow')).toBe('wrong-nonce');
    expect(s.broker.list()).toHaveLength(1);
    const r = await run; // ends by the 1.5 s hold
    expect(r.out).toBe('');
    await s.server.stop();
  });

  it('prints nothing when the hold runs out', async () => {
    const s = await startServer(800);
    const r = await runHook(s.sock);
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
    expect(r.ms).toBeGreaterThanOrEqual(700);
    expect(s.broker.list()).toHaveLength(0);
    await s.server.stop();
  });

  it('prints nothing once the terminal answered (a tool result in the transcript)', async () => {
    const s = await startServer();
    const transcript = path.join(tmp, 't.jsonl');
    fs.writeFileSync(transcript, '{"type":"assistant"}\n');
    const run = runHook(s.sock);
    const [p] = await s.nextPending();
    fs.appendFileSync(transcript, '{"type":"user","message":{"content":[{"type":"tool_result"}]}}\n');
    const r = await run; // the server polls the transcript every second
    expect(r.out).toBe('');
    expect(r.ms).toBeLessThan(5000);
    // The pill's click comes too late: nothing is applied.
    expect(s.broker.decide(p.id, p.sessionId, p.nonce, 'allow')).toBe('no-such-request');
    await s.server.stop();
  });

  it('learns the id from the very first record of a transcript read from its start', async () => {
    const s = await startServer(3000);
    const transcript = path.join(tmp, 't.jsonl');
    const use = (id: string, input: object) =>
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input }] } }) + '\n';
    const res = (id: string) =>
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } }) + '\n';
    // This call's tool_use is the transcript's first line.
    fs.writeFileSync(transcript, use('toolu_me', { command: 'echo "hi"\nls' }) + use('toolu_other', { command: 'ls' }));
    const run = runHook(s.sock);
    const [p] = await s.nextPending();
    fs.appendFileSync(transcript, res('toolu_other'));
    await new Promise((r) => setTimeout(r, 1500));
    expect(s.broker.list()).toHaveLength(1);
    s.broker.decide(p.id, p.sessionId, p.nonce, 'deny');
    expect((await run).out.trim()).toBe(decisionOutput('deny'));
  });

  it("keeps the card when a parallel call's result lands, using the tool_use written before the hook", async () => {
    const s = await startServer(3000);
    const transcript = path.join(tmp, 't.jsonl');
    const use = (id: string, input: object) =>
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input }] } }) + '\n';
    const res = (id: string) =>
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } }) + '\n';
    // Both calls' tool_use records are already in the transcript.
    fs.writeFileSync(transcript, use('toolu_other', { command: 'ls' }) + use('toolu_me', { command: 'echo "hi"\nls' }));
    const run = runHook(s.sock);
    const [p] = await s.nextPending();
    fs.appendFileSync(transcript, res('toolu_other'));
    await new Promise((r) => setTimeout(r, 1500)); // one transcript poll
    expect(s.broker.list()).toHaveLength(1);
    expect(s.broker.decide(p.id, p.sessionId, p.nonce, 'allow')).toBe('applied');
    expect((await run).out.trim()).toBe(decisionOutput('allow'));
    await s.server.stop();
  });

  it('prints nothing when the feature is turned off while it waits', async () => {
    const s = await startServer();
    const run = runHook(s.sock);
    await s.nextPending();
    await s.server.stop();
    expect((await run).out).toBe('');
    expect(fs.existsSync(s.sock)).toBe(false);
  });

  it('returns at once with nothing when no CodeV listens', async () => {
    const r = await runHook(path.join(tmp, 'nobody.sock'));
    expect(r).toMatchObject({ code: 0, out: '' });
    expect(r.ms).toBeLessThan(1500);
  });

  it('returns at once with nothing on a socket file nobody listens on (CodeV crashed)', async () => {
    // A process that listens and is then killed leaves its socket file.
    const sock = path.join(tmp, 'crashed.sock');
    const child = spawn(process.execPath, [
      '-e',
      `require('net').createServer().listen(${JSON.stringify(sock)}, () => console.log('up'))`,
    ]);
    await new Promise<void>((r) => child.stdout.once('data', () => r()));
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    expect(fs.lstatSync(sock).isSocket()).toBe(true);
    const r = await runHook(sock);
    expect(r).toMatchObject({ code: 0, out: '' });
    expect(r.ms).toBeLessThan(1500);
  });

  it('a request that is not a PermissionRequest gets nothing', async () => {
    const s = await startServer();
    const r = await runHook(s.sock, JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'a', tool_name: 'B' }));
    expect(r.out).toBe('');
    expect(s.views.every((v) => v.length === 0)).toBe(true);
    await s.server.stop();
  });

  it('a hook killed while waiting ends its request', async () => {
    const s = await startServer();
    const p = spawn(scriptFor(s.sock), []);
    children.push(p);
    p.stdin.end(hookInput());
    await s.nextPending();
    p.kill('SIGKILL');
    for (let i = 0; i < 50 && s.broker.list().length > 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(s.broker.list()).toHaveLength(0);
    await s.server.stop();
  });
});

describe('the hook passes on only the exact decision lines', () => {
  /** A stand-in for whatever might listen on the socket, answering `reply`. */
  const fakeServer = async (reply: string) => {
    const sock = path.join(tmp, 'fake.sock');
    const srv = net.createServer((c) => {
      c.once('data', () => c.end(reply));
    });
    await new Promise<void>((r) => srv.listen(sock, () => r()));
    return { sock, close: () => new Promise<void>((r) => srv.close(() => r())) };
  };

  for (const [what, reply] of [
    ['an allow with extra fields', '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedPermissions":[{"x":1}]}}}\n'],
    ['another event name', decisionOutput('allow').replace('PermissionRequest', 'PreToolUse') + '\n'],
    ['a decision with no newline (a torn line)', decisionOutput('allow').slice(0, 40)],
  ] as const) {
    it(`drops ${what}`, async () => {
      const f = await fakeServer(reply);
      const r = await runHook(f.sock);
      expect(r.out).toBe('');
      await f.close();
    });
  }

  it('passes the exact allow and deny lines', async () => {
    for (const b of ['allow', 'deny'] as const) {
      const f = await fakeServer(decisionOutput(b) + '\n');
      expect((await runHook(f.sock)).out.trim()).toBe(decisionOutput(b));
      await f.close();
    }
  });
});

describe('the server', () => {
  it('drops a line over the size cap even when its newline arrives in the same chunk', async () => {
    const s = await startServer();
    const big = JSON.stringify({ session_id: 'a', tool_name: 'Bash', tool_input: { command: 'x'.repeat(MAX_REQUEST_BYTES) } });
    const got = await new Promise<string>((resolve) => {
      const c = net.connect(s.sock, () => c.end(big + '\n'));
      let out = '';
      c.on('data', (d) => (out += d));
      c.on('close', () => resolve(out));
    });
    expect(got).toBe('');
    expect(s.views.every((v) => v.length === 0)).toBe(true);
  });

  it('start and stop asked for in a burst end in the last state asked for', async () => {
    const s = await startServer();
    const order = [s.server.stop(), s.server.start(), s.server.stop(), s.server.start(), s.server.stop()];
    await Promise.all(order);
    expect(s.server.listening).toBe(false);
    expect(fs.existsSync(s.sock)).toBe(false);
    void s.server.stop();
    await s.server.start();
    expect(s.server.listening).toBe(true);
    expect(fs.lstatSync(s.sock).isSocket()).toBe(true);
  });
});

describe('the installed hook', () => {
  it('dials codev.sock under ~/.claude and reads no socket from the environment', () => {
    expect(PERMISSION_HOOK_SCRIPT).toContain(`SOCK='${path.join(os.homedir(), '.claude', 'codev-permission', 'codev.sock')}'`);
    expect(PERMISSION_HOOK_SCRIPT).not.toMatch(/\$\{[A-Z_]+:-/);
  });

  it('quotes a socket path holding a quote', () => {
    expect(permissionHookScript("/tmp/it's/s.sock")).toContain(`SOCK='/tmp/it'\\''s/s.sock'`);
  });
});

describe('the socket directory', () => {
  it('is made 0700 and refused when it is a symlink', () => {
    const dir = path.join(tmp, 'd');
    prepareSocketDir(dir);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    const link = path.join(tmp, 'l');
    fs.symlinkSync(dir, link);
    expect(() => prepareSocketDir(link)).toThrow(/not a directory/);
  });

  it('gives a test instance its own socket, never the installed app’s', () => {
    expect(permissionSocketPath(null, '/d')).toBe('/d/codev.sock');
    expect(permissionSocketPath('test', '/d')).toBe('/d/codev-test.sock');
    expect(permissionSocketPath('../x', '/d')).toBe('/d/codev-___x.sock');
  });
});

describe('settings.json registration', () => {
  const settingsAt = (name: string, body?: object) => {
    const p = path.join(tmp, name);
    if (body) fs.writeFileSync(p, JSON.stringify(body));
    return p;
  };
  const read = (p: string) => JSON.parse(fs.readFileSync(p, 'utf-8'));

  it('adds one PermissionRequest entry beside other hooks, idempotently', () => {
    const other = { type: 'command', command: '/other/tool.sh' };
    const a = settingsAt('a.json', {
      model: 'x',
      hooks: { PermissionRequest: [{ matcher: '', hooks: [other] }] },
    });
    const b = settingsAt('b.json'); // no file yet
    installPermissionHookAt(script, [a, b]);
    installPermissionHookAt(script, [a, b]);
    const sa = read(a);
    expect(sa.model).toBe('x');
    expect(sa.hooks.PermissionRequest).toEqual([
      { matcher: '', hooks: [other] },
      { matcher: '', hooks: [{ type: 'command', command: script, timeout: HOOK_TIMEOUT_SEC }] },
    ]);
    expect(isPermissionHookRegistered(b, script)).toBe(true);
    expect(fs.statSync(script).mode & 0o111).not.toBe(0);
  });

  it('removes only its own entry and leaves other tools alone', () => {
    const other = { type: 'command', command: '/other/tool.sh' };
    const a = settingsAt('a.json', {
      hooks: { PermissionRequest: [{ matcher: '', hooks: [other] }] },
    });
    installPermissionHookAt(script, [a]);
    expect(removePermissionHookAt(script, [a])).toBe(true);
    expect(read(a).hooks.PermissionRequest).toEqual([{ matcher: '', hooks: [other] }]);
    expect(isPermissionHookRegistered(a, script)).toBe(false);
  });

  it('drops an emptied hooks object, and leaves a file it cannot parse untouched', () => {
    const a = settingsAt('a.json', { theme: 'dark' });
    installPermissionHookAt(script, [a]);
    removePermissionHookAt(script, [a]);
    expect(read(a)).toEqual({ theme: 'dark' });
    const bad = path.join(tmp, 'bad.json');
    fs.writeFileSync(bad, '{ not json');
    expect(() => installPermissionHookAt(script, [bad])).toThrow();
    expect(fs.readFileSync(bad, 'utf-8')).toBe('{ not json');
  });
});
