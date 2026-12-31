import * as http from 'http';
import * as net from 'net';
import { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { COOKIE_NAME, cookieValueFor } from './auth';
import {
  createRateLimiter,
  MAX_BODY_BYTES,
  REPLY_LIMIT,
  RemoteServerDeps,
  RemoteTranscript,
  startRemoteServer,
} from './server';

const TOKEN = 'k'.repeat(43);
const LOGIN = 'owner@example.com';
const ID = '0123abcd-0000-4000-8000-000000000001';

let server: http.Server | null = null;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = null;
});

const setup = async (over: Partial<RemoteServerDeps> = {}) => {
  let port = 0;
  const deps = {
    getAuthConfig: () => ({
      token: TOKEN,
      allowedLogins: [LOGIN],
      allowedHosts: [`127.0.0.1:${port}`],
    }),
    listSessions: vi.fn(async () => [
      { id: ID, title: '<b>hi</b>', titled: false, lastPrompt: '', project: 'p', account: '', live: true, status: 'idle' as const, lastActivity: 1 },
    ]),
    readSession: vi.fn(async (_id: string, limit: number) => ({
      title: 't',
      project: 'p',
      account: '',
      live: true,
      status: null,
      items: [{ id: '0:0', kind: 'progress' as const, text: 'reading' }].slice(0, limit),
      hasMore: false,
    })),
    reply: vi.fn(async () => ({ ok: true, via: 'test', message: 'delivered' })),
    answer: vi.fn(async () => ({ ok: true, via: 'sent' as const, message: 'Sent.' })),
    replyAvailable: () => true,
    ...over,
  };
  server = await startRemoteServer(deps as RemoteServerDeps, 0);
  port = (server.address() as AddressInfo).port;
  return { deps, port };
};

const call = (
  port: number,
  path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; paired?: boolean } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
  new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      host: `127.0.0.1:${port}`,
      'tailscale-user-login': LOGIN,
      ...(opts.paired === false ? {} : { cookie: `${COOKIE_NAME}=${cookieValueFor(TOKEN)}` }),
      ...(opts.headers || {}),
    };
    for (const k of Object.keys(headers)) if (headers[k] === '') delete headers[k];
    const r = http.request(
      { host: '127.0.0.1', port, path, method: opts.method || 'GET', headers, setHost: false },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body }));
      },
    );
    r.on('error', reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });

const postReply = (port: number, body: unknown, headers: Record<string, string> = {}) =>
  call(port, '/api/reply', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-codev-remote': '1', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('remote server', () => {
  it('binds loopback only', async () => {
    await setup();
    expect((server!.address() as AddressInfo).address).toBe('127.0.0.1');
  });

  it('runs no handler for an unauthenticated request', async () => {
    const { deps, port } = await setup();
    const cases = [
      call(port, '/api/sessions', { paired: false }),
      call(port, '/api/sessions', { headers: { 'tailscale-user-login': '' } }),
      call(port, '/api/sessions', { headers: { 'tailscale-user-login': 'x@example.com' } }),
      call(port, '/api/sessions', { headers: { host: 'evil.example' } }),
      call(port, `/api/session?id=${ID}`, { paired: false }),
      postReply(port, { id: ID, text: 'hi' }, { 'x-codev-remote': '' }),
      postReply(port, { id: ID, text: 'hi' }, { origin: 'https://evil.example' }),
    ];
    const statuses = (await Promise.all(cases)).map((r) => r.status);
    expect(statuses).toEqual([401, 401, 403, 403, 401, 403, 403]);
    expect(deps.listSessions).not.toHaveBeenCalled();
    expect(deps.readSession).not.toHaveBeenCalled();
    expect(deps.reply).not.toHaveBeenCalled();
  });

  it('protects the page and its script too', async () => {
    const { port } = await setup();
    expect((await call(port, '/', { paired: false })).status).toBe(401);
    expect((await call(port, '/app.js', { paired: false })).status).toBe(401);
    const html = await call(port, '/', { paired: false, headers: { accept: 'text/html' } });
    expect(html.status).toBe(401);
    expect(html.body).toContain('not paired');
    expect(html.body).not.toContain('<script');
  });

  it('pairs with the token: cookie set, token gone from the redirect', async () => {
    const { port } = await setup();
    const r = await call(port, `/?t=${TOKEN}`, { paired: false });
    expect(r.status).toBe(303);
    expect(r.headers.location).toBe('/');
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toContain(cookieValueFor(TOKEN));
    expect(cookie).toContain('HttpOnly');
    const again = await call(port, '/api/sessions', {
      paired: false,
      headers: { cookie: cookie.split(';')[0] },
    });
    expect(again.status).toBe(200);
  });

  it('serves the session list with security headers and no CORS', async () => {
    const { deps, port } = await setup();
    const r = await call(port, '/api/sessions?q=abc');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).rows[0].id).toBe(ID);
    expect(deps.listSessions).toHaveBeenCalledWith('abc');
    expect(r.headers['content-security-policy']).toContain("script-src 'self'");
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(Object.keys(r.headers).some((h) => h.startsWith('access-control-'))).toBe(false);
  });

  it('serves the page shell and its script', async () => {
    const { port } = await setup();
    const page = await call(port, '/');
    expect(page.status).toBe(200);
    expect(page.body).toContain('<script src="/app.js"');
    const js = await call(port, '/app.js');
    expect(js.headers['content-type']).toContain('javascript');
    // Session text is only ever set with textContent.
    expect(js.body).not.toContain('innerHTML');
  });

  it('validates the session id, and answers a known key with a few bytes', async () => {
    const base: RemoteTranscript = {
      title: 't', project: 'p', account: '', live: true, status: null, turn: null, ask: null, why: '', hasMore: false,
      items: [{ id: '0:0', kind: 'progress', text: 'reading' }],
    };
    let answer = base;
    const { deps, port } = await setup({ readSession: vi.fn(async () => answer) });
    expect((await call(port, '/api/session?id=../../etc')).status).toBe(400);
    expect(deps.readSession).not.toHaveBeenCalled();
    const r = await call(port, `/api/session?id=${ID}&limit=99999`);
    expect(deps.readSession).toHaveBeenCalledWith(ID, 400);
    const first = JSON.parse(r.body);
    expect(first.items[0].text).toBe('reading');
    const again = await call(port, `/api/session?id=${ID}&have=${first.key}`);
    expect(JSON.parse(again.body)).toEqual({ unchanged: true, key: first.key });
    // One more item, or only another status, is a change.
    for (const next of [{ ...base, items: [...base.items, { id: '9:0', kind: 'progress', text: 'x' }] }, { ...base, status: 'working' }]) {
      answer = next as RemoteTranscript;
      const changed = JSON.parse((await call(port, `/api/session?id=${ID}&have=${first.key}`)).body);
      expect(changed.unchanged).toBeUndefined();
      expect(changed.key).not.toBe(first.key);
    }
  });

  describe('POST /api/answer', () => {
    const good = { id: ID, request: 'a'.repeat(32), nonce: 'b'.repeat(32), choices: [{ picked: [0], text: '' }] };
    const post = (port: number, body: unknown, headers: Record<string, string> = {}, paired = true) =>
      call(port, '/api/answer', { method: 'POST', paired, headers: { 'content-type': 'application/json', 'x-codev-remote': '1', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

    it('only from a paired device and its own page', async () => {
      const { deps, port } = await setup();
      const statuses = [
        await post(port, good, {}, false),
        await post(port, good, { 'tailscale-user-login': 'x@example.com' }),
        await post(port, good, { 'x-codev-remote': '' }),
        await post(port, good, { origin: 'https://evil.example' }),
        await post(port, good, { 'content-type': 'text/plain' }),
      ].map((r) => r.status);
      expect(statuses).toEqual([401, 403, 403, 403, 415]);
      expect(deps.answer).not.toHaveBeenCalled();
    });

    it('passes on the choices, the key of the second tap, and nothing else', async () => {
      const { deps, port } = await setup();
      expect((await post(port, { ...good, behavior: 'allow' })).status).toBe(200);
      expect(deps.answer).toHaveBeenLastCalledWith(good);
      await post(port, { ...good, confirm: 'c'.repeat(32) });
      expect(deps.answer).toHaveBeenLastCalledWith({ ...good, confirm: 'c'.repeat(32) });
    });

    it('refuses another shape', async () => {
      const { deps, port } = await setup();
      for (const body of ['{', '[]', 'null', { ...good, id: 'x' }, { ...good, request: 'x' }, { ...good, nonce: undefined }, { ...good, choices: 'all' }, { ...good, confirm: true }]) {
        expect((await post(port, body)).status).toBe(400);
      }
      expect((await post(port, { ...good, choices: ['x'.repeat(70_000)] })).status).toBe(413);
      expect(deps.answer).not.toHaveBeenCalled();
    });

    it('a refusal is a 409, and answers share the limit of the replies', async () => {
      const { port } = await setup({ answer: vi.fn(async () => ({ ok: false, via: 'over' as const, message: 'Nothing was sent.' })) });
      expect((await post(port, good)).status).toBe(409);
      for (let i = 1; i < REPLY_LIMIT.count; i++) await postReply(port, { id: ID, text: 'hi' });
      expect((await post(port, good)).status).toBe(429);
    });
  });

  it('404s an unknown session', async () => {
    const { port } = await setup({ readSession: vi.fn(async () => null) });
    expect((await call(port, `/api/session?id=${ID}`)).status).toBe(404);
  });

  it('delivers a reply through the adapter', async () => {
    const { deps, port } = await setup();
    const r = await postReply(port, { id: ID, text: 'hello' });
    expect(r.status).toBe(200);
    expect(deps.reply).toHaveBeenCalledWith(ID, 'hello', {}, false);
  });

  it('passes the second tap through: confirm busy with its state, or resume, and nothing else', async () => {
    const { deps, port } = await setup();
    expect((await postReply(port, { id: ID, text: 'a', confirm: 'busy', state: 'working' })).status).toBe(200);
    expect(deps.reply).toHaveBeenLastCalledWith(ID, 'a', { busy: 'working' }, false);
    expect((await postReply(port, { id: ID, text: 'a', confirm: 'busy', state: 'needs-attention+command' })).status).toBe(200);
    expect(deps.reply).toHaveBeenLastCalledWith(ID, 'a', { busy: 'needs-attention+command' }, false);
    expect((await postReply(port, { id: ID, text: 'b', confirm: 'resume' })).status).toBe(200);
    expect(deps.reply).toHaveBeenLastCalledWith(ID, 'b', { resume: true }, false);
    for (const confirm of ['yes', true, 1, ['busy'], { busy: true }, 'BUSY', '']) {
      const r = await postReply(port, { id: ID, text: 'c', confirm });
      expect([confirm, r.status]).toEqual([confirm, 400]);
    }
    // A busy confirmation without the state it was shown for, or with a made-up one.
    for (const state of [undefined, '', 'idle', 'anything', 'working+working', true, ['working']]) {
      const r = await postReply(port, { id: ID, text: 'c', confirm: 'busy', state });
      expect([state, r.status]).toEqual([state, 400]);
    }
    expect(deps.reply).toHaveBeenCalledTimes(3);
  });

  it('takes the text for typed only when the page says so', async () => {
    const { deps, port } = await setup();
    for (const [typed, taken] of [[true, true], [undefined, false], ['true', false], [1, false]] as const) {
      await postReply(port, { id: ID, text: 'a', typed });
      expect(deps.reply).toHaveBeenLastCalledWith(ID, 'a', {}, taken);
    }
  });

  it('gives the first answer again to a try it has seen, and sends nothing', async () => {
    const { deps, port } = await setup();
    const body = { id: ID, text: 'a', attempt: 'aaaabbbbccccdddd' };
    const first = await postReply(port, body);
    expect(await postReply(port, body)).toMatchObject({ status: first.status });
    expect(deps.reply).toHaveBeenCalledTimes(1);
    await postReply(port, { ...body, attempt: 'eeeeffff00001111' });
    expect(deps.reply).toHaveBeenCalledTimes(2);
  });

  it('a confirmation still needs the page header, like every POST', async () => {
    const { deps, port } = await setup();
    const r = await call(port, '/api/reply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: ID, text: 'x', confirm: 'busy', state: 'working' }),
    });
    expect(r.status).toBe(403);
    expect(deps.reply).not.toHaveBeenCalled();
  });

  it('a refusal that asks for confirmation is a 409 carrying its reason', async () => {
    const { port } = await setup({
      reply: vi.fn(async () => ({ ok: false, via: 'confirm-busy', message: 'The session is working right now. Send anyway?' })),
    });
    const r = await postReply(port, { id: ID, text: 'x' });
    expect(r.status).toBe(409);
    expect(JSON.parse(r.body)).toMatchObject({ ok: false, via: 'confirm-busy' });
  });

  it('rejects bad reply bodies before delivering', async () => {
    const { deps, port } = await setup();
    expect((await postReply(port, { id: 'nope', text: 'x' })).status).toBe(400);
    expect((await postReply(port, { id: ID, text: '   ' })).status).toBe(400);
    expect((await postReply(port, '{bad')).status).toBe(400);
    expect((await postReply(port, { id: ID, text: 'x'.repeat(MAX_BODY_BYTES + 10) })).status).toBe(413);
    const form = await call(port, '/api/reply', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-codev-remote': '1' },
      body: 'id=1',
    });
    expect(form.status).toBe(415);
    expect(deps.reply).not.toHaveBeenCalled();
  });

  it('rate-limits replies', async () => {
    const { deps, port } = await setup();
    const results: number[] = [];
    for (let i = 0; i < REPLY_LIMIT.count + 2; i++) {
      results.push((await postReply(port, { id: ID, text: `m${i}` })).status);
    }
    expect(results.filter((s) => s === 200)).toHaveLength(REPLY_LIMIT.count);
    expect(results.slice(-2)).toEqual([429, 429]);
    expect(deps.reply).toHaveBeenCalledTimes(REPLY_LIMIT.count);
  });

  it('a refused delivery is a 409 carrying its message', async () => {
    const { port } = await setup({
      reply: vi.fn(async () => ({ ok: false, via: 'none', message: 'not running' })),
    });
    const r = await postReply(port, { id: ID, text: 'x' });
    expect(r.status).toBe(409);
    expect(JSON.parse(r.body).message).toBe('not running');
  });

  it('hides handler errors', async () => {
    const { port } = await setup({
      listSessions: vi.fn(async () => {
        throw new Error('secret path /Users/x');
      }),
    });
    const r = await call(port, '/api/sessions');
    expect(r.status).toBe(500);
    expect(r.body).not.toContain('secret');
  });
});

describe('createRateLimiter', () => {
  it('allows count per window, then frees up', () => {
    const allow = createRateLimiter(2, 1000);
    expect([allow(0), allow(10), allow(20)]).toEqual([true, true, false]);
    expect(allow(1001)).toBe(true);
  });
});

/** One raw HTTP/1.1 request, so a header can be sent twice exactly as written. */
const rawRequest = (port: number, lines: string[], body = ''): Promise<number> =>
  new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      sock.end([...lines, `content-length: ${Buffer.byteLength(body)}`, 'connection: close', '', body].join('\r\n'));
    });
    let data = '';
    sock.on('data', (c) => (data += c));
    sock.on('end', () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1] ?? 0)));
    sock.on('error', reject);
  });

describe('remote server: repeated headers on the wire', () => {
  it('refuses a repeated identity, host or page header; joins a split cookie', async () => {
    const { deps, port } = await setup();
    const host = `host: 127.0.0.1:${port}`;
    const login = `tailscale-user-login: ${LOGIN}`;
    const cookie = `cookie: ${COOKIE_NAME}=${cookieValueFor(TOKEN)}`;
    const get = (...h: string[]) => rawRequest(port, ['GET /api/sessions HTTP/1.1', ...h]);
    expect(await get(host, login, cookie)).toBe(200);
    // Node would join these to "owner@example.com, owner@example.com", or keep the first Host.
    expect(await get(host, login, login, cookie)).toBe(401);
    expect(await get(host, 'host: evil.example', login, cookie)).toBe(403);
    expect(await get(host, login, 'cookie: a=1', cookie)).toBe(200);
    const post = (...h: string[]) =>
      rawRequest(
        port,
        ['POST /api/reply HTTP/1.1', host, login, cookie, 'content-type: application/json', ...h],
        JSON.stringify({ id: ID, text: 'hi' }),
      );
    expect(await post('x-codev-remote: 1', 'x-codev-remote: 1')).toBe(403);
    expect(await post('x-codev-remote: 1', 'origin: https://evil.example', `origin: http://127.0.0.1:${port}`)).toBe(403);
    expect(deps.reply).not.toHaveBeenCalled();
    expect(await post('x-codev-remote: 1')).toBe(200);
  });
});
