import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  allowedHostsFor,
  authConfigFor,
  defaultRemoteAccessConfig,
  newToken,
  normalizeRemoteAccessConfig,
  pairingUrlFor,
  readRemoteAccessConfig,
  writeRemoteAccessConfig,
} from './config';

let dir = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-remote-cfg-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const mode = (f: string) => fs.statSync(f).mode & 0o777;

describe('remote-access config file', () => {
  it('is written owner-only (0600)', () => {
    const f = path.join(dir, 'sub', 'remote-access.json');
    writeRemoteAccessConfig({ ...defaultRemoteAccessConfig(), token: newToken() }, f);
    expect(mode(f)).toBe(0o600);
  });

  it('tightens a file that already existed with looser permissions', () => {
    const f = path.join(dir, 'remote-access.json');
    fs.writeFileSync(f, '{}', { mode: 0o644 });
    fs.chmodSync(f, 0o644);
    writeRemoteAccessConfig({ ...defaultRemoteAccessConfig(), token: newToken() }, f);
    expect(mode(f)).toBe(0o600);
  });

  it('round-trips', () => {
    const f = path.join(dir, 'remote-access.json');
    const cfg = {
      ...defaultRemoteAccessConfig(),
      enabled: true,
      token: newToken(),
      allowedLogins: ['owner@example.com'],
      dnsName: 'mac.example-tailnet.ts.net',
    };
    writeRemoteAccessConfig(cfg, f);
    expect(readRemoteAccessConfig(f)).toEqual(cfg);
  });

  it('reads a missing or corrupt file as the defaults (off)', () => {
    expect(readRemoteAccessConfig(path.join(dir, 'none.json'))).toEqual(defaultRemoteAccessConfig());
    const f = path.join(dir, 'bad.json');
    fs.writeFileSync(f, '{oops');
    expect(readRemoteAccessConfig(f).enabled).toBe(false);
  });

  it('drops a short token and bad ports', () => {
    const c = normalizeRemoteAccessConfig({ enabled: true, token: 'short', localPort: 80, httpsPort: 'x' });
    expect(c.token).toBe('');
    expect(c.localPort).toBe(55790);
    expect(c.httpsPort).toBe(8443);
  });
});

describe('derived values', () => {
  const cfg = {
    ...defaultRemoteAccessConfig(),
    enabled: true,
    token: 't'.repeat(43),
    dnsName: 'Mac.Example-Tailnet.ts.net',
  };

  it('tokens are long and distinct', () => {
    const a = newToken();
    expect(a.length).toBeGreaterThanOrEqual(43);
    expect(a).not.toBe(newToken());
  });

  it('allowed hosts are the tailnet name on the https port and loopback', () => {
    expect(allowedHostsFor(cfg)).toEqual([
      'mac.example-tailnet.ts.net:8443',
      '127.0.0.1:55790',
      'localhost:55790',
    ]);
  });

  it('a disabled config authorizes nothing', () => {
    expect(authConfigFor({ ...cfg, enabled: false }).token).toBe('');
    expect(authConfigFor(cfg).token).toBe(cfg.token);
  });

  it('pairing URL', () => {
    expect(pairingUrlFor(cfg)).toBe(`https://Mac.Example-Tailnet.ts.net:8443/?t=${cfg.token}`);
    expect(pairingUrlFor({ ...cfg, dnsName: '' })).toBe('');
  });
});
