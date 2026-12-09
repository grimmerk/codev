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

export const COOKIE_NAME = 'codev_remote';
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

/** A header's single value; a repeated header is refused (undefined). */
export const headerValue = (
  headers: RequestLike['headers'],
  name: string,
): string | undefined => {
  const v = headers[name.toLowerCase()];
  if (Array.isArray(v)) return v.length === 1 ? v[0] : undefined;
  return typeof v === 'string' ? v : undefined;
};

/** One cookie's value from a Cookie header, or undefined. */
export const readCookie = (header: string | undefined, name: string): string | undefined => {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
};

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
      location: url.pathname + (rest ? `?${rest}` : ''),
    };
  }

  const cookie = readCookie(headerValue(req.headers, 'cookie'), COOKIE_NAME);
  if (!cookie || !safeEqual(cookie, cookieValueFor(cfg.token))) {
    return { kind: 'deny', status: 401, reason: 'not paired' };
  }
  return { kind: 'allow', login };
};
