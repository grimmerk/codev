/**
 * The gate in front of every request the remote-access server answers.
 *
 * The server listens on 127.0.0.1 only, and the one way in from another
 * device is Tailscale Serve, which terminates HTTPS on the tailnet and
 * proxies to that loopback port. Serve replaces any client-supplied
 * `Tailscale-User-Login` with the login of the tailnet user who sent the
 * request (measured on Tailscale 1.106: a forged value arrived rewritten).
 * But any process on this Mac can also connect to the loopback port and send
 * whatever headers it likes, so the header alone proves nothing. A request
 * must therefore carry BOTH:
 *
 *   1. a `Tailscale-User-Login` on the allowed list, and
 *   2. the secret — either `?t=<token>` once (the pairing link; exchanged
 *      for a cookie and stripped from the URL) or the cookie derived from it.
 *
 * Before either, the `Host` header must be one of the names this server is
 * reached by (DNS-rebinding defence), and a state-changing request must come
 * from our own page (CSRF defence: a custom header no cross-site form can
 * set, plus Origin / Sec-Fetch-Site when the browser sends them).
 *
 * Pure: no I/O, no clock. `server.ts` calls `authorize` before any handler.
 */
import { createHmac, timingSafeEqual } from 'crypto';

/**
 * `__Host-`: browsers store a cookie of this name only from a secure origin,
 * with `Path=/` and no `Domain`, so another app on the same host cannot plant
 * one scoped to a sub-path (which the browser would send FIRST) or share it
 * with sibling subdomains. Cookies are still not isolated by PORT: anything
 * else served over HTTPS on the same host name (another Serve port) receives
 * this cookie too — see the threat model in docs/remote-access-design.md.
 */
export const COOKIE_NAME = '__Host-codev_remote';
/** The header our page sends on every POST; a cross-site form cannot set it. */
export const CSRF_HEADER = 'x-codev-remote';
const COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 180;

export interface AuthConfig {
  /** The pairing secret. Empty means remote access is not set up. */
  token: string;
  /** Tailnet logins allowed in, compared case-insensitively. */
  allowedLogins: string[];
  /** Exact `host[:port]` values the Host header may carry, lowercase. */
  allowedHosts: string[];
}

export interface RequestLike {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
}

export type AuthDecision =
  | { kind: 'allow'; login: string }
  /** A valid pairing link: set the cookie and redirect to `location`. */
  | { kind: 'pair'; login: string; setCookie: string; location: string }
  | { kind: 'deny'; status: 401 | 403 | 405; reason: string };

/** The cookie value a token grants. Rotating the token revokes every cookie. */
export const cookieValueFor = (token: string): string =>
  createHmac('sha256', token).update('codev-remote-cookie-v1').digest('base64url');

/** Constant-time string equality; false for any length mismatch or empty input. */
export const safeEqual = (a: string, b: string): boolean => {
  if (!a || !b) return false;
  const x = Buffer.from(a, 'utf-8');
  const y = Buffer.from(b, 'utf-8');
  if (x.length !== y.length) return false;
  return timingSafeEqual(x as unknown as Uint8Array, y as unknown as Uint8Array);
};

/**
 * A header's single value; a repeated header is refused (undefined). The
 * server passes `req.headersDistinct`, where every header is an array, so a
 * header sent twice arrives as two values here — never as Node's joined
 * `"a, b"` string (or, for `Host`, the first value with the second dropped).
 */
export const headerValue = (
  headers: RequestLike['headers'],
  name: string,
): string | undefined => {
  const v = headers[name.toLowerCase()];
  if (Array.isArray(v)) return v.length === 1 ? v[0] : undefined;
  return typeof v === 'string' ? v : undefined;
};

/** The header was sent more than once. */
const isRepeated = (headers: RequestLike['headers'], name: string): boolean => {
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) && v.length > 1;
};

/** Every value a Cookie header carries for `name`, in order. */
export const readCookies = (header: string | undefined, name: string): string[] => {
  const out: string[] = [];
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) out.push(part.slice(eq + 1).trim());
  }
  return out;
};

/** One cookie's value from a Cookie header (the first), or undefined. */
export const readCookie = (header: string | undefined, name: string): string | undefined =>
  readCookies(header, name)[0];

/**
 * The Cookie header as one string. HTTP/2 lets a client split cookies over
 * several header fields (RFC 9113 §8.2.3), so several are joined with `; `
 * rather than refused like other repeated headers.
 */
const cookieHeader = (headers: RequestLike['headers']): string | undefined => {
  const v = headers.cookie;
  return Array.isArray(v) ? v.join('; ') : v;
};

/**
 * The path a redirect may go to: `pathname` with any run of leading slashes
 * collapsed to one, so `//evil.example/` (a protocol-relative URL in a
 * `Location` header) stays on this host.
 */
export const sameHostPath = (pathname: string): string => `/${pathname.replace(/^[/\\]+/, '')}`;

export const pairingCookie = (token: string): string =>
  `${COOKIE_NAME}=${cookieValueFor(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE_SEC}`;

const SAFE_METHODS = new Set(['GET', 'HEAD']);
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST']);

/**
 * Decide one request. Order matters only for which reason is reported; every
 * check must pass for `allow`/`pair`.
 */
export const authorize = (req: RequestLike, cfg: AuthConfig): AuthDecision => {
  if (!cfg.token) return { kind: 'deny', status: 403, reason: 'remote access is not set up' };

  const method = (req.method || 'GET').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return { kind: 'deny', status: 405, reason: 'method not allowed' };
  }

  const host = headerValue(req.headers, 'host')?.toLowerCase();
  if (!host || !cfg.allowedHosts.includes(host)) {
    return { kind: 'deny', status: 403, reason: 'unexpected host' };
  }

  const login = headerValue(req.headers, 'tailscale-user-login')?.trim();
  if (!login) return { kind: 'deny', status: 401, reason: 'no tailnet identity' };
  const allowed = cfg.allowedLogins.some(
    (l) => l.trim() !== '' && l.trim().toLowerCase() === login.toLowerCase(),
  );
  if (!allowed) return { kind: 'deny', status: 403, reason: 'tailnet login not allowed' };

  if (!SAFE_METHODS.has(method)) {
    if (headerValue(req.headers, CSRF_HEADER) !== '1') {
      return { kind: 'deny', status: 403, reason: 'missing request header' };
    }
    // Origin and Sec-Fetch-Site are checked only when present, so a repeated
    // one (which `headerValue` reads as absent) must not slip past as absent.
    if (isRepeated(req.headers, 'origin') || isRepeated(req.headers, 'sec-fetch-site')) {
      return { kind: 'deny', status: 403, reason: 'repeated request header' };
    }
    const origin = headerValue(req.headers, 'origin');
    if (origin !== undefined) {
      let originHost = '';
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        originHost = '';
      }
      if (originHost !== host) return { kind: 'deny', status: 403, reason: 'cross-origin request' };
    }
    const site = headerValue(req.headers, 'sec-fetch-site');
    if (site !== undefined && site !== 'same-origin') {
      return { kind: 'deny', status: 403, reason: 'cross-site request' };
    }
  }

  let url: URL;
  try {
    url = new URL(req.url || '/', 'http://placeholder.invalid');
  } catch {
    return { kind: 'deny', status: 401, reason: 'bad url' };
  }
  const offered = url.searchParams.get('t');
  if (offered !== null) {
    // A pairing link is a GET a person opens; anything else carrying `t` is
    // refused rather than treated as a cookie-authenticated call.
    if (method !== 'GET' || !safeEqual(offered, cfg.token)) {
      return { kind: 'deny', status: 401, reason: 'invalid pairing token' };
    }
    url.searchParams.delete('t');
    const rest = url.searchParams.toString();
    return {
      kind: 'pair',
      login,
      setCookie: pairingCookie(cfg.token),
      location: sameHostPath(url.pathname) + (rest ? `?${rest}` : ''),
    };
  }

  // Another HTTPS app on this host can overwrite or add a cookie of this
  // name (cookies ignore ports); any one equal to ours passes — a value that
  // is not ours can never pass, since it must equal the HMAC of the token.
  const want = cookieValueFor(cfg.token);
  if (!readCookies(cookieHeader(req.headers), COOKIE_NAME).some((c) => safeEqual(c, want))) {
    return { kind: 'deny', status: 401, reason: 'not paired' };
  }
  return { kind: 'allow', login };
};
