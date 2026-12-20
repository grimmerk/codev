/**
 * A minimal JSON-RPC client for a Codex app-server daemon: WebSocket over the
 * home's Unix control socket (`$CODEX_HOME/app-server-control/
 * app-server-control.sock`). Written here rather than taken from a package
 * because the app ships src/cli compiled by tsc into Resources/cli with no
 * node_modules beside it, and Node's own WebSocket cannot dial a Unix socket.
 *
 * Only what `codev session send` / `threads` need: the client handshake,
 * masked text frames out, text frames in (fragmented or not), ping → pong,
 * close. One request at a time is enough for the CLI, but ids are matched so
 * notifications in between are skipped. See docs/session-send-design.md.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';

// The installed @types/node and TypeScript disagree on Buffer vs
// Uint8Array<ArrayBufferLike>; these two keep the casts in one place.
const cat = (parts: Buffer[]): Buffer => Buffer.concat(parts as unknown as Uint8Array[]);
const u8 = (b: Buffer): Uint8Array => b as unknown as Uint8Array;

/** The daemon's control socket inside a home (a symlink into /private/tmp). */
export const controlSocketOf = (home: string): string =>
  path.join(home, 'app-server-control', 'app-server-control.sock');

/**
 * The path to dial: the symlink's target. A long home path makes the link
 * itself exceed macOS's 104-byte socket path limit (`AF_UNIX path too
 * long`), which is why Codex links into /private/tmp in the first place.
 * Null when the home has no live socket (daemon never started, or stopped).
 */
export const resolveControlSocket = (home: string): string | null => {
  const link = controlSocketOf(home);
  let target: string;
  try {
    target = fs.realpathSync(link);
  } catch {
    return null;
  }
  try {
    return fs.statSync(target).isSocket() ? target : null;
  } catch {
    return null;
  }
};

/** Encode one client→server frame (clients must mask, RFC 6455 §5.3). */
export const encodeFrame = (
  payload: Buffer,
  opcode = 0x1,
  mask: Buffer = crypto.randomBytes(4),
): Buffer => {
  const n = payload.length;
  let head: Buffer;
  if (n < 126) {
    head = Buffer.from([0x80 | opcode, 0x80 | n]);
  } else if (n < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 126;
    head.writeUInt16BE(n, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  const body = Buffer.alloc(n);
  for (let i = 0; i < n; i++) body[i] = payload[i] ^ mask[i % 4];
  return cat([head, mask, body]);
};

export interface Frame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

/**
 * Take every complete frame off the front of `buf`; returns them and the
 * unconsumed rest. A server frame is normally unmasked, but a masked one is
 * unmasked rather than refused.
 */
export const decodeFrames = (buf: Buffer): { frames: Frame[]; rest: Buffer } => {
  const frames: Frame[] = [];
  let off = 0;
  for (;;) {
    if (buf.length - off < 2) break;
    const b0 = buf[off];
    const b1 = buf[off + 1];
    let len = b1 & 0x7f;
    let p = off + 2;
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (buf.length - p < 8) break;
      len = Number(buf.readBigUInt64BE(p));
      p += 8;
    }
    const masked = (b1 & 0x80) !== 0;
    const mask = masked ? buf.subarray(p, p + 4) : null;
    if (masked) p += 4;
    if (buf.length - p < len) break;
    const payload = Buffer.from(u8(buf.subarray(p, p + len)));
    if (mask) for (let i = 0; i < len; i++) payload[i] ^= mask[i % 4];
    frames.push({ fin: (b0 & 0x80) !== 0, opcode: b0 & 0x0f, payload });
    off = p + len;
  }
  return { frames, rest: buf.subarray(off) };
};

export class CodexRpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export interface CodexRpc {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  close(): void;
  /** What `initialize` answered (it carries `codexHome`). */
  readonly info: Record<string, unknown>;
}

/**
 * Connect, upgrade, `initialize`, `initialized`. Rejects on any failure
 * within `timeoutMs`, and every later request also times out after it.
 */
export const connectCodexRpc = (
  socketPath: string,
  opts: { timeoutMs?: number; clientName?: string } = {},
): Promise<CodexRpc> => {
  const timeoutMs = opts.timeoutMs ?? 5000;
  return new Promise((resolveConnect, rejectConnect) => {
    const sock = net.createConnection(socketPath);
    const key = crypto.randomBytes(16).toString('base64');
    let upgraded = false;
    let head = Buffer.alloc(0);
    let buf = Buffer.alloc(0);
    let fragments: Buffer[] = [];
    let nextId = 1;
    const pending = new Map<number, Pending>();
    let closed = false;

    const failAll = (e: Error): void => {
      for (const p of pending.values()) p.reject(e);
      pending.clear();
    };
    const close = (): void => {
      if (closed) return;
      closed = true;
      try {
        sock.write(u8(encodeFrame(Buffer.alloc(0), 0x8)));
      } catch {
        // already gone
      }
      sock.destroy();
    };
    const send = (obj: unknown): void => {
      sock.write(u8(encodeFrame(Buffer.from(JSON.stringify(obj), 'utf-8'))));
    };
    const request = (method: string, params: Record<string, unknown>): Promise<unknown> => {
      if (closed) return Promise.reject(new CodexRpcError('connection closed'));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new CodexRpcError(`${method} timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        send({ id, method, params });
      });
    };
    const onMessage = (text: string): void => {
      let msg: { id?: unknown; method?: unknown; result?: unknown; error?: { message?: string; code?: number } };
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      // `null`, a number, an array: not a JSON-RPC message.
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
      // A notification has no id; a server-initiated request has an id AND a
      // method, and its id may equal one of ours — neither is a response.
      if (typeof msg.id !== 'number' || msg.method !== undefined) return;
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) {
        p.reject(new CodexRpcError(msg.error.message || 'error', msg.error.code));
      } else {
        p.resolve(msg.result);
      }
    };
    const onFrames = (): void => {
      const { frames, rest } = decodeFrames(buf);
      buf = Buffer.from(u8(rest));
      for (const f of frames) {
        if (f.opcode === 0x9) {
          sock.write(u8(encodeFrame(f.payload, 0xa)));
        } else if (f.opcode === 0x8) {
          close();
          failAll(new CodexRpcError('the daemon closed the connection'));
        } else if (f.opcode === 0x1 || f.opcode === 0x0) {
          fragments.push(f.payload);
          if (f.fin) {
            const text = cat(fragments).toString('utf-8');
            fragments = [];
            onMessage(text);
          }
        }
      }
    };

    const connectTimer = setTimeout(() => {
      close();
      rejectConnect(new CodexRpcError(`no answer from ${socketPath} within ${timeoutMs} ms`));
    }, timeoutMs);

    sock.on('connect', () => {
      sock.write(
        'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    sock.on('data', (chunk: Buffer) => {
      if (!upgraded) {
        head = cat([head, chunk]);
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) return;
        const status = head.subarray(0, head.indexOf('\r\n')).toString();
        if (!/^HTTP\/1\.1 101/.test(status)) {
          clearTimeout(connectTimer);
          close();
          rejectConnect(new CodexRpcError(`WebSocket upgrade refused: ${status}`));
          return;
        }
        upgraded = true;
        buf = Buffer.from(u8(head.subarray(end + 4)));
        head = Buffer.alloc(0);
        onFrames();
        request('initialize', {
          clientInfo: { name: opts.clientName ?? 'codev', version: '1' },
          capabilities: { experimentalApi: true },
        }).then(
          (info) => {
            clearTimeout(connectTimer);
            send({ method: 'initialized', params: {} });
            resolveConnect({
              request,
              close,
              info: (info && typeof info === 'object' ? info : {}) as Record<string, unknown>,
            });
          },
          (e) => {
            clearTimeout(connectTimer);
            close();
            rejectConnect(e);
          },
        );
        return;
      }
      buf = cat([buf, chunk]);
      onFrames();
    });
    sock.on('error', (e) => {
      clearTimeout(connectTimer);
      closed = true;
      failAll(e);
      rejectConnect(e);
    });
    sock.on('close', () => {
      closed = true;
      failAll(new CodexRpcError('connection closed'));
      // Before the handshake finished: say so now rather than at the timeout.
      // (A settled promise ignores this.)
      clearTimeout(connectTimer);
      rejectConnect(new CodexRpcError('the daemon closed the connection during the handshake'));
    });
  });
};
