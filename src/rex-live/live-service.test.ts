import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import type { Socket } from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { inputFrom } from '../main/ipc/rex-live';
import { decodeFrames, encodeFrame } from '../cli/codex-rpc';
import { createLiveService, LiveMessage, PaneSession } from './live-service';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }));

const u8 = (b: Buffer) => b as unknown as Uint8Array;
const id = (kind: string, n: number) => `${kind}:00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const NONCE = 77n;
const snapshot = Buffer.from([...Buffer.from('GHOSTSNP\x01\x00', 'latin1'), 6, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

/** Two panes, `api tests` and `docs`, on a socket: enough of a Rex server for the service. */
const fakeRex = async (opts: { snapshot?: Buffer; refuseHello?: boolean; onProcess?: () => Promise<void>; looksMs?: number[]; silent?: (method: string) => boolean; refuse?: (method: string) => boolean; sendFails?: () => boolean } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rexl-'));
  // A space, as in the real path under "Application Support".
  fs.mkdirSync(path.join(dir, 'a b'));
  const file = path.join(dir, 'a b', 's.sock');
  const calls: { method: string; payload: any }[] = [];
  const open = { control: new Set<Socket>(), data: new Set<Socket>() };
  const names: Record<string, string> = { [id('session', 1)]: 'api tests', [id('session', 2)]: 'docs' };
  const foreground: Record<string, number> = { [id('block', 1)]: 501, [id('block', 2)]: 502 };
  /** The name of the program in front, where it matters. */
  const program: Record<string, string> = {};
  const processOf = (block: string) => ({ foreground: { pid: foreground[block], name: program[block] ?? 'zsh', cwd: '/work/acme' }, ancestors: [{ pid: 400, name: 'login' }] });
  const send = (s: Socket, data: Buffer | object) => s.write(u8(Buffer.isBuffer(data) ? encodeFrame(data, 2) : encodeFrame(Buffer.from(JSON.stringify(data)), 1)));
  const answer = (method: string, p: any): any => {
    if (method === 'session.list' || method === 'session.attach_all') return { sessions: Object.entries(names).map(([session_id, label]) => ({ session_id, label })) };
    if (method === 'session.view') {
      const n = p.session_id.slice(-1);
      return { session_id: p.session_id, label: names[p.session_id], windows: [{ label: 'Window 0a1b2c3d', layers: [{ blocks: [{ block_id: id('block', n), creator_name: 'com.superlogical.terminal' }] }] }] };
    }
    if (method === 'data.connect') return { ticket: Buffer.alloc(16, Number(p.block_id.slice(-1))).toString('base64url') };
    if (method.endsWith('.process')) return processOf(p.block_id);
    if (method.endsWith('.size')) return { columns: 150, rows: 42 };
    if (method.endsWith('.format')) return { content: `screen of ${p.block_id.slice(-1)}` };
    return {};
  };
  const server = http.createServer();
  server.on('upgrade', (req, socket: Socket) => {
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const kind = req.url === '/api/data' ? 'data' : 'control';
    open[kind].add(socket);
    socket.on('close', () => open[kind].delete(socket));
    socket.on('error', () => undefined);
    let rest: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      const got = decodeFrames(Buffer.concat([u8(rest), u8(chunk)]));
      rest = got.rest;
      for (const f of got.frames) {
        if (f.opcode === 8) socket.end();
        else if (kind === 'data') {
          const welcome = Buffer.alloc(32);
          welcome[0] = 0x81;
          welcome.writeBigUInt64LE(NONCE, 24);
          send(socket, welcome);
          send(socket, opts.snapshot ?? snapshot);
        } else {
          const m = JSON.parse(f.payload.toString());
          if (m.type === 'hello') {
            if (opts.refuseHello) socket.end();
            else send(socket, { type: 'welcome', client: { id: 'client:1' } });
            continue;
          }
          calls.push({ method: m.method, payload: m.payload });
          if (opts.silent?.(m.method)) continue;
          if (opts.refuse?.(m.method)) {
            send(socket, { type: 'response', id: m.id, error: { code: 'conflict', message: 'the block is not a terminal' } });
            continue;
          }
          const payload = answer(m.method, m.payload);
          const late = m.method.endsWith('.process') ? opts.onProcess?.() : undefined;
          if (late) late.then(() => send(socket, { type: 'response', id: m.id, payload }));
          else send(socket, { type: 'response', id: m.id, payload });
        }
      }
    });
  });
  await new Promise<void>((r) => server.listen(file, r));
  return {
    endpoint: `unix://${file.replace(/ /g, '%20')}`,
    calls,
    open,
    names,
    foreground,
    program,
    /** Rex says at once that another program is in front, and which. */
    front: (n: number, pid: number, name = 'zsh') => {
      const block = id('block', n);
      foreground[block] = pid;
      program[block] = name;
      const event = { type: 'block_event', payload: { block_id: block, name: 'process_changed', payload: processOf(block) } };
      open.control.forEach((c) => send(c, { type: 'event', seq: 1, payload: { type: 'session_event', payload: { session_id: id('session', n), event } } }));
    },
    output: (s: string) => open.data.forEach((d) => send(d, Buffer.from(s))),
    event: (session: string, type: string, payload = {}) =>
      open.control.forEach((c) => send(c, { type: 'event', seq: 1, payload: { type: 'session_event', payload: { session_id: session, event: { type, payload } } } })),
    stop: () => {
      [...open.control, ...open.data].forEach((s) => s.destroy());
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
};

const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};

let stops: (() => void)[] = [];
afterEach(() => {
  stops.forEach((s) => s());
  stops = [];
});

const setup = async (opts: Parameters<typeof fakeRex>[0] = {}) => {
  const rex = await fakeRex(opts);
  const sent: Record<number, LiveMessage[]> = {};
  const claude: Record<number, PaneSession> = { 501: { sessionId: 'aaaa', title: 'fix login', pid: 501 } };
  const at = (n: number) => ({ endpoint: rex.endpoint, session: id('session', n), block: id('block', n) });
  const service = createLiveService({
    endpoint: async () => rex.endpoint,
    paneOf: async (pid) => (pid === 501 ? at(1) : { message: 'Rex did not confirm which pane the session is in.' }),
    readClaudes: () => async (pids) => pids.map((p) => claude[p]).find(Boolean) ?? null,
    send: (view, messages) => {
      if (opts.sendFails?.()) throw new Error('the page is gone');
      (sent[view] ??= []).push(...messages);
    },
    timeoutMs: 80,
    looksMs: opts.looksMs ?? [5, 60],
  });
  stops.push(() => service.close(), rex.stop);
  return { rex, service, sent, claude, at };
};

const typed = (calls: { method: string; payload: any }[]) => calls.filter((c) => c.method === 'client.action' || c.method === 'block.event');

describe('the live view of a Rex pane', () => {
  it('lists the panes by the names of Rex, with the Claude session in them', async () => {
    const { service, at } = await setup();
    expect(await service.panes()).toEqual({
      ok: true,
      panes: [
        { ...at(1), name: 'api tests', about: 'zsh · acme', claude: { sessionId: 'aaaa', title: 'fix login', pid: 501 } },
        { ...at(2), name: 'docs', about: 'zsh · acme' },
      ],
    });
  });

  it("opens a session's pane, shows it and what follows, and changes nothing in Rex", async () => {
    const { rex, service, sent } = await setup();
    expect(await service.open(7, { pid: 501 })).toMatchObject({ ok: true, name: 'api tests', claude: { title: 'fix login' } });
    expect(sent[7]).toContainEqual({ kind: 'paint', cols: 150, rows: 42, text: 'screen of 1' });
    rex.output(`a\x1b_rex1;${NONCE};{"type":"resize","cols":100,"rows":30}\x1b\\b`);
    await until(() => sent[7].some((m) => m.kind === 'size'));
    expect(rex.calls.map((c) => c.method).filter((m) => /own|resize|focus|close|destroy|select|set_|new_|move/.test(m))).toEqual([]);
  });

  it('keys go to the pane that is shown; those of the view before are refused', async () => {
    const { rex, service, at } = await setup();
    await service.open(1, { address: at(1) });
    await service.open(2, { address: at(2) });
    rex.calls.length = 0;
    expect(await service.type(1, 0, { kind: 'text', text: 'y' })).toMatchObject({ ok: false });
    expect(typed(rex.calls)).toEqual([]);
    expect(await service.type(2, 0, { kind: 'text', text: 'y' })).toEqual({ ok: true });
    expect(typed(rex.calls).map((c) => c.payload.block_id)).toEqual([id('block', 2)]);
  });

  it('closing it closes the two connections, and an old number closes nothing', async () => {
    const { rex, service, at } = await setup();
    await service.open(1, { address: at(1) });
    expect([rex.open.control.size, rex.open.data.size]).toEqual([1, 1]);
    service.close(99);
    await new Promise((r) => setTimeout(r, 50));
    expect(rex.open.data.size).toBe(1);
    service.close(1);
    await until(() => rex.open.control.size + rex.open.data.size === 0);
  });

  it('a view that is left before it is open leaves no connection behind', async () => {
    const { rex, service, sent, at } = await setup();
    const first = service.open(1, { address: at(1) });
    const second = service.open(2, { address: at(2) });
    expect(await first).toMatchObject({ ok: false });
    expect(await second).toMatchObject({ ok: true, name: 'docs' });
    await until(() => rex.open.control.size === 1 && rex.open.data.size === 1);
    expect(sent[1]).toBeUndefined();
  });

  it('another program in the pane, or another name, is told', async () => {
    const { rex, service, sent, at } = await setup();
    await service.open(1, { address: at(1) });
    rex.foreground[id('block', 1)] = 999;
    rex.names[id('session', 1)] = 'renamed';
    rex.event(id('session', 1), 'session_view_changed', { revision: 9 });
    await until(() => sent[1].some((m) => m.kind === 'is'));
    expect(sent[1].find((m) => m.kind === 'is')).toMatchObject({ kind: 'is', name: 'renamed', session: null });
  });

  it('typing belongs to the program in front: a session that is stopped or ends takes it along', async () => {
    const { rex, service, sent } = await setup({ looksMs: [60, 90] });
    const opened = await service.open(1, { pid: 501 });
    expect(opened).toMatchObject({ ok: true, front: 0, claude: { title: 'fix login' } });
    rex.calls.length = 0;
    // ⌃Z: the session still runs, the shell is in front.
    rex.front(1, 400);
    await until(() => !!sent[1]?.some((m) => m.kind === 'is'));
    expect(rex.calls).toEqual([]); // known from the event itself, before anything was asked
    expect(sent[1].filter((m) => m.kind === 'is')).toEqual([{ kind: 'is', name: 'api tests', session: null, front: 1 }]);
    // Keys that were on their way to the session.
    expect(await service.type(1, 0, { kind: 'text', text: 'yes, go on' })).toEqual({ ok: false, message: expect.stringContaining('another program') });
    expect(typed(rex.calls)).toEqual([]);
    await until(() => rex.calls.filter((c) => c.method.endsWith('.process')).length === 2);
    await new Promise((r) => setTimeout(r, 30));
    expect(sent[1].filter((m) => m.kind === 'is')).toHaveLength(1);
    expect(await service.type(1, 1, { kind: 'text', text: 'ls' })).toEqual({ ok: true });
  });

  it('every key asks first: Rex tells of a change only up to a second later', async () => {
    const { rex, service, sent } = await setup({ looksMs: [5000] });
    await service.open(1, { pid: 501 });
    rex.calls.length = 0;
    rex.foreground[id('block', 1)] = 400; // no event yet
    const keys = ['a', 'b'].map((text) => service.type(1, 0, { kind: 'text', text }));
    for (const r of await Promise.all(keys)) expect(r).toEqual({ ok: false, message: expect.stringContaining('another program') });
    expect(typed(rex.calls)).toEqual([]);
    expect(sent[1].filter((m) => m.kind === 'is')).toMatchObject([{ session: null, front: 1 }]);
  });

  it('keys without an answer may still arrive: it says so and ends the view, so that nobody types them again there', async () => {
    let hangs = false;
    const { rex, service, sent } = await setup({ silent: (method) => hangs && method === 'client.action' });
    await service.open(1, { pid: 501 });
    hangs = true;
    const answer = await service.type(1, 0, { kind: 'text', text: 'yes' });
    expect(answer).toEqual({ ok: false, message: expect.stringContaining('may still arrive') });
    expect(sent[1][sent[1].length - 1]).toEqual({ kind: 'ended', message: expect.stringContaining('may still arrive') });
    await until(() => rex.open.control.size + rex.open.data.size === 0);
    expect(await service.type(1, 0, { kind: 'text', text: 'yes' })).toMatchObject({ ok: false });
  });

  it('a Rex that hangs before the key was sent: it says that nothing was sent', async () => {
    let hangs = false;
    const { rex, service, sent } = await setup({ silent: () => hangs });
    await service.open(1, { pid: 501 });
    hangs = true;
    expect(await service.type(1, 0, { kind: 'text', text: 'yes' })).toEqual({ ok: false, message: expect.stringMatching(/Nothing was sent/) });
    expect(sent[1][sent[1].length - 1]).toEqual({ kind: 'ended', message: expect.stringMatching(/Nothing was sent/) });
    expect(typed(rex.calls)).toEqual([]);
  });

  it('a refusal of Rex is one, and the view goes on', async () => {
    const { service } = await setup({ refuse: (method) => method === 'client.action' });
    await service.open(1, { pid: 501 });
    expect(await service.type(1, 0, { kind: 'text', text: 'y' })).toEqual({ ok: false, message: 'Rex did not take it: the block is not a terminal' });
    expect(await service.type(1, 0, { kind: 'paste', text: 'y' })).toEqual({ ok: true });
  });

  it('keys meant for the shell do not reach a session that has just started in it', async () => {
    const { rex, service, sent, at } = await setup({ looksMs: [5000] });
    await service.open(1, { address: at(2) });
    rex.calls.length = 0;
    rex.program[id('block', 2)] = 'claude'; // no event yet
    expect(await service.type(1, 0, { kind: 'text', text: 'ls' })).toEqual({ ok: false, message: expect.stringContaining('another program') });
    expect(typed(rex.calls)).toEqual([]);
    expect(sent[1].filter((m) => m.kind === 'is')).toMatchObject([{ session: { title: 'Claude Code' }, front: 1 }]);
  });

  it('a key that went wrong here does not take the later ones with it', async () => {
    let [hangs, fails] = [false, false];
    const { service, at } = await setup({ silent: () => hangs, sendFails: () => fails });
    await service.open(1, { address: at(1) });
    [hangs, fails] = [true, true];
    expect(await service.type(1, 0, { kind: 'text', text: 'a' })).toEqual({ ok: false, message: 'the page is gone' });
    [hangs, fails] = [false, false];
    await service.open(2, { address: at(2) });
    expect(await service.type(2, 0, { kind: 'text', text: 'b' })).toEqual({ ok: true });
  });

  it('keys keep their order', async () => {
    const { rex, service } = await setup();
    await service.open(1, { pid: 501 });
    await Promise.all([...'abcdef'].map((text) => service.type(1, 0, { kind: 'text', text })));
    expect(typed(rex.calls).map((c) => c.payload.args.data).join('')).toBe('abcdef');
  });

  it('a session that starts in a shown shell is known by its program, and by its name once it has one', async () => {
    const { rex, service, sent, claude, at } = await setup();
    expect(await service.open(1, { address: at(2) })).toMatchObject({ claude: null, front: 0 });
    rex.front(2, 777, 'claude');
    const is = () => (sent[1] ?? []).filter((m) => m.kind === 'is');
    await until(() => is().length === 1);
    expect(is()[0]).toMatchObject({ session: { title: 'Claude Code', pid: 777 }, front: 1 });
    // It registers later than the first look.
    claude[777] = { sessionId: 'bbbb', title: 'new one', pid: 777 };
    await until(() => is().length === 2);
    expect(is()[1]).toMatchObject({ session: { title: 'new one' }, front: 1 });
    rex.front(2, 502);
    await until(() => is().length === 3);
    expect(is()[2]).toMatchObject({ session: null, front: 2 });
  });

  it('a program that changes while the pane is being opened is told too', async () => {
    let calls = 0;
    const opts: Parameters<typeof fakeRex>[0] = {};
    const { rex, service, sent, at } = await setup(opts);
    opts.onProcess = async () => {
      if (++calls > 1) return;
      rex.foreground[id('block', 1)] = 999;
      rex.event(id('session', 1), 'session_view_changed', { revision: 9 });
      await new Promise((r) => setTimeout(r, 40));
    };
    expect(await service.open(1, { address: at(1) })).toMatchObject({ claude: { title: 'fix login' } });
    await until(() => !!sent[1]?.some((m) => m.kind === 'is'));
    expect(sent[1].find((m) => m.kind === 'is')).toMatchObject({ session: null });
  });

  it('what CodeV does not know is a sentence: a session elsewhere, another form, a server that will not talk, none at all', async () => {
    const one = await setup({ snapshot: Buffer.from('GHOSTSNP\x02\x00..........', 'latin1') });
    expect(await one.service.open(1, { pid: 77 })).toEqual({ ok: false, message: 'Rex did not confirm which pane the session is in.' });
    expect(await one.service.open(2, { pid: 501 })).toEqual({ ok: false, message: expect.stringContaining('a form CodeV does not know') });
    await until(() => one.rex.open.control.size + one.rex.open.data.size === 0);
    const two = await setup({ refuseHello: true });
    expect(await two.service.open(1, { pid: 501 })).toMatchObject({ ok: false });
    two.rex.stop();
    expect(await two.service.panes()).toEqual({ ok: false, message: 'no Rex server is running' });
  });
});

describe('what the page may type', () => {
  it('text without control characters, a paste, and keys by name', () => {
    expect(inputFrom({ kind: 'text', text: '中文' })).toEqual({ kind: 'text', text: '中文' });
    expect(inputFrom({ kind: 'text', text: 'y\r' })).toBeNull();
    expect(inputFrom({ kind: 'paste', text: 'a\nb' })).toEqual({ kind: 'paste', text: 'a\nb' });
    expect(inputFrom({ kind: 'key', key: 'enter', mods: 'ctrl+shift' })).toEqual({ kind: 'key', key: 'enter', mods: 'ctrl+shift' });
    expect(inputFrom({ kind: 'key', key: 'enter', mods: 'super' })).toBeNull();
    expect(inputFrom({ kind: 'close' })).toBeNull();
  });
});
