/**
 * The remote-access HTTP server: a small JSON API plus one static page,
 * listening on 127.0.0.1 only. Tailscale Serve is what puts it on the tailnet
 * (see docs/remote-access-design.md). Every request goes through `authorize`
 * (auth.ts) before any route runs; nothing here sends CORS headers.
 *
 * No Electron imports: the data comes in through `RemoteServerDeps`, which
 * main.ts fills with the same producers the Sessions tab's IPC handlers use.
 */
import * as crypto from 'crypto';
import * as http from 'http';

import { isSessionId } from '../cli/session-identity';
import { isConfirmKey } from '../session-reply';
import { AuthConfig, authorize } from './auth';
import { PAGE_CSS, PAGE_HTML, PAGE_JS, UNPAIRED_HTML } from './page';
import type { TurnState } from '../cli/session-turn';
import type { RemoteAnswer, RemoteAnswerResult } from './answer-adapter';
import { createOnce } from './once';
import type { PhoneAsk, PhoneItem } from './phone-items';
import type { RemoteReplyConfirm, RemoteReplyResult } from './reply-adapter';
import type { RemoteSessionRow } from './session-rows';

/** The only address this server ever binds. */
export const LISTEN_HOST = '127.0.0.1';

export interface RemoteTranscript {
  title: string;
  project: string;
  account: string;
  live: boolean | null;
  status: RemoteSessionRow['status'];
  /** The running turn; null between turns or when unknown. */
  turn: Omit<Extract<TurnState, { state: 'running' }>, 'state'> | null;
  /** The question it waits with, when the page can answer it. */
  ask: PhoneAsk | null;
  /** Why the page cannot answer what it waits for; '' when it does not wait. */
  why: string;
  /** Oldest first, already cut for the wire (phone-items.ts). */
  items: PhoneItem[];
  /** False once nothing earlier can be reached: the start, or the reader's byte limit. */
  hasMore: boolean;
  /**
   * Not running, and the transcript is gone from every account and from
   * CodeV's archive (the Sessions tab's `expired`, #135): no reply box.
   */
  expired?: boolean;
}

export interface RemoteServerDeps {
  getAuthConfig: () => AuthConfig;
  listSessions: (query: string) => Promise<RemoteSessionRow[]>;
  /** The last `limit` items, oldest first; null when the session is unknown. */
  readSession: (id: string, limit: number) => Promise<RemoteTranscript | null>;
  /**
   * Deliver a reply. `confirm` is what the person confirmed with the page's
   * second tap; empty on the first.
   */
  /** `typed`: the page says that nothing long came into its box at once. */
  reply: (id: string, text: string, confirm: RemoteReplyConfirm, typed: boolean) => Promise<RemoteReplyResult>;
  /** Answer an open question; the first tap only says what would be sent (answer-adapter.ts). */
  answer: (a: RemoteAnswer) => Promise<RemoteAnswerResult>;
  replyAvailable: () => boolean;
  now?: () => number;
  log?: (msg: string) => void;
}

export const MAX_BODY_BYTES = 16 * 1024;
/** Four questions with an own text of 4,000 characters each, in any script. */
export const MAX_ANSWER_BYTES = 64 * 1024;
export const MAX_REPLY_CHARS = 8000;
export const DEFAULT_PAGE = 60;
export const MAX_PAGE = 400;
export const REPLY_LIMIT = { count: 10, windowMs: 60_000 };

/**
 * The `confirm` field of a reply body: absent (the first tap), `busy` with
 * the `state` it confirms (the `confirmKey` CodeV answered with), or
 * `resume`. Anything else is a bad request, so a typo can never pass for a
 * confirmation, and a `busy` without the state it was shown for confirms
 * nothing. Pure.
 */
export const parseReplyConfirm = (raw: unknown, state?: unknown): RemoteReplyConfirm | null => {
  if (raw === undefined || raw === null) return {};
  if (raw === 'busy') return isConfirmKey(state) ? { busy: state } : null;
  if (raw === 'resume') return { resume: true };
  return null;
};

/** The body of an answer, or null. What the choices mean is checked against the open question itself. Pure. */
export const parseAnswer = (raw: unknown): RemoteAnswer | null => {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const isHex = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
  if (!isSessionId(a.id) || !isHex(a.request) || !isHex(a.nonce) || !Array.isArray(a.choices)) return null;
  const { confirm } = a;
  if (confirm !== undefined && !isHex(confirm)) return null;
  return { id: a.id, request: a.request, nonce: a.nonce, choices: a.choices, ...(isHex(confirm) ? { confirm } : {}) };
};

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/** Sliding-window limiter: at most `count` events per `windowMs`. */
export const createRateLimiter = (count: number, windowMs: number) => {
  let events: number[] = [];
  return (now: number): boolean => {
    events = events.filter((t) => now - t < windowMs);
    if (events.length >= count) return false;
    events.push(now);
    return true;
  };
};

const send = (
  res: http.ServerResponse,
  status: number,
  body: string,
  contentType: string,
  extra: Record<string, string> = {},
): void => {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': String(Buffer.byteLength(body)),
    ...extra,
  });
  res.end(body);
};

const sendJson = (res: http.ServerResponse, status: number, value: unknown): void =>
  send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');

const readBody = (req: http.IncomingMessage, limit: number): Promise<string | null> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (c: Buffer) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks as unknown as Uint8Array[]).toString('utf-8'));
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      resolve(null);
    });
  });

export const createRemoteHandler = (deps: RemoteServerDeps) => {
  const replyOnce = createOnce<RemoteReplyResult>();
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => undefined);
  const allowReply = createRateLimiter(REPLY_LIMIT.count, REPLY_LIMIT.windowMs);

  const route = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<void> => {
    const method = (req.method || 'GET').toUpperCase();
    const p = url.pathname;

    if (method === 'GET' && (p === '/' || p === '/index.html')) {
      return send(res, 200, PAGE_HTML, 'text/html; charset=utf-8');
    }
    if (method === 'GET' && p === '/app.js') {
      return send(res, 200, PAGE_JS, 'text/javascript; charset=utf-8');
    }
    if (method === 'GET' && p === '/app.css') {
      return send(res, 200, PAGE_CSS, 'text/css; charset=utf-8');
    }
    if (method === 'GET' && p === '/api/sessions') {
      const q = (url.searchParams.get('q') || '').slice(0, 200);
      const rows = await deps.listSessions(q);
      return sendJson(res, 200, {
        rows,
        replyAvailable: deps.replyAvailable(),
        at: now(),
      });
    }
    if (method === 'GET' && p === '/api/session') {
      const id = url.searchParams.get('id') || '';
      if (!isSessionId(id)) return sendJson(res, 400, { error: 'bad session id' });
      const raw = Number(url.searchParams.get('limit') || DEFAULT_PAGE);
      const limit = Number.isFinite(raw)
        ? Math.min(MAX_PAGE, Math.max(1, Math.floor(raw)))
        : DEFAULT_PAGE;
      const t = await deps.readSession(id, limit);
      if (!t) return sendJson(res, 404, { error: 'session not found' });
      const answer = { ...t, replyAvailable: deps.replyAvailable() };
      // The key covers everything the page draws, so a poll that names the
      // key it already has costs a few bytes until something really changed.
      const key = crypto.createHash('sha256').update(JSON.stringify(answer)).digest('hex').slice(0, 32);
      if (url.searchParams.get('have') === key) return sendJson(res, 200, { unchanged: true, key });
      return sendJson(res, 200, { ...answer, key });
    }
    if (method === 'POST' && p === '/api/reply') {
      const ct = (req.headers['content-type'] || '').toString();
      if (!ct.startsWith('application/json')) {
        return sendJson(res, 415, { error: 'expected application/json' });
      }
      const body = await readBody(req, MAX_BODY_BYTES);
      if (body === null) return sendJson(res, 413, { error: 'body too large' });
      let parsed: { id?: unknown; text?: unknown; confirm?: unknown; state?: unknown; typed?: unknown; attempt?: unknown };
      try {
        parsed = JSON.parse(body);
      } catch {
        return sendJson(res, 400, { error: 'bad json' });
      }
      const id = parsed?.id;
      const text = typeof parsed?.text === 'string' ? parsed.text : '';
      if (!isSessionId(id)) return sendJson(res, 400, { error: 'bad session id' });
      if (!text.trim()) return sendJson(res, 400, { error: 'empty reply' });
      if (text.length > MAX_REPLY_CHARS) return sendJson(res, 400, { error: 'reply too long' });
      const confirm = parseReplyConfirm(parsed?.confirm, parsed?.state);
      if (!confirm) return sendJson(res, 400, { error: 'bad confirm' });
      // A confirming second tap counts against the limit like any send.
      if (!allowReply(now())) {
        return sendJson(res, 429, { error: 'too many replies; wait a minute' });
      }
      const result = await replyOnce(parsed?.attempt, () => deps.reply(id, text, confirm, parsed?.typed === true));
      return sendJson(res, result.ok ? 200 : 409, result);
    }
    if (method === 'POST' && p === '/api/answer') {
      if (!(req.headers['content-type'] || '').toString().startsWith('application/json')) {
        return sendJson(res, 415, { error: 'expected application/json' });
      }
      const body = await readBody(req, MAX_ANSWER_BYTES);
      if (body === null) return sendJson(res, 413, { error: 'body too large' });
      let answer: RemoteAnswer | null = null;
      try {
        answer = parseAnswer(JSON.parse(body));
      } catch {
        // not JSON
      }
      if (!answer) return sendJson(res, 400, { error: 'bad answer' });
      // Replies and answers share one limit: both put words into a session.
      if (!allowReply(now())) return sendJson(res, 429, { error: 'too many answers; wait a minute' });
      const result = await deps.answer(answer);
      return sendJson(res, result.ok ? 200 : 409, result);
    }
    return sendJson(res, 404, { error: 'not found' });
  };

  return (req: http.IncomingMessage, res: http.ServerResponse): void => {
    // headersDistinct: a repeated header stays two values (auth refuses it)
    // instead of Node's joined "a, b" — or, for Host, the first one kept.
    const decision = authorize(
      {
        method: req.method,
        url: req.url,
        // Node 18.3+; this repo's @types/node predates the field.
        headers: (req as http.IncomingMessage & { headersDistinct?: Record<string, string[]> }).headersDistinct ?? req.headers,
      },
      deps.getAuthConfig(),
    );
    if (decision.kind === 'deny') {
      log(`denied ${req.method} ${(req.url || '').split('?')[0]}: ${decision.reason}`);
      // Drain nothing, run nothing. The unpaired page explains how to pair;
      // it carries no data and no script.
      const wantsHtml = (req.headers.accept || '').toString().includes('text/html');
      if (wantsHtml && decision.status === 401) {
        return send(res, 401, UNPAIRED_HTML, 'text/html; charset=utf-8');
      }
      return sendJson(res, decision.status, { error: decision.reason });
    }
    if (decision.kind === 'pair') {
      return send(res, 303, '', 'text/plain; charset=utf-8', {
        'Set-Cookie': decision.setCookie,
        Location: decision.location,
      });
    }
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://placeholder.invalid');
    } catch {
      return sendJson(res, 400, { error: 'bad url' });
    }
    route(req, res, url).catch((err) => {
      log(`error on ${url.pathname}: ${err?.message || err}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.end();
    });
  };
};

/** Start listening on 127.0.0.1:`port`. Rejects on EADDRINUSE etc. */
export const startRemoteServer = (
  deps: RemoteServerDeps,
  port: number,
): Promise<http.Server> =>
  new Promise((resolve, reject) => {
    const server = http.createServer(createRemoteHandler(deps));
    server.headersTimeout = 15_000;
    server.requestTimeout = 30_000;
    const onError = (err: Error) => reject(err);
    server.once('error', onError);
    server.listen(port, LISTEN_HOST, () => {
      server.off('error', onError);
      resolve(server);
    });
  });
