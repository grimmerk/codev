import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { COOKIE_NAME, cookieValueFor } from './auth';
import { readRemoteAccessConfig } from './config';
import { createRemoteAccessController, RemoteAccessController } from './controller';

const DNS = 'mac.example-tailnet.ts.net';
const LOGIN = 'owner@example.com';
const BIN = '/fake/tailscale';

/** A fake `tailscale` CLI holding a serve config in memory. */
const fakeTailscale = (initial: Record<string, any> = {}, backend = 'Running') => {
  const serve: { TCP: Record<string, any>; Web: Record<string, any>; Foreground?: Record<string, any> } = {
    TCP: { ...(initial.TCP || {}) },
    Web: { ...(initial.Web || {}) },
    ...(initial.Foreground ? { Foreground: initial.Foreground } : {}),
  };
  const calls: string[][] = [];
  const runSync = (_bin: string, args: string[]) => {
    calls.push(args);
    const out = (v: unknown) => ({ ok: true, stdout: JSON.stringify(v), stderr: '' });
    if (args[0] === 'status') {
      return out({
        BackendState: backend,
        Self: { DNSName: `${DNS}.`, UserID: 1 },
        User: { '1': { LoginName: LOGIN } },
      });
    }
    if (args[0] === 'serve' && args[1] === 'status') return out(serve);
    if (args[0] === 'serve' && args[1] === '--bg') {
      const port = args.find((a) => a.startsWith('--https='))!.split('=')[1];
      serve.TCP[port] = { HTTPS: true };
      serve.Web[`${DNS}:${port}`] = { Handlers: { '/': { Proxy: args[args.length - 1] } } };
      return { ok: true, stdout: '', stderr: '' };
    }
    if (args[0] === 'serve' && args[2] === 'off') {
      if (fx.failNextOff) {
        fx.failNextOff = false;
        return { ok: false, stdout: '', stderr: 'boom' };
      }
      const port = args[1].split('=')[1];
      delete serve.TCP[port];
      delete serve.Web[`${DNS}:${port}`];
      return { ok: true, stdout: '', stderr: '' };
    }
    return { ok: false, stdout: '', stderr: 'unexpected' };
  };
  const run = async (bin: string, args: string[]) => runSync(bin, args);
  const fx = { serve, calls, run, runSync, failNextOff: false };
  return fx;
};

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

const get = (port: number, p: string, headers: Record<string, string>) =>
  new Promise<number>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, headers, setHost: false }, (res) => {
      res.resume();
      resolve(res.statusCode || 0);
    });
    r.on('error', reject);
    r.end();
  });

let dir = '';
let ctl: RemoteAccessController | null = null;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-remote-ctl-'));
});
afterEach(async () => {
  await ctl?.stop();
  ctl = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

const make = (ts: ReturnType<typeof fakeTailscale>, bin: string | null = BIN) =>
  (ctl = createRemoteAccessController({
    configPath: path.join(dir, 'remote-access.json'),
    findBin: () => bin,
    run: ts.run,
    runSync: ts.runSync,
    log: () => undefined,
    server: {
      listSessions: async () => [],
      readSession: async () => null,
      reply: async () => ({ ok: false, via: 'none', message: '' }),
      replyAvailable: () => false,
    },
  }));

const other443 = {
  TCP: { '443': { HTTPS: true } },
  Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
};

describe('remote access controller', () => {
  it('enable: one serve entry on the chosen port, the owner login, a token, a server', async () => {
    const ts = fakeTailscale(other443);
    const c = make(ts);
    const localPort = await freePort();
    const st = await c.enable({ localPort, httpsPort: 8443 });
    expect(st.error).toBe('');
    expect(st.enabled).toBe(true);
    expect(st.serve).toBe('ours');
    expect(st.allowedLogins).toEqual([LOGIN]);
    expect(st.pairingUrl).toMatch(new RegExp(`^https://${DNS}:8443/\\?t=.{43}`));
    expect(ts.calls).toContainEqual(['serve', '--bg', '--yes', '--https=8443', `http://127.0.0.1:${localPort}`]);
    // The pre-existing entry is untouched.
    expect(ts.serve.Web[`${DNS}:443`]).toEqual(other443.Web[`${DNS}:443`]);
    const cfg = readRemoteAccessConfig(path.join(dir, 'remote-access.json'));
    expect(cfg.enabled).toBe(true);
    expect((fs.statSync(path.join(dir, 'remote-access.json')).mode & 0o777)).toBe(0o600);
    // And the server answers a paired request.
    const ok = await get(localPort, '/api/sessions', {
      host: `${DNS}:8443`,
      'tailscale-user-login': LOGIN,
      cookie: `${COOKIE_NAME}=${cookieValueFor(cfg.token)}`,
    });
    expect(ok).toBe(200);
  });

  it('refuses a port another serve entry holds, and leaves it alone', async () => {
    const taken = {
      TCP: { '8443': { HTTPS: true } },
      Web: { [`${DNS}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } },
    };
    const ts = fakeTailscale(taken);
    const c = make(ts);
    const st = await c.enable({ localPort: await freePort(), httpsPort: 8443 });
    expect(st.enabled).toBe(false);
    expect(st.error).toMatch(/already used/);
    expect(st.listening).toBe(false);
    expect(ts.calls.some((a) => a.includes('off') || a.includes('--bg'))).toBe(false);
    expect(ts.serve).toEqual(taken);
  });

  it('refuses reserved https ports before calling tailscale', async () => {
    const ts = fakeTailscale();
    const c = make(ts);
    for (const p of [443, 17800, 17849]) {
      const st = await c.enable({ localPort: await freePort(), httpsPort: p });
      expect(st.error).toMatch(/reserved/);
    }
    expect(ts.calls.some((a) => a[1] === '--bg')).toBe(false);
  });

  it('says so when tailscale is missing or not running', async () => {
    const st = await make(fakeTailscale(), null).enable({ localPort: await freePort() });
    expect(st.tailscale).toBe('missing');
    expect(st.error).toMatch(/not installed/);
    await ctl!.stop();
    const st2 = await make(fakeTailscale({}, 'NeedsLogin')).enable({ localPort: await freePort() });
    expect(st2.tailscale).toBe('not-running');
    expect(st2.enabled).toBe(false);
  });

  it('disable removes only its own entry and stops the server', async () => {
    const ts = fakeTailscale(other443);
    const c = make(ts);
    const localPort = await freePort();
    await c.enable({ localPort, httpsPort: 8443 });
    const st = await c.disable();
    expect(st.enabled).toBe(false);
    expect(st.listening).toBe(false);
    expect(ts.calls).toContainEqual(['serve', '--https=8443', 'off']);
    expect(ts.serve).toEqual(other443);
    await expect(get(localPort, '/', { host: `127.0.0.1:${localPort}` })).rejects.toThrow();
  });

  it('disable leaves an entry that is no longer ours', async () => {
    const ts = fakeTailscale();
    const c = make(ts);
    await c.enable({ localPort: await freePort(), httpsPort: 8443 });
    // Someone repointed the port meanwhile.
    ts.serve.Web[`${DNS}:8443`] = { Handlers: { '/': { Proxy: 'http://127.0.0.1:1234' } } };
    await c.disable();
    expect(ts.calls.some((a) => a[2] === 'off')).toBe(false);
    expect(ts.serve.Web[`${DNS}:8443`]).toBeDefined();
  });

  it('rotating the token revokes the old cookie at once', async () => {
    const ts = fakeTailscale();
    const c = make(ts);
    const localPort = await freePort();
    await c.enable({ localPort, httpsPort: 8443 });
    const oldToken = c.config().token;
    await c.rotateToken();
    const headers = (t: string) => ({
      host: `${DNS}:8443`,
      'tailscale-user-login': LOGIN,
      cookie: `${COOKIE_NAME}=${cookieValueFor(t)}`,
    });
    expect(c.config().token).not.toBe(oldToken);
    expect(await get(localPort, '/api/sessions', headers(oldToken))).toBe(401);
    expect(await get(localPort, '/api/sessions', headers(c.config().token))).toBe(200);
  });

  it('quit removes the entry and keeps remote access on; the next start brings both back', async () => {
    const ts = fakeTailscale(other443);
    const localPort = await freePort();
    await make(ts).enable({ localPort, httpsPort: 8443 });
    ctl!.shutdownSync();
    await ctl!.stop();
    // Nothing on the tailnet points at the loopback port while CodeV is gone.
    expect(ts.serve).toEqual(other443);
    expect(readRemoteAccessConfig(path.join(dir, 'remote-access.json')).enabled).toBe(true);
    const c = make(ts);
    await c.start();
    expect(await get(localPort, '/', { host: `127.0.0.1:${localPort}` })).toBe(401);
    const st = await c.getState();
    expect(st.listening).toBe(true);
    expect(st.serve).toBe('ours');
    expect(st.error).toBe('');
  });

  it('quit leaves an entry that is no longer ours, and does nothing when off', async () => {
    const ts = fakeTailscale();
    const c = make(ts);
    await c.enable({ localPort: await freePort(), httpsPort: 8443 });
    ts.serve.Web[`${DNS}:8443`] = { Handlers: { '/': { Proxy: 'http://127.0.0.1:1234' } } };
    c.shutdownSync();
    expect(ts.calls.some((a) => a[2] === 'off')).toBe(false);
    await c.disable();
    const before = ts.calls.length;
    c.shutdownSync();
    expect(ts.calls.length).toBe(before);
  });

  it('start does not add the entry when the local port is taken by something else', async () => {
    const ts = fakeTailscale();
    const localPort = await freePort();
    await make(ts).enable({ localPort, httpsPort: 8443 });
    ctl!.shutdownSync();
    await ctl!.stop();
    // Another process (another user, say) listens on the port meanwhile.
    const squatter = http.createServer((_q, r) => r.end('gotcha'));
    await new Promise<void>((r) => squatter.listen(localPort, '127.0.0.1', () => r()));
    try {
      const c = make(ts);
      await c.start();
      expect(ts.calls.filter((a) => a[1] === '--bg')).toHaveLength(1); // the enable only
      expect(ts.serve.TCP['8443']).toBeUndefined();
      expect((await c.getState()).error).toMatch(/EADDRINUSE/);
    } finally {
      await new Promise<void>((r) => squatter.close(() => r()));
    }
  });

  it('start does not take a port another entry holds meanwhile', async () => {
    const ts = fakeTailscale();
    const localPort = await freePort();
    await make(ts).enable({ localPort, httpsPort: 8443 });
    ctl!.shutdownSync();
    await ctl!.stop();
    ts.serve.TCP['8443'] = { HTTPS: true };
    ts.serve.Web[`${DNS}:8443`] = { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } };
    const c = make(ts);
    await c.start();
    expect(ts.serve.Web[`${DNS}:8443`].Handlers['/'].Proxy).toBe('http://127.0.0.1:9999');
    expect((await c.getState()).error).toMatch(/already used/);
  });

  it('a failed removal at disable is cleaned up by a later enable on other ports', async () => {
    const ts = fakeTailscale();
    const c = make(ts);
    const localPort = await freePort();
    await c.enable({ localPort, httpsPort: 8443 });
    // The removal fails once (a tailscale hiccup): the entry is left behind.
    ts.failNextOff = true;
    expect((await c.disable()).error).toMatch(/boom/);
    expect(ts.serve.TCP['8443']).toBeDefined();
    const st = await c.enable({ localPort, httpsPort: 8444 });
    expect(st.serve).toBe('ours');
    expect(ts.serve.TCP['8443']).toBeUndefined();
    expect(ts.serve.TCP['8444']).toBeDefined();
  });

  it('changing the https port moves the entry', async () => {
    const ts = fakeTailscale();
    const c = make(ts);
    const localPort = await freePort();
    await c.enable({ localPort, httpsPort: 8443 });
    const st = await c.enable({ localPort, httpsPort: 8444 });
    expect(st.serve).toBe('ours');
    expect(ts.serve.TCP['8443']).toBeUndefined();
    expect(ts.serve.TCP['8444']).toBeDefined();
  });
});
