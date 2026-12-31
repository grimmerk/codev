/**
 * One connection to a Rex server for showing terminals: requests, events, and
 * the stream of one pane. It never claims a pane (`session.own_block`) and
 * never asks for a size or the focus: the pane keeps the size of the Rex
 * window that shows it, and Rex's window stays where it is.
 */
import { openUnixWebSocket, UnixWebSocket } from './unix-websocket';
import {
  CONTROL_PATH,
  CONTROL_PROTOCOL,
  ControlMessage,
  DATA_PATH,
  DATA_PROTOCOL,
  dataHello,
  helloMessage,
  parseControl,
  parseDataWelcome,
  SnapshotSkipper,
  StreamPiece,
  StreamSplitter,
} from './rex-wire';

const TIMEOUT_MS = 8000;

export type RexEvent = Extract<ControlMessage, { kind: 'event' }>;

export interface RexControl {
  /** Rejects with Rex's own sentence, or when no answer came in time. */
  call: (method: string, payload?: object) => Promise<any>;
  close: () => void;
}

/** A refusal of the server, with its code. Any other error of a call leaves open whether it was carried out. */
export class RexCallError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/** `unix:///path with%20space` as a path; null for any other address. */
export const socketPathOf = (endpoint: string): string | null => {
  if (!endpoint.startsWith('unix://')) return null;
  const raw = endpoint.slice('unix://'.length);
  if (!raw.startsWith('/')) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

export const connectControl = async (
  socketPath: string,
  handlers: { onEvent?: (event: RexEvent) => void; onClose?: () => void } = {},
  timeoutMs = TIMEOUT_MS,
): Promise<RexControl> => {
  const waiting = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let n = 0;
  let closed = false;
  let ready = false;
  let greeted: (error?: Error) => void = () => undefined;
  const fail = (e: Error) => {
    closed = true;
    greeted(e);
    for (const w of waiting.values()) w.reject(e);
    waiting.clear();
  };
  const ws = await openUnixWebSocket(
    { socketPath, path: CONTROL_PATH, protocol: CONTROL_PROTOCOL, timeoutMs: TIMEOUT_MS },
    {
      onMessage: (bytes) => {
        const m = parseControl(bytes.toString('utf-8'));
        if (m.kind === 'welcome') greeted();
        else if (m.kind === 'event') handlers.onEvent?.(m);
        else if (m.kind === 'response') {
          const w = waiting.get(m.id);
          waiting.delete(m.id);
          if (m.error) w?.reject(new RexCallError(m.error.message, m.error.code));
          else w?.resolve(m.payload);
        }
      },
      onClose: () => {
        const wasOpen = ready && !closed;
        fail(new Error('Rex closed the connection'));
        if (wasOpen) handlers.onClose?.();
      },
    },
  );
  const close = () => {
    if (closed) return;
    fail(new Error('closed'));
    ws.close();
  };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => greeted(new Error('Rex did not answer')), TIMEOUT_MS);
    greeted = (error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    ws.sendText(helloMessage('CodeV'));
  }).catch((e) => {
    close();
    // A server that speaks no revision CodeV knows ends the connection here.
    throw e;
  });
  ready = true;
  return {
    call: (method, payload = {}) =>
      new Promise((resolve, reject) => {
        if (closed) return reject(new Error('Rex closed the connection'));
        const id = String(++n);
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error('Rex did not answer in time'));
        }, timeoutMs);
        const done = <A>(f: (a: A) => void) => (a: A) => {
          clearTimeout(timer);
          f(a);
        };
        waiting.set(id, { resolve: done(resolve), reject: done(reject) });
        ws.sendText(JSON.stringify({ type: 'request', id, method, payload }));
      }),
    close,
  };
};

/**
 * Follows what the program in a pane writes, from now on. `control` must be
 * attached to the pane's session. The first pieces can come before this
 * resolves. `onClose`: the pane ended, or the connection broke.
 */
export const streamPane = async (
  control: RexControl,
  socketPath: string,
  pane: { session: string; block: string },
  handlers: { onPieces: (pieces: StreamPiece[]) => void; onClose: () => void },
): Promise<{ close: () => void }> => {
  const { ticket } =
    (await control.call('data.connect', {
      session_id: pane.session,
      block_id: pane.block,
      data_ref_id: 'terminal',
      subprotocol: DATA_PROTOCOL,
    })) ?? {};
  const hello = dataHello(ticket);
  if (!hello) throw new Error('this version of Rex gives a ticket CodeV does not know');

  const skipper = new SnapshotSkipper();
  let splitter: StreamSplitter | null = null;
  let live = false;
  let ended = false;
  let settle: (error?: Error) => void = () => undefined;
  let ws: UnixWebSocket | null = null;
  const stop = (why: Error) => {
    if (ended) return;
    ended = true;
    ws?.close();
    if (live) handlers.onClose();
    else settle(why);
  };
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => stop(new Error('Rex did not send the terminal in time')), TIMEOUT_MS);
    settle = (error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
  });
  // Handled below; without this a refusal during the dialling is an unhandled rejection.
  ready.catch(() => undefined);
  ws = await openUnixWebSocket(
    { socketPath, path: DATA_PATH, protocol: DATA_PROTOCOL, timeoutMs: TIMEOUT_MS },
    {
      onMessage: (bytes) => {
        if (ended) return;
        if (!splitter) {
          const welcome = parseDataWelcome(bytes);
          if ('refused' in welcome) return stop(new Error(welcome.refused));
          splitter = new StreamSplitter(welcome.nonce);
          return;
        }
        let output = bytes;
        if (!live) {
          const { rest, error } = skipper.feed(bytes);
          if (error) return stop(new Error(error));
          if (!rest) return;
          output = rest;
          live = true;
          settle();
        }
        const pieces = output.length ? splitter.feed(output) : [];
        if (pieces.length) handlers.onPieces(pieces);
      },
      onClose: () => stop(new Error('Rex closed the connection to this terminal')),
    },
  );
  ws.sendBytes(hello);
  await ready;
  return {
    close: () => {
      ended = true;
      ws?.close();
    },
  };
};
