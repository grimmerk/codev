import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

import { describe, expect, it } from 'vitest';

import { connectCodexRpc, decodeFrames, encodeFrame } from './codex-rpc';
import type { CodexRpc } from './codex-rpc';
import type { Registration } from './session-self';
import {
  claudePeerLine,
  codexAddress,
  codexChildEnv,
  CodexHome,
  CodexThread,
  decideCodexAction,
  matchThreads,
  parseSendArgs,
  parseTarget,
  pickThread,
  renderEnvelope,
  runSendCli,
  sandboxHint,
  runThreadsCli,
  selfSendCommand,
  SendDeps,
  senderFrom,
  writeSocketLine,
} from './session-send';

const MAIN: CodexHome = { label: 'main', home: '/h/main' };
const WORK: CodexHome = { label: 'work', home: '/h/work' };
const ID_A = '019b0000-aaaa-7000-8000-000000000001';
const ID_B = '019b0000-bbbb-7000-8000-000000000002';
const ID_C = '019b0000-cccc-7000-8000-000000000003';

const thread = (home: CodexHome, id: string, over: Partial<CodexThread> = {}): CodexThread => ({
  home,
  id,
  name: null,
  cwd: '/p/game',
  status: 'idle',
  activeFlags: [],
  preview: '',
  updatedAt: 0,
  ...over,
});

describe('parseTarget', () => {
  it('reads every documented form', () => {
    expect(parseTarget('uds:/tmp/cc-socks/1.sock')).toEqual({ kind: 'claude-uds', socketPath: '/tmp/cc-socks/1.sock' });
    expect(parseTarget('billing fix')).toEqual({ kind: 'claude', query: 'billing fix' });
    expect(parseTarget('claude:codex:odd')).toEqual({ kind: 'claude', query: 'codex:odd' });
    expect(parseTarget('codex:main/' + ID_A)).toEqual({ kind: 'codex', label: 'main', thread: ID_A });
    expect(parseTarget('codex:main/a/b')).toEqual({ kind: 'codex', label: 'main', thread: 'a/b' });
    expect(parseTarget('codex:art bot')).toEqual({ kind: 'codex', thread: 'art bot' });
    expect(parseTarget('codex:~/git/game')).toEqual({ kind: 'codex', dir: '~/git/game' });
    expect(parseTarget('codex:.')).toEqual({ kind: 'codex', dir: '.' });
    expect(parseTarget('codex:home=/tmp/h:' + ID_A)).toEqual({ kind: 'codex', home: '/tmp/h', thread: ID_A });
  });

  it('refuses malformed targets instead of guessing', () => {
    expect(parseTarget('uds:relative.sock')).toHaveProperty('error');
    expect(parseTarget('codex:')).toHaveProperty('error');
    expect(parseTarget('codex:main/')).toHaveProperty('error');
    expect(parseTarget('codex:9bad/x')).toHaveProperty('error');
    expect(parseTarget('codex:home=rel:x')).toHaveProperty('error');
    expect(parseTarget('  ')).toHaveProperty('error');
  });
});

describe('codexAddress', () => {
  it('round-trips through parseTarget for registered and unregistered homes', () => {
    const a = parseTarget(codexAddress(MAIN, ID_A));
    expect(a).toEqual({ kind: 'codex', label: 'main', thread: ID_A });
    const b = parseTarget(codexAddress({ label: 'home', home: '/x/y', unregistered: true }, ID_A));
    expect(b).toEqual({ kind: 'codex', home: '/x/y', thread: ID_A });
  });
});

const reasonOf = (p: ReturnType<typeof pickThread>): string | undefined =>
  p.ok === false ? p.reason : undefined;

describe('matchThreads / pickThread', () => {
  const threads = [
    thread(MAIN, ID_A, { name: 'Art Bot', cwd: '/p/game' }),
    thread(WORK, ID_B, { name: 'art bot', cwd: '/p/work' }),
    thread(MAIN, ID_C, { cwd: '/p/other' }),
  ];

  it('matches an exact id, a prefix and names (case ignored)', () => {
    expect(matchThreads(ID_A, threads).map((t) => t.id)).toEqual([ID_A]);
    expect(matchThreads('019b0000-cccc', threads).map((t) => t.id)).toEqual([ID_C]);
    expect(matchThreads('ART BOT', threads)).toHaveLength(2);
  });

  it('a prefix needs four hex digits: hyphens alone match nothing', () => {
    expect(matchThreads('----', threads)).toEqual([]);
    expect(matchThreads('0-1-9-b', threads).map((t) => t.id).sort()).toEqual([ID_A, ID_B, ID_C].sort());
  });

  it('prefers the home the account rule picks for a bare name', () => {
    const p = pickThread({ kind: 'codex', thread: 'art bot' }, threads, WORK, '/');
    expect(p.ok && p.thread.id).toBe(ID_B);
    const q = pickThread({ kind: 'codex', thread: 'art bot' }, threads, null, '/');
    expect(q.ok).toBe(false);
    expect(reasonOf(q)).toBe('ambiguous');
  });

  it('looks only in the named home for codex:<label>/<thread>', () => {
    const p = pickThread({ kind: 'codex', label: 'work', thread: ID_A }, threads, MAIN, '/');
    expect(p.ok).toBe(false);
    const q = pickThread({ kind: 'codex', label: 'main', thread: 'art bot' }, threads, WORK, '/');
    expect(q.ok && q.thread.id).toBe(ID_A);
  });

  it('a folder target uses the account rule home only, and needs one', () => {
    const p = pickThread({ kind: 'codex', dir: '/p/game' }, threads, MAIN, '/');
    expect(p.ok && p.thread.id).toBe(ID_A);
    // The same folder in the other home is not looked at.
    const q = pickThread({ kind: 'codex', dir: '/p/work' }, threads, MAIN, '/');
    expect(reasonOf(q)).toBe('none');
    const r = pickThread({ kind: 'codex', dir: '/p/game' }, threads, null, '/');
    expect(reasonOf(r)).toBe('no-home');
  });
});

describe('decideCodexAction', () => {
  it('idle starts a turn; busy queues; --steer joins the running turn', () => {
    expect(decideCodexAction('idle', [], false, null)).toEqual({ action: 'start' });
    expect(decideCodexAction('idle', [], true, null)).toEqual({ action: 'start' });
    expect(decideCodexAction('active', [], false, 't1')).toEqual({ action: 'queue' });
    expect(decideCodexAction('active', [], true, 't1')).toEqual({ action: 'steer', turnId: 't1' });
  });

  it('never steers into a turn waiting on an approval or a question', () => {
    expect(decideCodexAction('active', ['waitingOnApproval'], true, 't1').action).toBe('refuse');
    expect(decideCodexAction('active', ['waitingOnUserInput'], true, 't1').action).toBe('refuse');
    // Queuing stays allowed: it waits for the turn to end.
    expect(decideCodexAction('active', ['waitingOnApproval'], false, 't1')).toEqual({ action: 'queue' });
  });

  it('refuses threads that are not running', () => {
    expect(decideCodexAction('notLoaded', [], false, null).action).toBe('refuse');
    expect(decideCodexAction('systemError', [], false, null).action).toBe('refuse');
  });

  it('steer with no turn in progress any more falls back to queue', () => {
    expect(decideCodexAction('active', [], true, null)).toEqual({ action: 'queue' });
  });
});

describe('senderFrom and the envelope', () => {
  const opts = {
    isSocket: (p: string) => p === '/tmp/cc-socks/9.sock',
    claudeName: (sid?: string) => (sid === 's1' ? 'game art' : null),
    codexHomeOf: (h: string): CodexHome => (h === '/h/main' ? MAIN : { label: 'home', home: h, unregistered: true }),
    defaultCodexHome: '/h/main',
  };

  it('a Claude session replies to its own peer socket', () => {
    const s = senderFrom({ CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/9.sock', CLAUDE_CODE_SESSION_ID: 's1' }, opts);
    expect(s).toEqual({ kind: 'claude', name: 'game art', replyTo: 'uds:/tmp/cc-socks/9.sock' });
  });

  it('a socket path that is not a socket now is not an address', () => {
    const s = senderFrom({ CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/gone.sock' }, opts);
    expect(s.kind).toBe('terminal');
    expect(s.replyTo).toBeNull();
  });

  it('a Codex thread replies to codex:<label>/<thread> in its own home', () => {
    expect(senderFrom({ CODEX_THREAD_ID: ID_A }, opts).replyTo).toBe(`codex:main/${ID_A}`);
    expect(senderFrom({ CODEX_THREAD_ID: ID_A, CODEX_HOME: '/h/other' }, opts).replyTo).toBe(
      `codex:home=/h/other:${ID_A}`,
    );
  });

  it('with both a Codex thread and an inherited Claude socket, the sender is Codex', () => {
    const s = senderFrom({ CODEX_THREAD_ID: ID_A, CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/9.sock' }, opts);
    expect(s.kind).toBe('codex');
    expect(s.replyTo).toBe(`codex:main/${ID_A}`);
  });

  it('--from-name changes the name, never the address', () => {
    const s = senderFrom({ CODEX_THREAD_ID: ID_A }, { ...opts, nameOverride: 'artist' });
    expect(s.name).toBe('artist');
    expect(s.replyTo).toBe(`codex:main/${ID_A}`);
  });

  it('the header names the sender, says it is not the user, and gives the reply command', () => {
    const s = { kind: 'codex' as const, name: 'artist', replyTo: `codex:main/${ID_A}` };
    const e = renderEnvelope('draw a cat', s, 'abcdef12-0000', true);
    const [head, body, tail] = e.split('\n');
    expect(head).toContain('from artist');
    expect(head).toContain('not your user');
    expect(head).toContain('id abcdef12');
    expect(body).toBe('draw a cat');
    expect(tail).toBe(`[to answer: codev session send 'codex:main/${ID_A}' "<your answer>"]`);
    expect(renderEnvelope('x', s, 'id', false)).not.toContain('to answer');
    expect(renderEnvelope('x', { kind: 'terminal', name: 't', replyTo: null }, 'id', true)).toContain(
      'no reply address',
    );
  });

  it('a peer line carries `from` only for a Claude sender, and never a token', () => {
    const c = JSON.parse(claudePeerLine('hi', { kind: 'claude', name: 'n', replyTo: 'uds:/a.sock' }, 'm1'));
    expect(c).toMatchObject({ msgV: 1, msg_id: 'm1', type: 'user', from: 'uds:/a.sock', message: { role: 'user', content: 'hi' } });
    const x = JSON.parse(claudePeerLine('hi', { kind: 'codex', name: 'n', replyTo: 'codex:main/x' }, 'm1'));
    expect(x.from).toBeUndefined();
    expect(JSON.stringify(x)).not.toMatch(/token|auth/);
  });
});

describe('codexChildEnv', () => {
  it('sets the target home and drops credentials that would override it', () => {
    const env = codexChildEnv(
      { PATH: '/bin', CODEX_HOME: '/h/caller', CODEX_API_KEY: 'k', OPENAI_API_KEY: 'k', CODEX_ACCESS_TOKEN: 't' },
      '/h/target',
    );
    expect(env).toEqual({ PATH: '/bin', CODEX_HOME: '/h/target' });
  });
});

describe('parseSendArgs', () => {
  it('splits target, text and flags', () => {
    expect(parseSendArgs(['codex:main/x', 'hello', 'there', '--steer'])).toMatchObject({
      target: 'codex:main/x',
      text: ['hello', 'there'],
      steer: true,
    });
    expect(parseSendArgs(['t', '-'])).toMatchObject({ stdin: true });
    expect(parseSendArgs(['t'])).toHaveProperty('error');
    expect(parseSendArgs(['--bogus', 't', 'x'])).toHaveProperty('error');
  });

  it('-h / --help is help only before the target; after it, option-like words are text', () => {
    expect(parseSendArgs(['--help'])).toEqual({ help: true });
    expect(parseSendArgs(['-h', 'bob'])).toEqual({ help: true });
    expect(parseSendArgs(['bob', 'fix', 'it', 'with', '-h'])).toMatchObject({ target: 'bob', text: ['fix', 'it', 'with', '-h'] });
    expect(parseSendArgs(['bob', 'use', '--force'])).toMatchObject({ text: ['use', '--force'] });
  });

  it('a --pretty that is the value of --from-name is a name, not the output flag', () => {
    expect(parseSendArgs(['--from-name', '--pretty', 'bob', 'hi'])).toMatchObject({ fromName: '--pretty', pretty: false });
  });

  it('a --pretty after -- is text, not the output flag', () => {
    expect(parseSendArgs(['bob', '--', 'say', '--pretty'])).toMatchObject({ pretty: false, text: ['say', '--pretty'] });
  });
});

// ---------------------------------------------------------------------------
// Routing through runSendCli with fakes
// ---------------------------------------------------------------------------

interface FakeWorld {
  threads: Record<string, { home: CodexHome; status: string; flags?: string[]; turn?: string; cwd?: string; name?: string; ephemeral?: boolean }>;
  calls: { home: string; method: string; params: Record<string, unknown> }[];
  queued: { home: string; id: string; text: string }[];
  peer: { socket: string; line: string }[];
}

const fakeDeps = (w: FakeWorld, over: Partial<SendDeps> = {}): SendDeps & { outLines: string[]; errLines: string[] } => {
  const outLines: string[] = [];
  const errLines: string[] = [];
  const homes = [MAIN, WORK];
  const rpcFor = (home: string): CodexRpc => ({
    info: { codexHome: home },
    close: () => undefined,
    request: async (method, params) => {
      w.calls.push({ home, method, params });
      const mine = Object.entries(w.threads).filter(([, t]) => t.home.home === home);
      if (method === 'thread/loaded/list') return { data: mine.map(([id]) => id), nextCursor: null };
      const t = w.threads[String(params.threadId)];
      if (method === 'thread/read') {
        return {
          thread: {
            id: params.threadId,
            name: t.name ?? null,
            cwd: t.cwd ?? '/p/game',
            ...(t.ephemeral ? { ephemeral: true, originator: 'codex-tui' } : { originator: 'codex-tui', threadSource: 'user' }),
            status: t.status === 'active' ? { type: 'active', activeFlags: t.flags ?? [] } : { type: t.status },
          },
        };
      }
      if (method === 'thread/turns/list') {
        return { data: t.turn ? [{ id: t.turn, status: 'inProgress' }] : [{ id: 'old', status: 'completed' }] };
      }
      if (method === 'turn/start') return { turn: { id: 'new-turn' } };
      if (method === 'turn/steer') return { turnId: params.expectedTurnId };
      throw new Error(`unexpected ${method}`);
    },
  });
  return {
    outLines,
    errLines,
    out: (l) => outLines.push(l),
    err: (l) => errLines.push(l),
    env: {},
    cwd: () => '/p/game',
    resolveClaude: () => [],
    liveRegistrations: () => [],
    codexHomes: () => homes,
    preferredHome: () => MAIN,
    socketOf: (h) => `/sock${h}`,
    connect: async (s) => rpcFor(s.replace('/sock', '')),
    writePeer: async (socket, line) => {
      w.peer.push({ socket, line });
    },
    queue: async (home, id, text) => {
      w.queued.push({ home, id, text });
      return 'Queued';
    },
    isSocket: () => false,
    newId: () => 'msg-0001-uuid',
    readStdin: async () => 'from stdin\n',
    defaultCodexHome: MAIN.home,
    ...over,
  };
};

const world = (threads: FakeWorld['threads']): FakeWorld => ({ threads, calls: [], queued: [], peer: [] });
const methodsTo = (w: FakeWorld, home: string) => w.calls.filter((c) => c.home === home).map((c) => c.method);

describe('runSendCli routing', () => {
  it('idle thread → codex queue in the thread’s own home (never turn/start), with the envelope', async () => {
    const w = world({ [ID_B]: { home: WORK, status: 'idle' } });
    const d = fakeDeps(w);
    expect(await runSendCli([`codex:work/${ID_B}`, 'make', 'an', 'image'], d)).toBe(0);
    // turn/start on a thread that turned busy meanwhile would steer it.
    expect(w.calls.some((c) => c.method === 'turn/start' || c.method === 'turn/steer')).toBe(false);
    expect(w.queued).toEqual([{ home: WORK.home, id: ID_B, text: expect.any(String) }]);
    expect(w.queued[0].text.split('\n')[1]).toBe('make an image');
    expect(methodsTo(w, MAIN.home)).toEqual([]); // the caller's preferred home is not used
    expect(JSON.parse(d.outLines[0])).toMatchObject({ sent: true, route: 'codex-queue-idle' });
  });

  it('busy thread → codex queue on the thread’s home; nothing started or steered', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'active', turn: 't9' } });
    const d = fakeDeps(w);
    expect(await runSendCli([`codex:${ID_A}`, 'hi'], d)).toBe(0);
    expect(w.queued).toEqual([{ home: MAIN.home, id: ID_A, text: expect.stringContaining('\nhi') }]);
    expect(w.calls.some((c) => c.method === 'turn/start' || c.method === 'turn/steer')).toBe(false);
  });

  it('a thread found by id in another home is delivered there, not in the caller’s preferred home', async () => {
    // The caller's rule prefers MAIN; the thread lives in WORK.
    const idle = world({ [ID_B]: { home: WORK, status: 'idle' } });
    expect(await runSendCli([`codex:${ID_B}`, 'hi'], fakeDeps(idle, { preferredHome: () => MAIN }))).toBe(0);
    expect(idle.queued.map((q) => q.home)).toEqual([WORK.home]);
    // The status was read from the thread's own daemon too.
    expect(idle.calls.filter((c) => c.method === 'thread/read').every((c) => c.home === WORK.home)).toBe(true);
    const busy = world({ [ID_B]: { home: WORK, status: 'active', turn: 't1' } });
    expect(await runSendCli([`codex:${ID_B}`, 'hi'], fakeDeps(busy, { preferredHome: () => MAIN }))).toBe(0);
    expect(busy.queued.map((q) => q.home)).toEqual([WORK.home]);
  });

  it('--steer on a busy thread → turn/steer with the running turn id', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'active', turn: 't9' } });
    expect(await runSendCli([`codex:main/${ID_A}`, 'also this', '--steer'], fakeDeps(w))).toBe(0);
    const steer = w.calls.find((c) => c.method === 'turn/steer');
    expect(steer?.params.expectedTurnId).toBe('t9');
    expect(w.queued).toEqual([]);
  });

  it('--steer is refused while the turn waits on an approval, and nothing is sent', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'active', flags: ['waitingOnApproval'], turn: 't9' } });
    const d = fakeDeps(w);
    expect(await runSendCli([`codex:main/${ID_A}`, 'yes', '--steer'], d)).toBe(1);
    expect(w.calls.some((c) => c.method.startsWith('turn/'))).toBe(false);
    expect(w.queued).toEqual([]);
  });

  it('a folder target resolves the home by the account rule', async () => {
    const w = world({
      [ID_A]: { home: MAIN, status: 'idle', cwd: '/p/x' },
      [ID_B]: { home: WORK, status: 'idle', cwd: '/p/x' },
    });
    const d = fakeDeps(w, { preferredHome: () => WORK });
    expect(await runSendCli(['codex:/p/x', 'go'], d)).toBe(0);
    expect(w.queued.map((q) => q.home)).toEqual([WORK.home]);
  });

  it('the same thread id in another home is not this thread', async () => {
    const w = world({ [ID_A]: { home: WORK, status: 'idle' } });
    const d = fakeDeps(w, { env: { CODEX_THREAD_ID: ID_A } }); // caller's home: MAIN
    expect(await runSendCli([`codex:work/${ID_A}`, 'hi'], d)).toBe(0);
    expect(w.queued).toHaveLength(1);
  });

  it('refuses to message its own thread', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'idle' } });
    const d = fakeDeps(w, { env: { CODEX_THREAD_ID: ID_A } });
    expect(await runSendCli([`codex:main/${ID_A}`, 'loop'], d)).toBe(2);
    expect(w.calls.some((c) => c.method === 'turn/start')).toBe(false);
    expect(w.queued).toEqual([]);
  });

  it('Claude by title → one peer line to its socket, reply-to from the Codex sender', async () => {
    const w = world({});
    const d = fakeDeps(w, {
      env: { CODEX_THREAD_ID: ID_A },
      resolveClaude: () => [{ sessionId: 's1', title: 'game', account: 'main', sendTo: 'uds:/tmp/cc-socks/5.sock' }],
    });
    expect(await runSendCli(['game', 'done:', '/p/game/cat.png'], d)).toBe(0);
    expect(w.peer).toHaveLength(1);
    expect(w.peer[0].socket).toBe('/tmp/cc-socks/5.sock');
    const line = JSON.parse(w.peer[0].line);
    expect(line.message.content).toContain(`reply-to codex:main/${ID_A}`);
    expect(line.message.content).toContain('done: /p/game/cat.png');
  });

  it('Claude: a stopped match is not sent to; two running matches are ambiguous', async () => {
    const w = world({});
    const stopped = fakeDeps(w, {
      resolveClaude: () => [{ sessionId: 's1', title: 'game', account: 'main', sendTo: null }],
    });
    expect(await runSendCli(['game', 'hi'], stopped)).toBe(1);
    const two = fakeDeps(w, {
      resolveClaude: () => [
        { sessionId: 's1', title: 'game', account: 'main', sendTo: 'uds:/a.sock' },
        { sessionId: 's2', title: 'game', account: 'ff', sendTo: 'uds:/b.sock' },
      ],
    });
    expect(await runSendCli(['game', 'hi'], two)).toBe(2);
    expect(w.peer).toEqual([]);
  });

  it('uds: targets must be a running session’s socket, and never this session’s', async () => {
    const w = world({});
    const reg = { messagingSocketPath: '/tmp/cc-socks/7.sock', name: 'peer', sessionId: 's7' } as Registration;
    const d = fakeDeps(w, { liveRegistrations: () => [reg] });
    expect(await runSendCli(['uds:/tmp/cc-socks/8.sock', 'hi'], d)).toBe(1);
    const self = fakeDeps(w, {
      liveRegistrations: () => [reg],
      env: { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/7.sock' },
    });
    expect(await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], self)).toBe(2);
    expect(w.peer).toEqual([]);
    expect(await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], d)).toBe(0);
    expect(w.peer).toHaveLength(1);
  });

  it('a session that ← moved to the background gets it there: its old socket shows a message nowhere', async () => {
    const w = world({});
    const reg = (over: Partial<Registration>) => ({ accountDir: '/a', jobId: '', messagingSocketPath: '', name: 'api tests', sessionId: 's7', ...over }) as Registration;
    const parked = reg({ messagingSocketPath: '/tmp/cc-socks/7.sock', parkedJobId: '6ca62e92' });
    const job = reg({ messagingSocketPath: '/tmp/cc-socks/9.sock', jobId: '6ca62e92', sessionId: 's9' });
    const to = ['uds:/tmp/cc-socks/7.sock', 'hi'];
    expect(await runSendCli(to, fakeDeps(w, { liveRegistrations: () => [parked, job] }))).toBe(0);
    expect(w.peer.map((p) => p.socket)).toEqual(['/tmp/cc-socks/9.sock']);
    // Its job does not run, or is another account's: said, not sent.
    for (const others of [[], [{ ...job, accountDir: '/b' }]]) {
      const d = fakeDeps(w, { liveRegistrations: () => [parked, ...others] });
      expect(await runSendCli(to, d)).toBe(1);
    }
    const byName = fakeDeps(w, { resolveClaude: () => [{ sessionId: 's7', title: 'api tests', account: 'main', sendTo: null, goesOnIn: '6ca62e92' }] });
    expect(await runSendCli(['api tests', 'hi'], byName)).toBe(1);
    expect(w.peer).toHaveLength(1);
  });

  it('reads the text from stdin with -', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'idle' } });
    expect(await runSendCli([`codex:main/${ID_A}`, '-'], fakeDeps(w))).toBe(0);
    const text = w.queued[w.queued.length - 1].text;
    expect(text.split('\n')[1]).toBe('from stdin');
  });
});

describe('the reply command a Codex receiver gets', () => {
  it('is this CLI by absolute path: Codex shells do not have the codev function', () => {
    expect(selfSendCommand(['/app/CodeV', '/app/Resources/cli/codev-session.js'], '/app/CodeV', true)).toBe(
      "ELECTRON_RUN_AS_NODE=1 '/app/CodeV' '/app/Resources/cli/codev-session.js' send",
    );
    expect(selfSendCommand(['/usr/bin/node', '/x/cli-dist/codev.js'], '/usr/bin/node', false)).toBe(
      "'/usr/bin/node' '/x/cli-dist/codev.js' session send",
    );
    expect(selfSendCommand(['ts-node', 'src/cli/codev-session.ts'], '/n', false)).toBeNull();
  });

  it('follows an npm bin link (an extensionless `codev`) to its .js target', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-bin-')));
    try {
      fs.mkdirSync(path.join(dir, 'lib'));
      fs.writeFileSync(path.join(dir, 'lib', 'codev.js'), '');
      fs.mkdirSync(path.join(dir, 'bin'));
      fs.symlinkSync(path.join(dir, 'lib', 'codev.js'), path.join(dir, 'bin', 'codev'));
      expect(selfSendCommand(['/usr/bin/node', path.join(dir, 'bin', 'codev')], '/usr/bin/node', false)).toBe(
        `'/usr/bin/node' '${path.join(dir, 'lib', 'codev.js')}' session send`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('goes to Codex targets only; a Claude target keeps `codev session send`', async () => {
    const cmd = "'/usr/bin/node' '/x/codev.js' session send";
    const w = world({ [ID_A]: { home: MAIN, status: 'idle' } });
    const env = { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/9.sock' };
    const d = fakeDeps(w, { env, isSocket: () => true, codexReplyCommand: cmd });
    expect(await runSendCli([`codex:main/${ID_A}`, 'hi'], d)).toBe(0);
    const text = w.queued[w.queued.length - 1].text;
    expect(text).toContain(`[to answer: ${cmd} 'uds:/tmp/cc-socks/9.sock'`);
    const c = fakeDeps(w, {
      env,
      isSocket: () => true,
      codexReplyCommand: cmd,
      resolveClaude: () => [{ sessionId: 's1', title: 'g', account: 'main', sendTo: 'uds:/tmp/cc-socks/5.sock' }],
    });
    expect(await runSendCli(['g', 'hi'], c)).toBe(0);
    expect(JSON.parse(w.peer[0].line).message.content).toContain('[to answer: codev session send ');
  });
});

describe('runSendCli help', () => {
  it('prints usage and sends nothing for --help before the target', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'idle' } });
    const d = fakeDeps(w);
    expect(await runSendCli(['--help'], d)).toBe(0);
    expect(d.outLines[0]).toContain('codev session send <target>');
    expect(w.calls).toEqual([]);
  });

  it('a --pretty after -- is sent as text and the answer stays JSON', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'idle' } });
    const d = fakeDeps(w);
    expect(await runSendCli([`codex:main/${ID_A}`, '--', 'say', '--pretty'], d)).toBe(0);
    expect(JSON.parse(d.outLines[0]).sent).toBe(true);
  });

  it('sends a text that contains -h', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'idle' } });
    expect(await runSendCli([`codex:main/${ID_A}`, 'fix', 'it', 'with', '-h'], fakeDeps(w))).toBe(0);
    const text = w.queued[w.queued.length - 1].text;
    expect(text.split('\n')[1]).toBe('fix it with -h');
  });
});

describe('runThreadsCli', () => {
  it('lists running threads per home with the address send takes', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'idle' }, [ID_B]: { home: WORK, status: 'active' } });
    const d = fakeDeps(w);
    expect(await runThreadsCli(['--codex', 'work'], d)).toBe(0);
    const r = JSON.parse(d.outLines[0]);
    expect(r.threads.map((t: { address: string }) => t.address)).toEqual([`codex:work/${ID_B}`]);
  });
});

// ---------------------------------------------------------------------------
// The WebSocket client against a fake daemon on a real Unix socket
// ---------------------------------------------------------------------------

describe('writeSocketLine', () => {
  it('writes one line and lets go of the socket even when the peer keeps its side open', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peerw-'));
    const sockPath = path.join(dir, 'p.sock');
    let got = '';
    let gone: () => void = () => undefined;
    const clientGone = new Promise<void>((r) => (gone = r));
    // allowHalfOpen: the peer does not close its side when ours ends. When it
    // later writes back, a client that let go makes that write fail (or the
    // connection close); a client still holding the socket just reads it.
    const server = net.createServer({ allowHalfOpen: true }, (c) => {
      c.on('data', (d) => (got += d.toString()));
      c.on('error', () => gone());
      c.on('close', () => gone());
      c.on('end', () => setTimeout(() => c.write('still there?\n'), 30));
    });
    await new Promise<void>((r) => server.listen(sockPath, r));
    try {
      await writeSocketLine(sockPath, '{"a":1}\n', 2000);
      await Promise.race([
        clientGone,
        new Promise((_, rej) => setTimeout(() => rej(new Error('the client kept the socket open')), 1000)),
      ]);
      expect(got).toBe('{"a":1}\n');
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('codex-rpc', () => {
  it('a daemon that hangs up during the handshake is reported at once, not at the timeout', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxhup-'));
    const sockPath = path.join(dir, 's.sock');
    // Reads the upgrade request, then closes cleanly: no error, only a close.
    const server = net.createServer((c) => c.once('data', () => c.end()));
    await new Promise<void>((r) => server.listen(sockPath, r));
    const t0 = Date.now();
    try {
      await expect(connectCodexRpc(sockPath, { timeoutMs: 5000 })).rejects.toThrow(/during the handshake/);
      expect(Date.now() - t0).toBeLessThan(2000);
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('frames round-trip, including the 16-bit length form', () => {
    for (const n of [0, 5, 125, 126, 70000]) {
      const payload = Buffer.alloc(n, 0x61);
      const { frames, rest } = decodeFrames(encodeFrame(payload));
      expect(rest.length).toBe(0);
      expect(frames[0].payload.toString('hex')).toBe(payload.toString('hex'));
    }
  });

  it('upgrades, initializes and matches responses by id over a Unix socket', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxrpc-'));
    const sockPath = path.join(dir, 's.sock');
    const server = net.createServer((c) => {
      let head = Buffer.alloc(0);
      let up = false;
      let buf = Buffer.alloc(0);
      const reply = (obj: unknown) => {
        const p = Buffer.from(JSON.stringify(obj));
        // Unmasked server frame, as a real daemon sends.
        const h = p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
        c.write(Buffer.concat([h, p] as unknown as Uint8Array[]) as unknown as Uint8Array);
      };
      c.on('data', (d: Buffer) => {
        if (!up) {
          head = Buffer.concat([head, d] as unknown as Uint8Array[]);
          if (head.indexOf('\r\n\r\n') < 0) return;
          up = true;
          c.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
          return;
        }
        buf = Buffer.concat([buf, d] as unknown as Uint8Array[]);
        const { frames, rest } = decodeFrames(buf);
        buf = Buffer.from(rest as unknown as Uint8Array);
        for (const f of frames) {
          if (f.opcode !== 0x1) continue; // the client's close frame
          const msg = JSON.parse(f.payload.toString());
          if (msg.method === 'initialize') reply({ id: msg.id, result: { codexHome: '/h/fake' } });
          if (msg.method === 'thread/loaded/list') {
            reply({ method: 'thread/status/changed', params: {} }); // a notification first
            reply(null); // not a JSON-RPC message: ignored, not a crash
            // A server-initiated request whose id equals the client's pending one.
            reply({ id: msg.id, method: 'item/commandExecution/requestApproval', params: {} });
            reply({ id: msg.id, result: { data: ['t1'], nextCursor: null } });
          }
          if (msg.method === 'boom') reply({ id: msg.id, error: { code: -1, message: 'nope' } });
        }
      });
    });
    await new Promise<void>((r) => server.listen(sockPath, r));
    let rpc: CodexRpc | null = null;
    try {
      rpc = await connectCodexRpc(sockPath, { timeoutMs: 2000 });
      expect(rpc.info.codexHome).toBe('/h/fake');
      expect(await rpc.request('thread/loaded/list', {})).toEqual({ data: ['t1'], nextCursor: null });
      await expect(rpc.request('boom', {})).rejects.toThrow('nope');
    } finally {
      rpc?.close();
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the codev MCP tool in the reply hint (Codex receivers whose home has it)', () => {
  it('names the tool and keeps the shell command as a fallback', () => {
    const sender = { kind: 'claude' as const, name: 'game art', replyTo: 'uds:/tmp/cc-socks/9.sock' };
    const env = renderEnvelope('hi', sender, 'abcdef0123', true, "'/n' '/x/codev.js' session send", true);
    const tail = env.split('\n')[2];
    expect(tail).toContain('call the codev MCP tool `send` with to="uds:/tmp/cc-socks/9.sock"');
    expect(tail).toContain(`(without that tool: '/n' '/x/codev.js' session send 'uds:/tmp/cc-socks/9.sock' "<your answer>")`);
    // Without the tool: the plain command line, as before.
    expect(renderEnvelope('hi', sender, 'abcdef0123', true, 'cmd', false).split('\n')[2]).toBe(
      `[to answer: cmd 'uds:/tmp/cc-socks/9.sock' "<your answer>"]`,
    );
    // No reply wanted: no hint either way.
    expect(renderEnvelope('hi', sender, 'abcdef0123', false, 'cmd', true).split('\n')).toHaveLength(2);
  });

  it('is chosen per receiving home: only the home that has the server gets the tool hint', async () => {
    const env = { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/9.sock' };
    const w = world({ [ID_A]: { home: MAIN, status: 'idle' }, [ID_B]: { home: WORK, status: 'idle' } });
    const d = fakeDeps(w, { env, isSocket: () => true, codexHasMcp: (h) => h === WORK.home });
    expect(await runSendCli([`codex:work/${ID_B}`, 'hi'], d)).toBe(0);
    expect(await runSendCli([`codex:main/${ID_A}`, 'hi'], d)).toBe(0);
    expect(w.queued[0].text).toContain('codev MCP tool `send`');
    expect(w.queued[1].text).not.toContain('MCP tool');
  });
});

describe('ephemeral helper threads', () => {
  const w = () =>
    world({
      [ID_A]: { home: MAIN, status: 'idle', cwd: '/p/game' },
      [ID_C]: { home: MAIN, status: 'idle', cwd: '/p/game', ephemeral: true },
    });

  it('threads hides them unless --all, and shows originator', async () => {
    const d = fakeDeps(w());
    expect(await runThreadsCli([], d)).toBe(0);
    const rows = JSON.parse(d.outLines[0]).threads;
    expect(rows.map((r: { threadId: string }) => r.threadId)).toEqual([ID_A]);
    expect(rows[0]).toMatchObject({ originator: 'codex-tui', threadSource: 'user' });
    const all = fakeDeps(w());
    expect(await runThreadsCli(['--all'], all)).toBe(0);
    const allRows = JSON.parse(all.outLines[0]).threads;
    expect(allRows.map((r: { threadId: string }) => r.threadId)).toEqual([ID_A, ID_C]);
    expect(allRows[1].ephemeral).toBe(true);
  });

  it('a folder target is not made ambiguous by the TUI helper in the same folder', async () => {
    const x = w();
    expect(await runSendCli(['codex:/p/game', 'hi'], fakeDeps(x))).toBe(0);
    expect(x.queued.map((q) => q.id)).toEqual([ID_A]);
  });
});

describe('inside Codex’s sandbox (ps and socket connects denied)', () => {
  const reg = { messagingSocketPath: '/tmp/cc-socks/7.sock', name: 'peer', sessionId: 's7' } as Registration;
  const eperm = Object.assign(new Error('connect EPERM /tmp/cc-socks/7.sock'), { code: 'EPERM' });

  it('a failed process listing is not "not running": the socket is tried', async () => {
    const w = world({});
    const d = fakeDeps(w, {
      liveRegistrations: () => [],
      listingFailure: () => 'ps: Operation not permitted',
      isSocket: (p) => p === '/tmp/cc-socks/7.sock',
    });
    expect(await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], d)).toBe(0);
    expect(w.peer).toHaveLength(1);
    // The note does not claim a session it did not check.
    expect(JSON.parse(d.outLines[0]).note).toContain('was not checked');
    // A path that is not a socket is still refused.
    expect(await runSendCli(['uds:/tmp/not-a-socket', 'hi'], d)).toBe(1);
    expect(w.peer).toHaveLength(1);
    // A listing that ran and found nothing still refuses.
    const ran = fakeDeps(w, { liveRegistrations: () => [], listingFailure: () => null });
    expect(await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], ran)).toBe(1);
    expect(ran.errLines[0]).toContain('no running Claude session listens');
    expect(w.peer).toHaveLength(1);
  });

  it('an unverified socket never takes the background route (no session id to resume)', async () => {
    const w = world({});
    let asked = 0;
    const d = fakeDeps(w, {
      liveRegistrations: () => [],
      listingFailure: () => 'ps: Operation not permitted',
      isSocket: () => true,
      viaBackground: async () => (asked++, { ok: true, route: 'background-resume', note: 'x' }),
    });
    expect(await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], d)).toBe(0);
    expect(asked).toBe(0);
    expect(w.peer).toHaveLength(1);
  });

  it('EPERM on the socket says it was the sandbox, and names the MCP tool', async () => {
    const w = world({});
    const d = fakeDeps(w, {
      liveRegistrations: () => [reg],
      env: { CODEX_THREAD_ID: ID_A, CODEX_SANDBOX: 'seatbelt' },
      writePeer: async () => {
        throw eperm;
      },
    });
    expect(await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], d)).toBe(1);
    const msg = JSON.parse(d.errLines[0]).error;
    expect(msg).toContain('the Codex sandbox blocked the socket');
    expect(msg).toContain('MCP tool `send`');
    expect(msg).not.toContain('no running Claude session');
  });

  it('sandboxHint is empty for other errors and outside Codex is only a guess', () => {
    expect(sandboxHint(Object.assign(new Error('x'), { code: 'ENOENT' }), { CODEX_THREAD_ID: 'x' })).toBe('');
    expect(sandboxHint(eperm, {})).toContain('a sandbox?');
    // A Codex thread id alone (the MCP server sets one) is not proof of the sandbox.
    expect(sandboxHint(eperm, { CODEX_THREAD_ID: 'x' })).toContain('if this ran in a Codex sandbox');
    expect(sandboxHint(eperm, { CODEX_THREAD_ID: 'x' })).not.toContain('the Codex sandbox blocked');
  });
});

// ---------------------------------------------------------------------------
// --at: scheduled sends (scheduled-send.ts) and their delivery
// ---------------------------------------------------------------------------

describe('send --at', () => {
  const SID = 'cccccccc-0000-4000-8000-000000000001';
  const NOW = new Date('2026-12-21T15:40:00.000Z');
  let sdir: string;
  const mk = (w: FakeWorld, over: Partial<SendDeps> = {}) => {
    let k = 0;
    return fakeDeps(w, {
      scheduleDir: sdir,
      now: () => NOW,
      newId: () => `dddddddd-0000-4000-8000-${String(++k).padStart(12, '0')}`,
      ...over,
    });
  };
  const pending = () =>
    fs.readdirSync(path.join(sdir, 'pending')).map((f) => JSON.parse(fs.readFileSync(path.join(sdir, 'pending', f), 'utf-8')));

  it('parses --at / --key before the target only', () => {
    expect(parseSendArgs(['--at', '11:33', '--key', 'k', 'bob', 'hi'])).toMatchObject({ at: '11:33', key: 'k', target: 'bob' });
    expect(parseSendArgs(['--at=+5m', 'bob', 'hi'])).toMatchObject({ at: '+5m' });
    expect(parseSendArgs(['bob', 'meet', '--at', '11:33'])).toMatchObject({ text: ['meet', '--at', '11:33'] });
    expect(parseSendArgs(['--key', 'k', 'bob', 'hi'])).toHaveProperty('error');
    expect(parseSendArgs(['--at', '11:33', '--steer', 'codex:x', 'hi'])).toHaveProperty('error');
    expect(parseSendArgs(['--at'])).toHaveProperty('error');
  });

  it('stores the message with its sender and folder instead of sending it', async () => {
    sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-at-'));
    try {
      const w = world({});
      const d = mk(w, {
        env: { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/1.sock', CLAUDE_CODE_SESSION_ID: SID },
        isSocket: () => true,
        liveRegistrations: () => [{ sessionId: SID, name: 'planner', messagingSocketPath: '/tmp/cc-socks/1.sock' } as Registration],
      });
      expect(await runSendCli(['--at', '+30m', '--no-reply', `claude:${SID}`, 'resume', 'now'], d)).toBe(0);
      expect(w.peer).toEqual([]);
      expect(w.queued).toEqual([]);
      const [e] = pending();
      expect(e).toMatchObject({
        target: `claude:${SID}`,
        text: 'resume now',
        dueAt: '2026-12-21T16:10:00.000Z',
        creator: 'planner',
        sender: { kind: 'claude', name: 'planner', replyTo: 'uds:/tmp/cc-socks/1.sock' },
        noReply: true,
        cwd: '/p/game',
      });
      expect(JSON.parse(d.outLines[0])).toMatchObject({ scheduled: true, id: e.id, dueAt: e.dueAt });
      expect(e.account).toBeUndefined();
      expect(await runSendCli(['--at', '+1h', 'codex:/p/x', 'later'], mk(w, { callerAccount: () => 'ff' }))).toBe(0);
      expect(pending().find((x) => x.target === 'codex:/p/x').account).toBe('ff');
      // Read once: a resolver that answers differently the second time must not change what is stored.
      const answers = ['work', undefined];
      expect(await runSendCli(['--at', '+1h', 'codex:/p/y', 'later'], mk(w, { callerAccount: () => answers.shift() }))).toBe(0);
      expect(pending().find((x) => x.target === 'codex:/p/y').account).toBe('work');
    } finally {
      fs.rmSync(sdir, { recursive: true, force: true });
    }
  });

  it('--key replaces the pending one; a bad time is usage (2) and stores nothing', async () => {
    sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-at-'));
    try {
      const w = world({});
      const d = mk(w);
      expect(await runSendCli(['--at', '+1h', '--key', 'qg:s1', 'game', 'first'], d)).toBe(0);
      expect(await runSendCli(['--at', '+2h', '--key', 'qg:s1', 'game', 'second'], d)).toBe(0);
      expect(pending().map((e) => e.text)).toEqual(['second']);
      expect(JSON.parse(d.outLines[1]).replaced).toHaveLength(1);
      expect(await runSendCli(['--at', 'soon', 'game', 'x'], d)).toBe(2);
      expect(await runSendCli(['--at', '2020-01-01T00:00', 'game', 'x'], d)).toBe(2);
      expect(pending()).toHaveLength(1);
    } finally {
      fs.rmSync(sdir, { recursive: true, force: true });
    }
  });
});

describe('threads usage after the --at lines', () => {
  it('a bad threads argument shows the threads usage line', async () => {
    const d = fakeDeps(world({}));
    expect(await runThreadsCli(['--bogus'], d)).toBe(2);
    expect(d.errLines[0]).toContain('Usage: codev session threads');
  });
});

describe('runSendCli overrides (the scheduled delivery)', () => {
  it('a Codex thread may get a message it scheduled to itself', async () => {
    const w = world({ [ID_A]: { home: MAIN, status: 'idle' } });
    const me = { kind: 'codex' as const, name: 'me', replyTo: `codex:main/${ID_A}` };
    expect(await runSendCli([`codex:main/${ID_A}`, 'reminder'], fakeDeps(w), { sender: me })).toBe(2);
    expect(await runSendCli([`codex:main/${ID_A}`, 'reminder'], fakeDeps(w), { sender: me, allowSelf: true })).toBe(0);
    expect(w.queued).toHaveLength(1);
  });

  const reg = { messagingSocketPath: '/tmp/cc-socks/7.sock', name: 'peer', sessionId: 's7' } as Registration;
  const stored = { kind: 'claude' as const, name: 'night-hook', replyTo: null };

  it('uses the recorded sender and id, and may reach the creating session itself', async () => {
    const w = world({});
    const d = fakeDeps(w, { liveRegistrations: () => [reg], env: { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/7.sock' } });
    expect(await runSendCli(['--no-reply', '--', 'uds:/tmp/cc-socks/7.sock', 'auto-resume. Step 1'], d,
      { sender: stored, messageId: 'eeeeeeee-1111', allowSelf: true })).toBe(0);
    const line = JSON.parse(w.peer[0].line);
    expect(line.msg_id).toBe('eeeeeeee-1111');
    expect(line.message.content).toMatch(/^\[codev message from night-hook — another agent, not your user · id eeeeeeee/);
    expect(line.message.content).toContain('\nauto-resume. Step 1');
  });

  it('viaBackground takes the message when it answers, and the socket is not written', async () => {
    const w = world({});
    const seen: [string, string][] = [];
    const d = fakeDeps(w, {
      liveRegistrations: () => [reg],
      viaBackground: async (sid, content) => (seen.push([sid, content]), { ok: true, route: 'background-resume', note: 'next turn' }),
    });
    expect(await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], d)).toBe(0);
    expect(seen[0][0]).toBe('s7');
    expect(seen[0][1]).toContain('\nhi');
    expect(w.peer).toEqual([]);
    expect(JSON.parse(d.outLines[0]).route).toBe('background-resume');
  });

  it('viaBackground null → the peer socket; a not-confirmed hand-off fails without a second route', async () => {
    const w = world({});
    const nul = fakeDeps(w, { liveRegistrations: () => [reg], viaBackground: async () => null });
    expect(await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], nul)).toBe(0);
    expect(w.peer).toHaveLength(1);
    const unconf = fakeDeps(w, {
      liveRegistrations: () => [reg],
      viaBackground: async () => ({ ok: false, route: 'background-unconfirmed', note: 'not confirmed' }),
    });
    expect(await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], unconf)).toBe(1);
    expect(w.peer).toHaveLength(1);
  });

  it('arrived: sent is what the transcript shows; else it says so, once written, and is not "failed"', async () => {
    const w = world({});
    const asked: unknown[] = [];
    const ask = async (came: { kind: string; why?: string }) => {
      const d = fakeDeps(w, { liveRegistrations: () => [reg], arrived: async (...a) => (asked.push(a.slice(0, 2)), came) });
      return { code: await runSendCli(['uds:/tmp/cc-socks/7.sock', 'hi'], d), said: JSON.parse([...d.outLines, ...d.errLines][0]) };
    };
    expect(await ask({ kind: 'arrived' })).toMatchObject({ code: 0, said: { note: expect.stringMatching(/its transcript shows/) } });
    expect(asked[0]).toEqual([reg.sessionId, JSON.parse(w.peer[0].line).msg_id]);
    expect(await ask({ kind: 'not-seen' })).toMatchObject({ code: 1, said: { unsure: true, error: expect.stringMatching(/does not show.*not sent again/) } });
    expect(await ask({ kind: 'cannot-tell', why: 'no transcript' })).toMatchObject({ code: 1, said: { unsure: true, error: expect.stringMatching(/cannot be told: no transcript/) } });
    expect(w.peer).toHaveLength(3);
  });
});
