import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSendDeps, deliverScheduledWith, reachableSessionIds } from './cli/codev-session';
import { realSendDeps } from './cli/session-send';
import {
  addScheduled,
  listState,
  DoneRecord,
  ScheduledSend,
} from './cli/scheduled-send';
import type { SendDeps } from './cli/session-send';
import type { Registration } from './cli/session-self';
import type { LiveSession } from './live-sessions';
import {
  backgroundRoute,
  startScheduledSendRunner,
} from './scheduled-send-runner';

const SID = 'cccccccc-0000-4000-8000-000000000001';
const proc = (over: Partial<LiveSession> = {}): LiveSession =>
  ({
    pid: 10,
    sessionId: SID,
    cwd: '/p',
    rssKb: 1,
    tty: null,
    uptimeSec: 1,
    registered: true,
    ...over,
  }) as LiveSession;

describe('backgroundRoute', () => {
  const route = (
    procs: LiveSession[],
    status: string | undefined,
    out: unknown,
    calls: unknown[] = [],
  ) =>
    backgroundRoute({
      liveProcesses: async () => procs,
      statusOf: async () => (status ? { status } : undefined),
      sendToBackground: async (req) => (calls.push(req), out as never),
    });

  it('a background session with no viewer gets a real next turn', async () => {
    const calls: { text: string }[] = [];
    const r = await route(
      [proc({ background: true } as Partial<LiveSession>)],
      'busy',
      { kind: 'sent', afterMs: 8200 },
      calls,
    )(SID, 'env\ntext');
    expect(r).toMatchObject({ ok: true, route: 'background-resume' });
    expect(calls[0].text).toBe('env\ntext');
  });

  it('a session in a tab, one with a viewer, or one waiting on a prompt → null (the peer socket)', async () => {
    const calls: unknown[] = [];
    expect(
      await route([proc({ tty: 'ttys001' })], 'idle', null, calls)(SID, 'x'),
    ).toBeNull();
    expect(
      await route(
        [
          proc({
            background: true,
            viewer: { pid: 11, tty: 'ttys002' },
          } as Partial<LiveSession>),
        ],
        'idle',
        null,
        calls,
      )(SID, 'x'),
    ).toBeNull();
    expect(
      await route(
        [proc({ background: true } as Partial<LiveSession>)],
        'needs-attention',
        null,
        calls,
      )(SID, 'x'),
    ).toBeNull();
    expect(calls).toEqual([]);
  });

  it('makes the command, which can take seconds, before its last look at the session', async () => {
    let status = 'idle';
    const sent: unknown[] = [];
    const deps = {
      liveProcesses: async () => [
        proc({ background: true } as Partial<LiveSession>),
      ],
      statusOf: async () => ({ status }),
      backgroundLine: async () => {
        status = 'needs-attention'; // a prompt opens while git thinks
        return 'claude --resume x';
      },
      sendToBackground: async (req: { line?: string | null }) => {
        sent.push(req.line);
        return { kind: 'sent' as const, afterMs: 1 };
      },
    };
    expect(await backgroundRoute(deps)(SID, 'x')).toBeNull();
    expect(sent).toEqual([]);
    status = 'idle';
    deps.backgroundLine = async () => 'claude --resume x';
    expect(await backgroundRoute(deps)(SID, 'x')).toMatchObject({ ok: true });
    expect(sent).toEqual(['claude --resume x']);
  });

  it('a hidden resume that could not start → null; one not confirmed → failed (never a second route)', async () => {
    const bg = [proc({ background: true } as Partial<LiveSession>)];
    expect(
      await route(bg, 'idle', { kind: 'spawn-failed', message: 'no dir' })(
        SID,
        'x',
      ),
    ).toBeNull();
    expect(
      await route(bg, 'idle', { kind: 'not-confirmed' })(SID, 'x'),
    ).toMatchObject({ ok: false, route: 'background-unconfirmed' });
  });

  it('without the background route at all → null', async () => {
    const r = backgroundRoute({
      liveProcesses: async () => [
        proc({ background: true } as Partial<LiveSession>),
      ],
      statusOf: async () => undefined,
    });
    expect(await r(SID, 'x')).toBeNull();
  });
});

describe('deliverScheduledWith', () => {
  const reg = {
    messagingSocketPath: '/tmp/cc-socks/7.sock',
    name: 'parked',
    sessionId: SID,
  } as Registration;
  const base = (peer: string[], over: Partial<SendDeps> = {}): SendDeps => ({
    out: () => undefined,
    err: () => undefined,
    env: {},
    cwd: () => '/elsewhere',
    resolveClaude: (q) =>
      q === SID
        ? [
            {
              sessionId: SID,
              title: 'parked',
              account: 'main',
              sendTo: 'uds:/tmp/cc-socks/7.sock',
            },
          ]
        : [],
    liveRegistrations: () => [reg],
    codexHomes: () => [],
    preferredHome: () => null,
    socketOf: () => null,
    connect: async () => {
      throw new Error('no');
    },
    writePeer: async (_s, line) => {
      peer.push(line);
    },
    queue: async () => '',
    isSocket: () => false,
    newId: () => 'fresh-id',
    readStdin: async () => '',
    ...over,
  });
  const e = (over: Partial<ScheduledSend> = {}): ScheduledSend => ({
    v: 1,
    id: 'ffffffff-0000-4000-8000-000000000001',
    target: `claude:${SID}`,
    text: 'auto-resume. Step 1',
    dueAt: '',
    createdAt: '',
    creator: 'night-hook',
    sender: {
      kind: 'claude',
      name: 'night-hook',
      replyTo: 'uds:/tmp/cc-socks/7.sock',
    },
    noReply: true,
    cwd: '/p',
    ...over,
  });

  it('sends as the creator would: recorded sender, its id, no reply line, even to the creating session', async () => {
    const peer: string[] = [];
    const r = await deliverScheduledWith(
      e(),
      base(peer, {
        env: { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/7.sock' },
      }),
    );
    expect(r).toMatchObject({ ok: true });
    expect(r.detail).toMatch(/^claude-peer: /);
    const line = JSON.parse(peer[0]);
    expect(line.msg_id).toBe('ffffffff-0000-4000-8000-000000000001');
    expect(line.message.content).toContain('from night-hook');
    expect(line.message.content).toContain('no reply needed');
    expect(line.message.content).not.toContain('[to answer');
  });

  it('a text that is exactly "-" is sent, not read from stdin', async () => {
    const peer: string[] = [];
    expect((await deliverScheduledWith(e({ text: '-' }), base(peer))).ok).toBe(
      true,
    );
    expect(JSON.parse(peer[0]).message.content.split('\n')[1]).toBe('-');
  });

  it('names the closed sessions a message can wait for', async () => {
    const closed = { sessionId: SID, title: 'parked', account: 'main', sendTo: null as string | null };
    const none = base([], { resolveClaude: () => [closed] });
    expect(await deliverScheduledWith(e(), none)).toMatchObject({ ok: false, notRunning: SID });
    // A full id no history knows (`claude --bg "…"`), and a socket nobody listens on.
    expect((await deliverScheduledWith(e(), base([], { resolveClaude: () => [] }))).notRunning).toBe(SID);
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const dead = base([], { writePeer: () => Promise.reject(refused) });
    expect((await deliverScheduledWith(e(), dead)).notRunning).toBe(SID);
  });

  it('waits for one session, not for whichever of several opens first', async () => {
    const two = [SID, SID.replace(/^./, '0')].map((sessionId) => ({ sessionId, title: 'parked', account: 'main', sendTo: null as string | null }));
    const r = await deliverScheduledWith(e({ target: 'parked' }), base([], { resolveClaude: () => two }));
    expect(r.ok).toBe(false);
    expect(r.notRunning).toBeUndefined();
    expect(r.detail).toContain('none of the 2 sessions');
  });

  it('sends one that waited to its session, whatever has the title now', async () => {
    const peer: string[] = [];
    const held = { since: '', sessionId: SID, retries: 0, triedAt: '' };
    // base() knows SID only, no title.
    expect((await deliverScheduledWith(e({ target: 'parked', held }), base(peer))).ok).toBe(true);
    expect(peer).toHaveLength(1);
  });

  it('waits for nothing when it may have arrived, or when no session is meant', async () => {
    const cut = base([], { writePeer: () => Promise.reject(Object.assign(new Error('EPIPE'), { code: 'EPIPE' })) });
    expect((await deliverScheduledWith(e(), cut)).notRunning).toBeUndefined();
    expect((await deliverScheduledWith(e({ target: 'claude:gone' }), base([]))).notRunning).toBeUndefined();
    const unsure = base([], { viaBackground: async () => ({ ok: false, route: 'background-unconfirmed', note: 'x' }) });
    expect((await deliverScheduledWith(e(), unsure)).notRunning).toBeUndefined();
    expect(await deliverScheduledWith(e(), unsure)).toMatchObject({ ok: false, unsure: true });
    expect(await deliverScheduledWith(e(), base([], { arrived: async () => ({ kind: 'not-seen' }) }))).toMatchObject({ ok: false, unsure: true });
    expect(await deliverScheduledWith(e(), base([], { arrived: async () => ({ kind: 'arrived' }) }))).toMatchObject({ ok: true });
  });

  it('a target that is not running fails with the reason', async () => {
    const r = await deliverScheduledWith(
      e({ target: 'claude:gone' }),
      base([]),
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('no Claude session matches "gone"');
  });
});

describe('buildSendDeps reply command', () => {
  it('null switches the Codex reply command off; undefined keeps the CLI’s own', () => {
    const quiet = () => undefined;
    expect(buildSendDeps(quiet, undefined, null).codexReplyCommand).toBeNull();
    expect(
      buildSendDeps(quiet, undefined, "ELECTRON_RUN_AS_NODE=1 'x' 'y' send")
        .codexReplyCommand,
    ).toBe("ELECTRON_RUN_AS_NODE=1 'x' 'y' send");
    expect(buildSendDeps(quiet).codexReplyCommand).toBe(
      realSendDeps(buildSendDeps(quiet)).codexReplyCommand,
    );
  });
});

describe('startScheduledSendRunner', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-runner-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('catches up at start, writes its heartbeat, and passes never overlap', async () => {
    const now = new Date('2026-12-22T03:40:00.000Z');
    addScheduled(dir, {
      v: 1,
      id: 'ffffffff-0000-4000-8000-000000000002',
      target: 'x',
      text: 't',
      dueAt: '2026-12-22T03:33:00.000Z',
      createdAt: '',
      creator: 'c',
      sender: { kind: 'terminal', name: 'c', replyTo: null },
      noReply: true,
      cwd: '/',
    });
    let fire: () => void = () => undefined;
    let delivered = 0;
    const r = startScheduledSendRunner({
      dir,
      instance: 'test',
      now: () => now,
      log: () => undefined,
      deliver: async () => (delivered++, { ok: true, detail: 'ok' }),
      setInterval: (fn) => ((fire = fn), 1),
      clearInterval: () => undefined,
    });
    const again = r.tick(); // while the first pass runs: the same pass
    const done = await again;
    expect(delivered).toBe(1);
    expect(done.map((d) => d.outcome)).toEqual(['sent']);
    fire();
    await r.tick();
    expect(delivered).toBe(1);
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'runner.json'), 'utf-8')),
    ).toMatchObject({ pid: process.pid, instance: 'test' });
    expect(listState<DoneRecord>(dir, 'done')).toHaveLength(1);
    r.stop();
  });

  it('keeps its heartbeat fresh while a long batch is still sending', async () => {
    let t = new Date('2026-12-22T03:40:00.000Z');
    addScheduled(dir, {
      v: 1,
      id: 'ffffffff-0000-4000-8000-000000000003',
      target: 'x',
      text: 't',
      dueAt: '2026-12-22T03:33:00.000Z',
      createdAt: '',
      creator: 'c',
      sender: { kind: 'terminal', name: 'c', replyTo: null },
      noReply: true,
      cwd: '/',
    });
    let release: () => void = () => undefined;
    const r = startScheduledSendRunner({
      dir,
      instance: null,
      now: () => t,
      log: () => undefined,
      deliver: () =>
        new Promise((res) => (release = () => res({ ok: true, detail: 'ok' }))),
      setInterval: () => 1,
      clearInterval: () => undefined,
    });
    await new Promise((res) => setTimeout(res, 10));
    t = new Date('2026-12-22T03:45:00.000Z');
    const busy = r.tick();
    const beat = JSON.parse(
      fs.readFileSync(path.join(dir, 'runner.json'), 'utf-8'),
    );
    expect(beat.at).toBe('2026-12-22T03:45:00.000Z');
    release();
    await busy;
    r.stop();
  });
});

it('the runner passes the cheap check on: a closed session is not looked up again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-runner-'));
  try {
    addScheduled(dir, {
      v: 1, id: 'ffffffff-0000-4000-8000-000000000009', target: 'x', text: 't', dueAt: new Date().toISOString(),
      createdAt: '', creator: 'c', cwd: '/', noReply: true, sender: { kind: 'terminal', name: 'n', replyTo: null },
    });
    const deliver = vi.fn(async () => ({ ok: false, detail: 'closed', notRunning: SID }));
    const log: string[] = [];
    const r = startScheduledSendRunner({
      dir, deliver, instance: null, runningNow: () => new Set(), log: (l) => log.push(l),
      setInterval: () => 0, clearInterval: () => undefined,
    });
    await r.tick();
    await r.tick();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(log.join()).toContain('held');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('reachableSessionIds: a process, a socket, and a person at it', async () => {
  const root = fs.mkdtempSync('/tmp/codev-reach-');
  const server = net.createServer().listen(path.join(root, 's.sock'));
  await new Promise((r) => server.once('listening', r));
  try {
    fs.mkdirSync(path.join(root, 'sessions'));
    const reg = (pid: number, sessionId: string, over: object = {}) =>
      fs.writeFileSync(
        path.join(root, 'sessions', `${pid}.json`),
        JSON.stringify({ pid, sessionId, cwd: '/w', entrypoint: 'cli', messagingSocketPath: path.join(root, 's.sock'), ...over }),
      );
    reg(1, SID);
    reg(2, SID.replace(/1$/, '2'));
    reg(3, SID.replace(/1$/, '3'), { messagingSocketPath: path.join(root, 'gone.sock') });
    reg(4, SID.replace(/1$/, '4'), { entrypoint: 'sdk-cli' });
    const account = { label: 'main', dir: root, configDirEnv: null as string | null, isAnchor: true };
    expect([...reachableSessionIds([account], (pid) => pid !== 2)]).toEqual([SID]);
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
