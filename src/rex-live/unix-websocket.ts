/**
 * A WebSocket client over a Unix socket, for the two connections of a live
 * Rex pane (rex-connection.ts). Node's own WebSocket cannot dial a Unix
 * socket; the frame code is the one `codev session send` already uses for
 * the Codex daemon (src/cli/codex-rpc.ts).
 */
import * as crypto from 'crypto';
import * as net from 'net';

import { decodeFrames, encodeFrame } from '../cli/codex-rpc';

export interface UnixWebSocket {
  sendText: (text: string) => void;
  sendBytes: (bytes: Buffer) => void;
  /** Ends it from this side; `onClose` is not called then. */
  close: () => void;
}

export interface UnixWebSocketHandlers {
  onMessage: (message: Buffer) => void;
  /** The other side ended it, or it broke. Once, and never after `close()`. */
  onClose: (code: number) => void;
}

/** RFC 6455 § 1.3. */
const ACCEPT_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_ANSWER = 16 * 1024;

const u8 = (b: Buffer): Uint8Array => b as unknown as Uint8Array;
const cat = (parts: Buffer[]): Buffer => Buffer.concat(parts as unknown as Uint8Array[]);

/** Connects and upgrades; rejects with a sentence when that fails or takes longer than `timeoutMs`. */
export const openUnixWebSocket = (
  opts: { socketPath: string; path: string; protocol: string; timeoutMs: number },
  handlers: UnixWebSocketHandlers,
): Promise<UnixWebSocket> =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection(opts.socketPath);
    const key = crypto.randomBytes(16).toString('base64');
    let open = false;
    let done = false;
    let buffered: Buffer = Buffer.alloc(0);
    let parts: Buffer[] = [];

    /** Both ends of its life pass here, once. */
    const end = (code: number, why: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (open) handlers.onClose(code);
      else reject(new Error(why));
    };
    const timer = setTimeout(() => end(1006, 'no answer'), opts.timeoutMs);
    const send = (payload: Buffer, opcode: number) => {
      if (!done) socket.write(u8(encodeFrame(payload, opcode)));
    };

    const takeFrames = () => {
      const { frames, rest } = decodeFrames(buffered);
      buffered = Buffer.from(u8(rest));
      for (const f of frames) {
        if (done) return;
        if (f.opcode === 0x9) send(f.payload, 0xa);
        else if (f.opcode === 0x8) end(f.payload.length >= 2 ? f.payload.readUInt16BE(0) : 1005, 'closed');
        else if (f.opcode <= 0x2) {
          parts.push(f.payload);
          if (!f.fin) continue;
          const message = parts.length === 1 ? parts[0] : cat(parts);
          parts = [];
          handlers.onMessage(message);
        }
      }
    };

    socket.on('connect', () => {
      socket.write(
        `GET ${opts.path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: ${opts.protocol}\r\n\r\n`,
      );
    });
    socket.on('data', (chunk: Buffer) => {
      if (done) return;
      buffered = buffered.length ? cat([buffered, chunk]) : chunk;
      if (!open) {
        const at = buffered.indexOf('\r\n\r\n');
        if (at < 0) {
          if (buffered.length > MAX_ANSWER) end(1006, 'an answer CodeV cannot read');
          return;
        }
        const answer = buffered.toString('latin1', 0, at);
        const accept = crypto.createHash('sha1').update(key + ACCEPT_GUID).digest('base64');
        if (!/^HTTP\/1\.1 101 /.test(answer) || !answer.includes(accept)) {
          end(1006, `refused: ${answer.split('\r\n')[0]}`);
          return;
        }
        buffered = buffered.subarray(at + 4);
        open = true;
        clearTimeout(timer);
        resolve({
          sendText: (text) => send(Buffer.from(text, 'utf-8'), 0x1),
          sendBytes: (bytes) => send(bytes, 0x2),
          close: () => {
            if (done) return;
            send(Buffer.from([0x03, 0xe8]), 0x8);
            done = true;
            socket.end();
            // A server that does not end its side must not keep the socket.
            setTimeout(() => socket.destroy(), 1000).unref();
          },
        });
      }
      takeFrames();
    });
    socket.on('error', (e: NodeJS.ErrnoException) =>
      end(1006, e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'no Rex server is running' : e.message),
    );
    socket.on('close', () => end(1006, 'the connection was closed'));
  });
