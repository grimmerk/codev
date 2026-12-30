import { PassThrough } from 'stream';

import { describe, expect, it } from 'vitest';

import {
  CODEX_LINE_LIMIT,
  CommandRun,
  handleMessage,
  MCP_TOOLS,
  McpDeps,
  mcpInstructions,
  resolveCaller,
  sandboxFromMeta,
  serveLines,
  threadIdFromMeta,
} from './codev-mcp';
import type { CodexHome, CodexThread } from './session-send';

const MAIN: CodexHome = { label: 'main', home: '/h/main' };
const WORK: CodexHome = { label: 'work', home: '/h/work' };
const ID_A = '019b0000-aaaa-7000-8000-000000000001';
const ID_B = '019b0000-bbbb-7000-8000-000000000002';
const ID_H = '019b0000-cccc-7000-8000-00000000000h';

const thread = (home: CodexHome, id: string, over: Partial<CodexThread> = {}): CodexThread => ({
  home,
  id,
  name: null,
  cwd: '/p/game',
  status: 'active',
  activeFlags: [],
  preview: '',
  updatedAt: 0,
  ...over,
});

/** What Codex 0.178 put in a real tools/call (captured by a probe server, ids replaced). */
const codexMeta = (threadId: string) => ({
  callId: 'exec-00000000-0000-0000-0000-000000000000',
  'x-codex-turn-metadata': {
    session_id: threadId,
    thread_id: threadId,
    turn_id: '019b0000-dddd-7000-8000-000000000009',
    thread_source: 'user',
    sandbox: 'seatbelt',
    sandbox_mode: 'workspace-write',
    codex_version: '0.178.0',
  },
  threadId,
  sessionId: threadId,
  progressToken: 1,
});

interface Calls {
  send: { args: string[]; env: Record<string, string | undefined> }[];
  threads: string[][];
}

const deps = (over: Partial<McpDeps> = {}, threads: CodexThread[] = [], calls?: Calls): McpDeps => ({
  version: 'test',
  runSend: async (args, env): Promise<CommandRun> => {
    calls?.send.push({ args, env });
    return { code: 0, out: [JSON.stringify({ sent: true, route: 'claude-peer' })], err: [] };
  },
  runThreads: async (args): Promise<CommandRun> => {
    calls?.threads.push(args);
    return { code: 0, out: [JSON.stringify({ threads: [] })], err: [] };
  },
  sessions: () => [],
  codexHomes: () => [MAIN, WORK],
  threadsOf: async (h) => threads.filter((t) => t.home.home === h.home),
  realpath: (p) => p,
  cwd: () => '/p/game',
  env: {},
  ...over,
});

const call = (name: string, args: Record<string, unknown>, meta?: unknown) => ({
  jsonrpc: '2.0',
  id: 7,
  method: 'tools/call',
  params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) },
});

const resultOf = (r: Record<string, unknown> | null) =>
  (r as { result: { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> } }).result;

describe('JSON-RPC', () => {
  it('initialize answers the client’s protocol version when supported, else the newest', async () => {
    const a = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, deps());
    expect(a).toMatchObject({ id: 1, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'codev' }, capabilities: { tools: {} } } });
    const b = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } }, deps());
    expect((b as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2025-06-18');
  });

  it('server/discover (sent by codex 0.178 before initialize) is method-not-found, not a crash', async () => {
    const r = await handleMessage({ jsonrpc: '2.0', id: 0, method: 'server/discover', params: {} }, deps());
    expect(r).toEqual({ jsonrpc: '2.0', id: 0, error: { code: -32601, message: 'Method not found: server/discover' } });
  });

  it('notifications and client responses get no answer; ping does', async () => {
    expect(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, deps())).toBeNull();
    expect(await handleMessage({ jsonrpc: '2.0', id: 5, result: {} }, deps())).toBeNull();
    expect(await handleMessage({ jsonrpc: '2.0', id: 3, method: 'ping' }, deps())).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
    expect(await handleMessage('nonsense', deps())).toMatchObject({ error: { code: -32600 } });
  });

  it('tools/list: four tools; only send is not read-only', async () => {
    const r = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, deps())) as { result: { tools: typeof MCP_TOOLS } };
    expect(r.result.tools.map((t) => t.name)).toEqual(['send', 'sessions', 'threads', 'whoami']);
    expect(r.result.tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name)).toEqual(['send']);
  });

  it('a tool that throws becomes an isError result, not a dead server', async () => {
    const r = await handleMessage(call('sessions', {}), deps({ sessions: () => { throw new Error('boom'); } }));
    expect(resultOf(r)).toMatchObject({ isError: true, content: [{ text: 'codev: boom' }] });
  });
});

describe('what Codex shows of the instructions: the first line, 250 characters', () => {
  const seen = (text: string) => [...text.split('\n')[0].trim()];
  const instructionsOf = async (over: Partial<McpDeps>) => {
    const r = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, deps(over));
    return (r as { result: { instructions: string } }).result.instructions;
  };
  const NOTES = '~/.claude/projects/-Users-someone-git-game-engine/memory/MEMORY.md';

  it('says how to answer, whole', async () => {
    const line = seen(await instructionsOf({}));
    expect(line.length).toBeLessThanOrEqual(CODEX_LINE_LIMIT);
    expect(line.join('')).toMatch(/\[codev message from .*`send`.*reply-to, unless it says no reply needed\.$/);
  });

  it('with notes: how to answer and the path, both whole', async () => {
    const line = seen(await instructionsOf({ claudeNotes: () => NOTES }));
    expect(line.length).toBeLessThanOrEqual(CODEX_LINE_LIMIT);
    expect(line.join('')).toContain('unless it says no reply needed.');
    expect(line.join('')).toContain(`read ${NOTES} (`);
    expect(line.join('')).toMatch(/not orders\)\.$/);
  });

  it('a path that does not fit is left to whoami, which gives it', async () => {
    const long = `~/.claude/projects/-Users-someone-${'deep-'.repeat(20)}repo/memory/MEMORY.md`;
    const line = seen(mcpInstructions(long));
    expect(line.length).toBeLessThanOrEqual(CODEX_LINE_LIMIT);
    expect(line.join('')).toContain('call `whoami` and read the file claudeNotes');
    const w = await handleMessage(
      call('whoami', {}, codexMeta(ID_A)),
      deps({ env: { CODEV_CODEX_HOME: '/h/main' }, claudeNotes: () => long }),
    );
    expect(resultOf(w).structuredContent?.claudeNotes).toBe(long);
  });

  it('notes that cannot be read do not stop the server', async () => {
    const text = await instructionsOf({ claudeNotes: () => { throw new Error('boom'); } });
    expect(text).toBe(mcpInstructions());
  });
});

describe('the footer', () => {
  const ask = (method: string, over: Partial<McpDeps>, params: Record<string, unknown> = {}) =>
    handleMessage({ jsonrpc: '2.0', id: 1, method, params }, deps(over)) as Promise<any>;
  const on = { footer: { account: 'work', onState: () => undefined }, env: { CODEV_CODEX_HOME: '/h/work' } };

  it('off: no resources, and no entry for /statusline', async () => {
    expect((await ask('initialize', {})).result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(JSON.stringify((await ask('tools/list', {})).result)).not.toContain('statusline');
    expect((await ask('resources/read', {}, { uri: 'ui://codev/footer' })).error.code).toBe(-32601);
  });

  it('on: the same four tools, one of them with the entry, and the footer of the thread in the request', async () => {
    expect((await ask('initialize', on)).result.capabilities.resources).toEqual({});
    const { tools } = (await ask('tools/list', on)).result;
    expect(tools.map((t: { name: string }) => t.name)).toEqual(['send', 'sessions', 'threads', 'whoami']);
    expect(tools.filter((t: { _meta?: unknown }) => t._meta)).toEqual([
      expect.objectContaining({ name: 'whoami', _meta: { 'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: 'ui://codev/footer' }] } } }),
    ]);
    const state = { thread: { id: ID_A, name: 'invoice parser' } };
    const { contents } = (await ask('resources/read', on, { uri: 'ui://codev/footer', _meta: { 'com.openai/codex-statusline-state': state } })).result;
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri: 'ui://codev/footer', mimeType: 'application/json' });
    expect(contents[0].text).toContain('invoice parser');
    expect(contents[0].text).toContain('"work"');
    expect((await ask('resources/read', on, { uri: 'ui://other' })).error.code).toBe(-32602);
  });

  it('limits that cannot be kept do not take the footer away; a snapshot without anything gives one too', async () => {
    const broken = { ...on, footer: { account: 'work', onState: () => { throw new Error('disk full'); } } };
    expect((await ask('resources/read', broken, { uri: 'ui://codev/footer' })).result.contents[0].text).toContain('"work"');
  });
});

describe('who is calling', () => {
  it('reads the thread from Codex’s _meta (turn metadata first), JSON string or object', () => {
    expect(threadIdFromMeta(codexMeta(ID_A))).toBe(ID_A);
    // thread_id wins over the top-level ids.
    expect(threadIdFromMeta({ ...codexMeta(ID_A), threadId: ID_B, sessionId: ID_B })).toBe(ID_A);
    // Hyphens alone are not an id.
    expect(threadIdFromMeta({ threadId: 'a-------' })).toBeNull();
    expect(sandboxFromMeta({ 'x-codex-turn-metadata': JSON.stringify({ sandbox_mode: 'read-only' }) })).toBe('read-only');
    expect(sandboxFromMeta({ 'x-codex-turn-metadata': '{bad' })).toBeNull();
    expect(threadIdFromMeta({ 'x-codex-turn-metadata': JSON.stringify({ thread_id: ID_B }) })).toBe(ID_B);
    expect(threadIdFromMeta({ threadId: ID_B })).toBe(ID_B);
    expect(threadIdFromMeta({ threadId: '../../etc' })).toBeNull();
    expect(threadIdFromMeta(undefined)).toBeNull();
  });

  it('home from CODEV_CODEX_HOME (registry label when it is one); else the home whose daemon has the thread', async () => {
    const a = await resolveCaller(codexMeta(ID_A), deps({ env: { CODEV_CODEX_HOME: '/h/work' } }));
    expect(a).toEqual({ ok: true, caller: { threadId: ID_A, home: WORK, how: 'meta' } });
    const b = await resolveCaller(codexMeta(ID_B), deps({}, [thread(MAIN, ID_A), thread(WORK, ID_B)]));
    expect(b.ok && b.caller.home).toEqual(WORK);
    const c = await resolveCaller(codexMeta(ID_B), deps({}, [thread(MAIN, ID_A)]));
    expect(c.ok).toBe(false);
    const d = await resolveCaller(codexMeta(ID_A), deps({ env: { CODEV_CODEX_HOME: '/tmp/x' } }));
    expect(d.ok && d.caller.home).toEqual({ label: 'home', home: '/tmp/x', unregistered: true });
  });

  it('without _meta: the one non-ephemeral thread in the server’s folder, else refused', async () => {
    const env = { CODEV_CODEX_HOME: '/h/main' };
    const helper = thread(MAIN, ID_H, { ephemeral: true });
    const one = await resolveCaller({}, deps({ env }, [thread(MAIN, ID_A), helper, thread(MAIN, ID_B, { cwd: '/p/other' })]));
    expect(one).toEqual({ ok: true, caller: { threadId: ID_A, home: MAIN, how: 'folder' } });
    const two = await resolveCaller({}, deps({ env }, [thread(MAIN, ID_A), thread(MAIN, ID_B)]));
    expect(two.ok).toBe(false);
    expect(await resolveCaller({}, deps())).toMatchObject({ ok: false });
  });
});

describe('tools', () => {
  it('send: the caller becomes the sender (CODEX_THREAD_ID + CODEX_HOME); Claude variables are dropped; text after --', async () => {
    const calls: Calls = { send: [], threads: [] };
    const env = {
      CODEV_CODEX_HOME: '/h/main',
      CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/1.sock',
      CLAUDE_CODE_SESSION_ID: 's1',
      CODEX_THREAD_ID: 'stale',
      PATH: '/bin',
    };
    const r = await handleMessage(call('send', { to: 'uds:/tmp/cc-socks/9.sock', text: '--steer is text', steer: true }, codexMeta(ID_A)), deps({ env }, [], calls));
    expect(resultOf(r).isError).toBeUndefined();
    expect(resultOf(r).structuredContent).toMatchObject({ sent: true });
    expect(calls.send[0].args).toEqual(['--steer', '--', 'uds:/tmp/cc-socks/9.sock', '--steer is text']);
    expect(calls.send[0].env).toMatchObject({ CODEX_THREAD_ID: ID_A, CODEX_HOME: '/h/main', PATH: '/bin' });
    expect(calls.send[0].env.CLAUDE_CODE_MESSAGING_SOCKET).toBeUndefined();
    expect(calls.send[0].env.CLAUDE_CODE_SESSION_ID).toBeUndefined();
  });

  it('send without an identified caller: sent with no reply address, and the answer says so', async () => {
    const calls: Calls = { send: [], threads: [] };
    const r = await handleMessage(call('send', { to: 'game', text: 'hi', no_reply: true }), deps({}, [], calls));
    expect(calls.send[0].args.slice(0, 3)).toEqual(['--from-name', 'a Codex thread (codev MCP; thread not identified)', '--no-reply']);
    expect(calls.send[0].env.CODEX_THREAD_ID).toBeUndefined();
    expect(resultOf(r).structuredContent?.warning).toContain('no reply-to address');
  });

  it('send refuses a lone "-" (stdin is the protocol stream) and missing fields', async () => {
    const calls: Calls = { send: [], threads: [] };
    expect(resultOf(await handleMessage(call('send', { to: 'x', text: '-' }), deps({}, [], calls))).isError).toBe(true);
    expect(resultOf(await handleMessage(call('send', { to: 'x' }), deps({}, [], calls))).isError).toBe(true);
    expect(calls.send).toEqual([]);
  });

  it('send failure: the command’s JSON error comes back as an isError result', async () => {
    const r = await handleMessage(
      call('send', { to: 'nobody', text: 'hi' }, codexMeta(ID_A)),
      deps({
        env: { CODEV_CODEX_HOME: '/h/main' },
        runSend: async () => ({ code: 1, out: [], err: [JSON.stringify({ error: 'send: no Claude session matches "nobody"' })] }),
      }),
    );
    expect(resultOf(r)).toMatchObject({ isError: true, structuredContent: { error: 'send: no Claude session matches "nobody"' } });
  });

  it('threads passes the account and --all; whoami gives the address', async () => {
    const calls: Calls = { send: [], threads: [] };
    await handleMessage(call('threads', { codex_account: 'work', all: true }), deps({}, [], calls));
    expect(calls.threads[0]).toEqual(['--codex', 'work', '--all']);
    const w = await handleMessage(call('whoami', {}, codexMeta(ID_A)), deps({ env: { CODEV_CODEX_HOME: '/h/main' } }));
    expect(resultOf(w).structuredContent).toEqual({
      threadId: ID_A,
      codexAccount: 'main',
      codexHome: '/h/main',
      address: `codex:main/${ID_A}`,
      identifiedBy: 'meta',
      sandboxMode: 'workspace-write',
    });
  });
});

describe('serveLines', () => {
  it('answers each line, skips notifications, reports parse errors, and ends after the last answer', async () => {
    const input = new PassThrough();
    const out: string[] = [];
    let release: () => void = () => undefined;
    const slow = new Promise<void>((r) => (release = r));
    const done = serveLines(input, (l) => out.push(l), deps({
      runSend: async () => {
        await slow;
        return { code: 0, out: ['{"sent":true}'], err: [] };
      },
    }));
    input.write(JSON.stringify(call('send', { to: 'x', text: 'y' })) + '\n');
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n{not json\n');
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }) + '\n');
    input.end();
    await new Promise((r) => setTimeout(r, 20));
    // The slow send has not held up the ping.
    expect(out.map((l) => JSON.parse(l).id)).toEqual([null, 9]);
    release();
    await done;
    expect(out.map((l) => JSON.parse(l).id)).toEqual([null, 9, 7]);
  });
});

describe('serveLines limits', () => {
  it('an empty batch is an Invalid Request; an over-long line gets one parse error and is dropped', async () => {
    const input = new PassThrough();
    const out: string[] = [];
    const done = serveLines(input, (l) => out.push(l), deps(), 64);
    input.write('[]\n');
    // A valid request, but over the 64-byte cap: answered with a parse error, never run.
    input.write('{"jsonrpc":"2.0","id":5,"method":"ping","params":{"pad":"');
    input.write('y'.repeat(50)); // now over 64 bytes without a newline
    input.write('z'.repeat(50) + '"}}\n');
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }) + '\n');
    input.end();
    await done;
    const answers = out.map((l) => JSON.parse(l));
    expect(answers[0]).toMatchObject({ id: null, error: { code: -32600 } });
    expect(answers[1]).toMatchObject({ id: null, error: { code: -32700 } });
    expect(answers[2]).toEqual({ jsonrpc: '2.0', id: 4, result: {} });
    expect(answers).toHaveLength(3);
    expect(answers.some((a) => a.id === 5)).toBe(false);
  });
});

describe('send runs outside the sandbox', () => {
  it('drops CODEX_SANDBOX from the environment send sees', async () => {
    const calls: Calls = { send: [], threads: [] };
    const env = { CODEV_CODEX_HOME: '/h/main', CODEX_SANDBOX: 'seatbelt', CODEX_SANDBOX_NETWORK_DISABLED: '1' };
    await handleMessage(call('send', { to: 'x', text: 'y' }, codexMeta(ID_A)), deps({ env }, [], calls));
    expect(calls.send[0].env.CODEX_SANDBOX).toBeUndefined();
    expect(calls.send[0].env.CODEX_SANDBOX_NETWORK_DISABLED).toBeUndefined();
  });
});
