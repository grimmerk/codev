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
    fx.onCall?.(args);
    const out = (v: unknown) => ({ ok: true, stdout: JSON.stringify(v), stderr: '' });
    if (args[0] === 'status') {
      return out({
        BackendState: backend,
        Self: { DNSName: `${fx.dns}.`, UserID: 1 },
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
      if (fx.failOffs > 0) {
        fx.failOffs--;
        return { ok: false, stdout: '', stderr: 'boom' };
      }
      const port = args[1].split('=')[1];
      delete serve.TCP[port];
      delete serve.Web[`${DNS}:${port}`];
      return { ok: true, stdout: '', stderr: '' };
    }
    return { ok: false, stdout: '', stderr: 'unexpected' };
  };
  const run = async (bin: string, args: string[]) => {
    if (args[2] === 'off' && fx.holdNextOff) {
      const hold = fx.holdNextOff;
      fx.holdNextOff = null;
      fx.onHeld?.();
      await hold;
    }
    if (args[0] === 'serve' && args[1] === 'status') {
      // Answered first, held after: the caller gets what was true before.
      const read = runSync(bin, args);
      await fx.hold?.(args);
      return read;
    }
    await fx.hold?.(args);
    return runSync(bin, args);
  };
  // failOffs: how many `serve … off` calls fail next. dns: the Mac's MagicDNS name.
  // hold: makes any async call wait, when it returns a promise for it.
  // holdNextOff: the next async `off` waits for this promise (onHeld fires when it starts waiting).
  const fx = {
    serve,
    calls,
    run,
    runSync,
    failOffs: 0,
    dns: DNS,
    holdNextOff: null as Promise<void> | null,
    onHeld: null as (() => void) | null,
    hold: null as ((args: string[]) => Promise<void> | undefined) | null,
    onCall: null as ((args: string[]) => void) | null,
  };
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
      answer: async () => ({ ok: false, via: 'over' as const, message: '' }),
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

  it('gives out the pairing link only while CodeV itself answers at that address', async () => {
    const ts = fakeTailscale();
    const c = make(ts);
    const localPort = await freePort();
    const st = await c.enable({ localPort, httpsPort: 8443 });
    expect(st.pairingUrl).toContain('?t=');
    expect(st.message).not.toMatch(/No pairing link/);
    const withheld = async (why: RegExp) => {
      const s = await ctl!.getState();
      expect(s.enabled).toBe(true);
      expect(s.pairingUrl).toBe('');
      expect(JSON.stringify(s)).not.toContain(c.config().token);
      expect(s.message).toMatch(why);
      expect(s.message).toMatch(/No pairing link/);
    };
    // The port now belongs to something else: the link would hand it the token.
    const ours = ts.serve.Web[`${DNS}:8443`];
    ts.serve.Web[`${DNS}:8443`] = { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } };
    await withheld(/held by another Serve entry/);
    // The entry is gone.
    delete ts.serve.Web[`${DNS}:8443`];
    delete ts.serve.TCP['8443'];
    await withheld(/entry is missing/);
    // Rotating there does not give one out either.
    expect((await c.rotateToken()).pairingUrl).toBe('');
    // The entry is ours, but CodeV's server is not listening: another
    // process may be, on the port the entry points at.
    ts.serve.Web[`${DNS}:8443`] = ours;
    ts.serve.TCP['8443'] = { HTTPS: true };
    expect((await c.getState()).pairingUrl).toContain('?t=');
    // CodeV's server listens, but not on the port the entry points at.
    const elsewhere = await freePort();
    c.config().localPort = elsewhere;
    ts.serve.Web[`${DNS}:8443`] = { Handlers: { '/': { Proxy: `http://127.0.0.1:${elsewhere}` } } };
    await withheld(/local server is not running/);
    c.config().localPort = localPort;
    ts.serve.Web[`${DNS}:8443`] = ours;
    expect((await c.getState()).pairingUrl).toContain('?t=');
    await c.stop();
    await withheld(/local server is not running/);
    // Tailscale stopped: nothing can be verified.
    expect((await make(fakeTailscale({}, 'Stopped')).getState()).pairingUrl).toBe('');
  });

  it('a status read that a port change overtook gives out no link for the new port', async () => {
    const ts = fakeTailscale();
    const c = make(ts);
    const localPort = await freePort();
    await c.enable({ localPort, httpsPort: 8443 });
    const gate = () => {
      let open!: () => void;
      const p = new Promise<void>((r) => (open = r));
      return { p, open };
    };
    const [readHeld, readGo, addHeld, addGo] = [gate(), gate(), gate(), gate()];
    ts.hold = (args) => {
      if (args[1] !== 'status') return undefined;
      ts.hold = (next) => {
        if (next[1] !== '--bg') return undefined;
        addHeld.open();
        return addGo.p;
      };
      readHeld.open();
      return readGo.p;
    };
    const reading = c.getState(); // reads "ours" for 8443
    await readHeld.p;
    const moving = c.enable({ localPort, httpsPort: 8444 });
    await addHeld.p; // 8444 is configured, its entry not added yet
    readGo.open();
    expect((await reading).pairingUrl).toBe('');
    addGo.open();
    expect((await moving).pairingUrl).toContain(':8444/');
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
    // The removal fails twice (the disable and the status read's retry): the entry is left behind.
    ts.failOffs = 2;
    expect((await c.disable()).error).toMatch(/boom/);
    expect(ts.serve.TCP['8443']).toBeDefined();
    const st = await c.enable({ localPort, httpsPort: 8444 });
    expect(st.serve).toBe('ours');
    expect(ts.serve.TCP['8443']).toBeUndefined();
    expect(ts.serve.TCP['8444']).toBeDefined();
    expect(c.config().pendingCleanup).toEqual([]);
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

  describe('a removal that failed is retried, never forgotten', () => {
    const cfgFile = () => path.join(dir, 'remote-access.json');
    const offCalls = (ts: ReturnType<typeof fakeTailscale>) => ts.calls.filter((a) => a[2] === 'off').length;

    it('disable: the marker is saved, shown, then retried and cleared on the next status read', async () => {
      const ts = fakeTailscale();
      const c = make(ts);
      const localPort = await freePort();
      await c.enable({ localPort, httpsPort: 8443 });
      ts.failOffs = 2;
      const st = await c.disable();
      expect(st.enabled).toBe(false);
      expect(st.listening).toBe(false);
      expect(ts.serve.TCP['8443']).toBeDefined();
      expect(readRemoteAccessConfig(cfgFile()).pendingCleanup).toEqual([{ httpsPort: 8443, localPort }]);
      expect(st.pendingCleanup).toEqual([8443]);
      expect(st.message).toMatch(/could not remove .*8443/);
      const after = await c.getState();
      expect(ts.serve.TCP['8443']).toBeUndefined();
      expect(after.pendingCleanup).toEqual([]);
      expect(after.message).toBe('Off.');
      expect(readRemoteAccessConfig(cfgFile()).pendingCleanup).toEqual([]);
    });

    it('a failed enable that could not remove the previous entry saves a marker for it', async () => {
      const ts = fakeTailscale();
      const c = make(ts);
      const localPort = await freePort();
      await c.enable({ localPort, httpsPort: 8443 });
      ts.failOffs = 2; // the move off 8443, then the status read's retry
      const st = await c.enable({ localPort, httpsPort: 8444 });
      expect(st.error).toMatch(/boom/);
      expect(st.enabled).toBe(false);
      expect(ts.serve.TCP['8443']).toBeDefined();
      expect(readRemoteAccessConfig(cfgFile()).pendingCleanup).toEqual([{ httpsPort: 8443, localPort }]);
      await c.getState();
      expect(ts.serve.TCP['8443']).toBeUndefined();
      expect(c.config().pendingCleanup).toEqual([]);
    });

    it('start retries it while remote access is off', async () => {
      const ts = fakeTailscale();
      const localPort = await freePort();
      const c1 = make(ts);
      await c1.enable({ localPort, httpsPort: 8443 });
      ts.failOffs = 2;
      await c1.disable();
      await c1.stop();
      expect(ts.serve.TCP['8443']).toBeDefined();
      const c = make(ts);
      await c.start();
      expect(ts.serve.TCP['8443']).toBeUndefined();
      expect(readRemoteAccessConfig(cfgFile()).pendingCleanup).toEqual([]);
      expect(c.config().enabled).toBe(false);
    });

    it('quit retries it while remote access is off', async () => {
      const ts = fakeTailscale();
      const c = make(ts);
      const localPort = await freePort();
      await c.enable({ localPort, httpsPort: 8443 });
      ts.failOffs = 2;
      await c.disable();
      expect(ts.serve.TCP['8443']).toBeDefined();
      c.shutdownSync();
      expect(ts.serve.TCP['8443']).toBeUndefined();
      expect(readRemoteAccessConfig(cfgFile()).pendingCleanup).toEqual([]);
    });

    it('keeps the marker while the removal keeps failing', async () => {
      const ts = fakeTailscale();
      const c = make(ts);
      const localPort = await freePort();
      await c.enable({ localPort, httpsPort: 8443 });
      ts.failOffs = 3;
      await c.disable();
      c.shutdownSync();
      expect(ts.serve.TCP['8443']).toBeDefined();
      expect(readRemoteAccessConfig(cfgFile()).pendingCleanup).toEqual([{ httpsPort: 8443, localPort }]);
    });

    it('drops the marker without touching an entry that is no longer ours', async () => {
      const ts = fakeTailscale();
      const c = make(ts);
      const localPort = await freePort();
      await c.enable({ localPort, httpsPort: 8443 });
      ts.failOffs = 2;
      await c.disable();
      const offs = offCalls(ts);
      // Someone repointed the port meanwhile.
      ts.serve.Web[`${DNS}:8443`] = { Handlers: { '/': { Proxy: 'http://127.0.0.1:1234' } } };
      for (const step of ['getState', 'shutdownSync', 'start'] as const) {
        fs.writeFileSync(cfgFile(), JSON.stringify({ ...c.config(), pendingCleanup: [{ httpsPort: 8443, localPort }] }));
        const fresh = make(ts);
        if (step === 'getState') await fresh.getState();
        else if (step === 'shutdownSync') fresh.shutdownSync();
        else await fresh.start();
        expect(readRemoteAccessConfig(cfgFile()).pendingCleanup).toEqual([]);
        await fresh.stop();
      }
      expect(offCalls(ts)).toBe(offs);
      expect(ts.serve.Web[`${DNS}:8443`].Handlers['/'].Proxy).toBe('http://127.0.0.1:1234');
    });

    /** Hold the next async `off`; resolves `held` once a caller is waiting on it. */
    const holdOff = (ts: ReturnType<typeof fakeTailscale>) => {
      let release = () => undefined as void;
      ts.holdNextOff = new Promise<void>((r) => (release = r));
      const held = new Promise<void>((r) => (ts.onHeld = r));
      return { release: () => release(), held };
    };
    /**
     * Start `op` while a retry is held at its `off`, and report whether `op`
     * issued any tailscale call before the event loop moved on. No timer: up
     * to its first Serve call (the decision the race is about) `op` runs on
     * promise callbacks only, so an unserialised `op` has made that call by
     * the time `setImmediate` fires; a serialised one is queued behind the
     * retry and has made none.
     */
    const startDuringHold = async <T>(ts: ReturnType<typeof fakeTailscale>, op: () => Promise<T>) => {
      let called = false;
      ts.onCall = () => {
        called = true;
      };
      const p = op();
      await new Promise<void>((r) => setImmediate(r));
      ts.onCall = null;
      return { p, called };
    };

    it('a retry under way and a turn-on with the same ports: the entry survives', async () => {
      const ts = fakeTailscale();
      const c = make(ts);
      const localPort = await freePort();
      await c.enable({ localPort, httpsPort: 8443 });
      ts.failOffs = 2;
      await c.disable(); // marker {8443, localPort}, entry still there
      const h = holdOff(ts);
      const reading = c.getState(); // its retry reads "ours" and is about to remove it
      await h.held;
      const { p: turningOn, called } = await startDuringHold(ts, () => c.enable({ localPort, httpsPort: 8443 }));
      // Unserialised, the enable would read "ours" here and keep the entry the retry is removing.
      expect(called).toBe(false);
      h.release();
      const [, st] = await Promise.all([reading, turningOn]);
      expect(st.enabled).toBe(true);
      expect(st.listening).toBe(true);
      expect(st.serve).toBe('ours');
      expect(ts.serve.TCP['8443']).toBeDefined();
    });

    it('a retry under way never drops a marker a concurrent turn-off adds', async () => {
      const ts = fakeTailscale();
      const c = make(ts);
      const localPort = await freePort();
      await c.enable({ localPort, httpsPort: 8443 });
      ts.failOffs = 2;
      await c.disable(); // marker A = {8443, localPort}
      await c.enable({ localPort, httpsPort: 8444 }); // A removed on the move
      ts.serve.TCP['8443'] = { HTTPS: true }; // ...and left behind again (hand-made)
      ts.serve.Web[`${DNS}:8443`] = { Handlers: { '/': { Proxy: `http://127.0.0.1:${localPort}` } } };
      fs.writeFileSync(cfgFile(), JSON.stringify({ ...c.config(), pendingCleanup: [{ httpsPort: 8443, localPort }] }));
      await c.stop();
      const c2 = make(ts);
      ts.failOffs = 1; // start's retry of A fails: A stays
      await c2.start();
      expect(c2.config().pendingCleanup).toEqual([{ httpsPort: 8443, localPort }]);
      const h = holdOff(ts);
      const reading = c2.getState(); // retry of A, held at its `off`
      await h.held;
      ts.failOffs = 3; // the turn-off's removal of 8444 fails, and so do the retries after it
      const { p: turningOff, called } = await startDuringHold(ts, () => c2.disable());
      // Unserialised, the disable would add its marker here, under the retry's snapshot.
      expect(called).toBe(false);
      h.release();
      await Promise.all([reading, turningOff]);
      // No entry of ours is left without a marker.
      const pending = c2.config().pendingCleanup.map((t) => t.httpsPort);
      for (const port of ['8443', '8444']) {
        if (ts.serve.TCP[port]) expect(pending).toContain(Number(port));
      }
      expect(readRemoteAccessConfig(cfgFile()).pendingCleanup).toEqual(c2.config().pendingCleanup);
    });

    it('a turn-off with no tailscale CLI found records the entry for later', async () => {
      const ts = fakeTailscale();
      let bin: string | null = BIN;
      const c = (ctl = createRemoteAccessController({
        configPath: cfgFile(),
        findBin: () => bin,
        run: ts.run,
        runSync: ts.runSync,
        log: () => undefined,
        server: {
          listSessions: async () => [],
          readSession: async () => null,
          reply: async () => ({ ok: false, via: 'none', message: '' }),
      answer: async () => ({ ok: false, via: 'over' as const, message: '' }),
          replyAvailable: () => false,
        },
      }));
      const localPort = await freePort();
      await c.enable({ localPort, httpsPort: 8443 });
      bin = null;
      await c.disable();
      expect(readRemoteAccessConfig(cfgFile()).pendingCleanup).toEqual([{ httpsPort: 8443, localPort }]);
      bin = BIN;
      await c.getState();
      expect(ts.serve.TCP['8443']).toBeUndefined();
      expect(c.config().pendingCleanup).toEqual([]);
    });

    it('never removes the entry remote access is serving through', async () => {
      const ts = fakeTailscale();
      const localPort = await freePort();
      const c1 = make(ts);
      await c1.enable({ localPort, httpsPort: 8443 });
      ts.failOffs = 2;
      await c1.disable();
      const offs = offCalls(ts);
      // Turned on again on the same ports: the leftover entry is reused, not removed.
      const st = await c1.enable({ localPort, httpsPort: 8443 });
      expect(st.serve).toBe('ours');
      expect(st.pendingCleanup).toEqual([]);
      expect(offCalls(ts)).toBe(offs);
      // Even with a marker naming it (a config written by hand), a running start keeps it.
      await c1.stop();
      fs.writeFileSync(cfgFile(), JSON.stringify({ ...c1.config(), pendingCleanup: [{ httpsPort: 8443, localPort }] }));
      const c = make(ts);
      await c.start();
      const st2 = await c.getState();
      expect(st2.serve).toBe('ours');
      expect(ts.serve.TCP['8443']).toBeDefined();
      expect(c.config().pendingCleanup).toEqual([]);
      // Not removed and added back either: no `off` at all.
      expect(offCalls(ts)).toBe(offs);
    });
  });

  it('start removes a stale entry of ours when its local port is taken (after a crash)', async () => {
    const ts = fakeTailscale(other443);
    const localPort = await freePort();
    await make(ts).enable({ localPort, httpsPort: 8443 });
    // A crash: no shutdownSync, the entry stays.
    await ctl!.stop();
    const squatter = http.createServer((_q, r) => r.end('gotcha'));
    await new Promise<void>((r) => squatter.listen(localPort, '127.0.0.1', () => r()));
    try {
      const c = make(ts);
      await c.start();
      expect(ts.serve).toEqual(other443);
      expect((await c.getState()).error).toMatch(/EADDRINUSE/);
    } finally {
      await new Promise<void>((r) => squatter.close(() => r()));
    }
  });

  it('start leaves a stale entry that is not ours when its local port is taken', async () => {
    const ts = fakeTailscale();
    const localPort = await freePort();
    await make(ts).enable({ localPort, httpsPort: 8443 });
    await ctl!.stop();
    ts.serve.Web[`${DNS}:8443`] = { Handlers: { '/': { Proxy: 'http://127.0.0.1:1234' } } };
    const squatter = http.createServer((_q, r) => r.end('gotcha'));
    await new Promise<void>((r) => squatter.listen(localPort, '127.0.0.1', () => r()));
    try {
      await make(ts).start();
      expect(ts.calls.some((a) => a[2] === 'off')).toBe(false);
      expect(ts.serve.Web[`${DNS}:8443`].Handlers['/'].Proxy).toBe('http://127.0.0.1:1234');
    } finally {
      await new Promise<void>((r) => squatter.close(() => r()));
    }
  });

  it('a renamed Mac: start saves the new MagicDNS name, so requests to it are allowed', async () => {
    const ts = fakeTailscale();
    const localPort = await freePort();
    await make(ts).enable({ localPort, httpsPort: 8443 });
    ctl!.shutdownSync();
    await ctl!.stop();
    const renamed = 'renamed-mac.example-tailnet.ts.net';
    ts.dns = renamed;
    const c = make(ts);
    await c.start();
    expect(readRemoteAccessConfig(path.join(dir, 'remote-access.json')).dnsName).toBe(renamed);
    const headers = (host: string) => ({
      host,
      'tailscale-user-login': LOGIN,
      cookie: `${COOKIE_NAME}=${cookieValueFor(c.config().token)}`,
    });
    expect(await get(localPort, '/api/sessions', headers(`${renamed}:8443`))).toBe(200);
    expect(await get(localPort, '/api/sessions', headers(`${DNS}:8443`))).toBe(403);
  });

  it('a renamed Mac while running: the next status read saves the new name', async () => {
    const ts = fakeTailscale();
    const c = make(ts);
    await c.enable({ localPort: await freePort(), httpsPort: 8443 });
    ts.dns = 'renamed-mac.example-tailnet.ts.net';
    const st = await c.getState();
    expect(c.config().dnsName).toBe('renamed-mac.example-tailnet.ts.net');
    expect(st.url).toBe('https://renamed-mac.example-tailnet.ts.net:8443/');
  });
});
