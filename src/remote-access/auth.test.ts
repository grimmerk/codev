import { describe, expect, it } from 'vitest';

import {
  AuthConfig,
  authorize,
  COOKIE_NAME,
  cookieValueFor,
  pairingCookie,
  readCookie,
  RequestLike,
  safeEqual,
} from './auth';

const TOKEN = 'a'.repeat(43);
const HOST = 'mac.example-tailnet.ts.net:8443';
const LOGIN = 'owner@example.com';
const cfg: AuthConfig = {
  token: TOKEN,
  allowedLogins: [LOGIN],
  allowedHosts: [HOST, '127.0.0.1:55790', 'localhost:55790'],
};
const goodCookie = `${COOKIE_NAME}=${cookieValueFor(TOKEN)}`;

const req = (over: Partial<RequestLike> & { headers?: RequestLike['headers'] } = {}): RequestLike => ({
  method: over.method ?? 'GET',
  url: over.url ?? '/api/sessions',
  headers: {
    host: HOST,
    'tailscale-user-login': LOGIN,
    cookie: goodCookie,
    ...(over.headers || {}),
  },
});

const denied = (r: RequestLike, c: AuthConfig = cfg) => {
  const d = authorize(r, c);
  return d.kind === 'deny' ? d.status : d.kind;
};

describe('authorize', () => {
  it('allows a paired request from an allowed login on the tailnet host', () => {
    expect(authorize(req(), cfg)).toEqual({ kind: 'allow', login: LOGIN });
  });

  it('refuses everything when remote access has no token (off)', () => {
    expect(denied(req(), { ...cfg, token: '' })).toBe(403);
  });

  it('refuses a missing Tailscale-User-Login (a loopback caller without Serve)', () => {
    expect(denied(req({ headers: { 'tailscale-user-login': undefined } }))).toBe(401);
  });

  it('refuses a login that is not on the list', () => {
    expect(denied(req({ headers: { 'tailscale-user-login': 'someone@example.com' } }))).toBe(403);
  });

  it('compares logins case-insensitively but exactly', () => {
    expect(authorize(req({ headers: { 'tailscale-user-login': 'OWNER@example.com' } }), cfg).kind).toBe('allow');
    expect(denied(req({ headers: { 'tailscale-user-login': `${LOGIN}.evil` } }))).toBe(403);
    expect(denied(req({ headers: { 'tailscale-user-login': `x${LOGIN}` } }))).toBe(403);
  });

  it('refuses a repeated login header instead of picking one', () => {
    // As the server passes it (req.headersDistinct): one array per header.
    expect(denied(req({ headers: { 'tailscale-user-login': [LOGIN, LOGIN] } }))).toBe(401);
    // As plain req.headers would: Node joins a repeated header into one string.
    expect(denied(req({ headers: { 'tailscale-user-login': `${LOGIN}, ${LOGIN}` } }))).toBe(403);
    expect(denied(req({ headers: { host: [HOST, HOST] } }))).toBe(403);
    // Checked only when present: a repeated one must not read as absent.
    const post = (h: RequestLike['headers']) =>
      req({ method: 'POST', url: '/api/reply', headers: { 'x-codev-remote': '1', ...h } });
    expect(authorize(post({ origin: 'https://' + HOST }), cfg).kind).toBe('allow');
    expect(denied(post({ origin: ['https://evil.example', 'https://' + HOST] }))).toBe(403);
    expect(denied(post({ 'sec-fetch-site': ['cross-site', 'same-origin'] }))).toBe(403);
    expect(denied(post({ 'x-codev-remote': ['1', '1'] }))).toBe(403);
  });

  it('a cookie split over several fields (HTTP/2) is joined, and any copy of ours passes', () => {
    expect(authorize(req({ headers: { cookie: ['a=1', goodCookie] } }), cfg).kind).toBe('allow');
    // Another app on this host set a cookie of the same name: ours still counts.
    expect(authorize(req({ headers: { cookie: `${COOKIE_NAME}=forged; ${goodCookie}` } }), cfg).kind).toBe('allow');
    expect(denied(req({ headers: { cookie: `${COOKIE_NAME}=forged; ${COOKIE_NAME}=` } }))).toBe(401);
    // A cookie with the old name is not ours.
    expect(denied(req({ headers: { cookie: `codev_remote=${cookieValueFor(TOKEN)}` } }))).toBe(401);
  });

  it('names the cookie with the __Host- prefix, so a browser keeps it at Path=/ and never takes a sub-path copy', () => {
    expect(COOKIE_NAME.startsWith('__Host-')).toBe(true);
    expect(pairingCookie(TOKEN)).toMatch(/; Path=\/;/);
    expect(pairingCookie(TOKEN)).not.toMatch(/Domain=/i);
  });

  it('never matches an empty allowed-login entry', () => {
    expect(denied(req({ headers: { 'tailscale-user-login': ' ' } }), { ...cfg, allowedLogins: [''] })).toBe(401);
  });

  it('header alone is not enough: no cookie and no token is refused', () => {
    expect(denied(req({ headers: { cookie: undefined } }))).toBe(401);
  });

  it('refuses a stale cookie from a rotated token', () => {
    const old = `${COOKIE_NAME}=${cookieValueFor('b'.repeat(43))}`;
    expect(denied(req({ headers: { cookie: old } }))).toBe(401);
  });

  it('refuses the raw token used as a cookie value', () => {
    expect(denied(req({ headers: { cookie: `${COOKIE_NAME}=${TOKEN}` } }))).toBe(401);
  });

  it('finds our cookie among others', () => {
    expect(authorize(req({ headers: { cookie: `x=1; ${goodCookie}; y=2` } }), cfg).kind).toBe('allow');
  });

  it('refuses a forged or unexpected Host (DNS rebinding)', () => {
    expect(denied(req({ headers: { host: 'evil.example:8443' } }))).toBe(403);
    expect(denied(req({ headers: { host: 'mac.example-tailnet.ts.net' } }))).toBe(403);
    expect(denied(req({ headers: { host: undefined } }))).toBe(403);
  });

  it('accepts the loopback names, still requiring login and secret', () => {
    expect(authorize(req({ headers: { host: '127.0.0.1:55790' } }), cfg).kind).toBe('allow');
    expect(denied(req({ headers: { host: '127.0.0.1:55790', cookie: undefined } }))).toBe(401);
  });

  it('exchanges a valid pairing token for a cookie and strips it from the URL', () => {
    const d = authorize(req({ url: '/?t=' + TOKEN + '&x=1', headers: { cookie: undefined } }), cfg);
    expect(d.kind).toBe('pair');
    if (d.kind !== 'pair') return;
    expect(d.location).toBe('/?x=1');
    expect(d.location).not.toContain(TOKEN);
    // A path that normalises to `//host` must not become a protocol-relative redirect.
    for (const url of ['/.//evil.example/?t=', '/a/..//evil.example/?t=', '/.///evil.example?t=']) {
      const p = authorize(req({ url: url + TOKEN, headers: { cookie: undefined } }), cfg);
      expect(p.kind).toBe('pair');
      if (p.kind === 'pair') expect(p.location).toMatch(/^\/[^/\\]/);
    }
    expect(d.setCookie).toContain(`${COOKIE_NAME}=${cookieValueFor(TOKEN)}`);
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) {
      expect(d.setCookie).toContain(attr);
    }
  });

  it('refuses a wrong pairing token even when a good cookie is present', () => {
    expect(denied(req({ url: '/?t=' + 'c'.repeat(43) }))).toBe(401);
    expect(denied(req({ url: '/?t=' }))).toBe(401);
  });

  it('pairing still needs the allowed login and host', () => {
    const r = req({ url: '/?t=' + TOKEN, headers: { cookie: undefined, 'tailscale-user-login': 'x@example.com' } });
    expect(denied(r)).toBe(403);
    const h = req({ url: '/?t=' + TOKEN, headers: { cookie: undefined, host: 'evil.example' } });
    expect(denied(h)).toBe(403);
  });

  it('refuses a token on a POST rather than pairing', () => {
    const r = req({ method: 'POST', url: '/api/reply?t=' + TOKEN, headers: { 'x-codev-remote': '1' } });
    expect(denied(r)).toBe(401);
  });

  describe('state-changing requests (CSRF)', () => {
    const post = (headers: RequestLike['headers'] = {}) =>
      req({ method: 'POST', url: '/api/reply', headers: { 'x-codev-remote': '1', ...headers } });

    it('allows our own page', () => {
      expect(authorize(post({ origin: 'https://' + HOST, 'sec-fetch-site': 'same-origin' }), cfg).kind).toBe('allow');
      expect(authorize(post(), cfg).kind).toBe('allow');
    });

    it('requires the custom header', () => {
      expect(denied(post({ 'x-codev-remote': undefined }))).toBe(403);
      expect(denied(post({ 'x-codev-remote': '0' }))).toBe(403);
    });

    it('refuses a foreign Origin', () => {
      expect(denied(post({ origin: 'https://evil.example' }))).toBe(403);
      expect(denied(post({ origin: 'null' }))).toBe(403);
    });

    it('refuses a cross-site fetch', () => {
      expect(denied(post({ 'sec-fetch-site': 'cross-site' }))).toBe(403);
      expect(denied(post({ 'sec-fetch-site': 'same-site' }))).toBe(403);
    });
  });

  it('refuses methods other than GET, HEAD and POST', () => {
    expect(denied(req({ method: 'PUT' }))).toBe(405);
    expect(denied(req({ method: 'OPTIONS' }))).toBe(405);
    expect(denied(req({ method: 'DELETE' }))).toBe(405);
  });
});

describe('helpers', () => {
  it('safeEqual', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(false);
  });

  it('readCookie', () => {
    expect(readCookie('a=1; b=2', 'b')).toBe('2');
    expect(readCookie('ab=1', 'a')).toBeUndefined();
    expect(readCookie(undefined, 'a')).toBeUndefined();
  });

  it('a cookie depends on the token', () => {
    expect(cookieValueFor('x'.repeat(43))).not.toBe(cookieValueFor('y'.repeat(43)));
  });
});
