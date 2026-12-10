import { describe, expect, it } from 'vitest';

import {
  classifyServeEntry,
  disableArgs,
  enableArgs,
  findTailscale,
  isReservedHttpsPort,
  parseTailscaleSelf,
  planDisable,
  planEnable,
} from './tailscale';

const DNS = 'mac.example-tailnet.ts.net';

// Shapes copied from `tailscale serve status --json` (Tailscale 1.106), names replaced.
const existing443 = {
  TCP: { '443': { HTTPS: true } },
  Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
};
const withOurs = {
  TCP: { ...existing443.TCP, '8443': { HTTPS: true } },
  Web: {
    ...existing443.Web,
    [`${DNS}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:55790' } } },
  },
};

describe('parseTailscaleSelf', () => {
  it('reads the DNS name and the login of the node owner', () => {
    const s = parseTailscaleSelf({
      BackendState: 'Running',
      Self: { DNSName: `${DNS}.`, UserID: 42 },
      User: { '42': { LoginName: 'owner@example.com' }, '7': { LoginName: 'other@example.com' } },
    });
    expect(s).toEqual({ backendState: 'Running', dnsName: DNS, loginName: 'owner@example.com' });
  });

  it('is empty, not wrong, on missing fields', () => {
    expect(parseTailscaleSelf(null)).toEqual({ backendState: '', dnsName: '', loginName: '' });
    expect(parseTailscaleSelf({ BackendState: 'NeedsLogin', Self: {} }).loginName).toBe('');
  });
});

describe('classifyServeEntry', () => {
  it('absent when nothing uses the port', () => {
    expect(classifyServeEntry(existing443, 8443, 55790)).toEqual({ kind: 'absent' });
    expect(classifyServeEntry({}, 8443, 55790)).toEqual({ kind: 'absent' });
  });

  it('ours only for exactly our proxy target', () => {
    expect(classifyServeEntry(withOurs, 8443, 55790)).toEqual({ kind: 'ours' });
    expect(classifyServeEntry(withOurs, 8443, 55791).kind).toBe('other');
  });

  it('someone else\'s web entry, extra paths, or a TCP forwarder are other', () => {
    expect(classifyServeEntry(existing443, 443, 55790).kind).toBe('other');
    const extraPath = {
      TCP: { '8443': { HTTPS: true } },
      Web: { [`${DNS}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:55790' }, '/x': { Path: '/tmp' } } } },
    };
    expect(classifyServeEntry(extraPath, 8443, 55790).kind).toBe('other');
    expect(classifyServeEntry({ TCP: { '8443': { TCPForward: '127.0.0.1:22' } } }, 8443, 55790).kind).toBe('other');
  });

  it('a foreground `tailscale serve` on the port is other, even to our target', () => {
    // Shape of `tailscale serve status --json` while `tailscale serve
    // --https=8443 <target>` runs without --bg (measured, Tailscale 1.106.4).
    const fg = (target: string) => ({
      ...existing443,
      Foreground: {
        a1b2c3d4e5f60718: {
          TCP: { '8443': { HTTPS: true } },
          Web: { [`${DNS}:8443`]: { Handlers: { '/': { Proxy: target } } } },
        },
      },
    });
    expect(classifyServeEntry(fg('http://127.0.0.1:3000'), 8443, 55790)).toMatchObject({ kind: 'other' });
    expect(classifyServeEntry(fg('http://127.0.0.1:55790'), 8443, 55790)).toMatchObject({ kind: 'other' });
    expect(classifyServeEntry(fg('http://127.0.0.1:3000'), 8444, 55790)).toEqual({ kind: 'absent' });
  });
});

describe('plans', () => {
  it('enable creates only on a free, unreserved port', () => {
    expect(planEnable({ kind: 'absent' }, 8443)).toEqual({ action: 'apply' });
    expect(planEnable({ kind: 'ours' }, 8443).action).toBe('none');
    expect(planEnable({ kind: 'other', detail: 'x' }, 8443).action).toBe('refuse');
    expect(planEnable({ kind: 'absent' }, 443).action).toBe('refuse');
    expect(planEnable({ kind: 'absent' }, 17820).action).toBe('refuse');
  });

  it('disable removes only our own entry', () => {
    expect(planDisable({ kind: 'ours' })).toEqual({ action: 'apply' });
    expect(planDisable({ kind: 'absent' }).action).toBe('none');
    expect(planDisable({ kind: 'other', detail: 'x' }).action).toBe('refuse');
  });

  it('reserved ports', () => {
    expect([443, 17800, 17849].every(isReservedHttpsPort)).toBe(true);
    expect([8443, 17799, 17850].some(isReservedHttpsPort)).toBe(false);
  });
});

describe('CLI arguments', () => {
  it('serve on and off touch exactly one https port and never reset', () => {
    expect(enableArgs(8443, 55790)).toEqual(['serve', '--bg', '--yes', '--https=8443', 'http://127.0.0.1:55790']);
    expect(disableArgs(8443)).toEqual(['serve', '--https=8443', 'off']);
    expect([...enableArgs(8443, 55790), ...disableArgs(8443)]).not.toContain('reset');
  });
});

describe('findTailscale', () => {
  it('takes the first executable candidate, or null', () => {
    expect(findTailscale((p) => p.startsWith('/Applications'))).toBe(
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    );
    expect(findTailscale(() => false)).toBeNull();
  });
});
