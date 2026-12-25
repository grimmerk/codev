/**
 * Asking Codex about its stored threads, by its described protocol (the app
 * server, https://learn.chatgpt.com/docs/app-server.md). The home's daemon
 * answers when one runs. Otherwise a server of our own is started on
 * stdin/stdout for the question and stopped after it; it takes about a second
 * to start. Never a second server beside a daemon.
 */
import { spawn } from 'child_process';

import { CodexRpc, CodexRpcError, connectCodexRpc, resolveControlSocket } from './codex-rpc';
import { patience } from './patience';
import { codexChildEnv, findCodexBinary } from './session-send';

/** Start `codex app-server` on `home`, one JSON message per line. `close` stops it. */
export const startCodexServer = (
  home: string,
  opts: { timeoutMs?: number; bin?: string | null } = {},
): Promise<CodexRpc> => {
  // A server that takes a second to start can take many times that on a busy Mac.
  const timeoutMs = opts.timeoutMs ?? patience(20_000);
  const bin = opts.bin === undefined ? findCodexBinary(process.env) : opts.bin;
  if (!bin) return Promise.reject(new CodexRpcError('codex is not on PATH'));
  // No MCP servers: reading threads needs none, and each is a process.
  const child = spawn(bin, ['app-server', '--listen', 'stdio://', '-c', 'mcp_servers={}'], {
    env: codexChildEnv(process.env, home),
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextId = 1;
  let ended: Error | null = null;
  const end = (e: Error): void => {
    ended ??= e;
    for (const p of pending.values()) p.reject(ended);
    pending.clear();
  };
  child.on('error', end);
  child.on('close', () => end(new CodexRpcError('codex app-server ended')));
  child.stdin.on('error', end);
  const send = (o: unknown): void => void child.stdin.write(`${JSON.stringify(o)}\n`);
  let buf = '';
  child.stdout.setEncoding('utf-8');
  child.stdout.on('data', (d: string) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      // With a method it is a notification, or a request to us: not an answer.
      if (typeof m?.id !== 'number' || m.method !== undefined) continue;
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p?.reject(new CodexRpcError(m.error.message || 'error', m.error.code));
      else p?.resolve(m.result);
    }
  });
  const request = (method: string, params: Record<string, unknown>): Promise<unknown> => {
    if (ended) return Promise.reject(ended);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new CodexRpcError(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      const settle = <A>(f: (a: A) => void) => (a: A) => {
        clearTimeout(timer);
        f(a);
      };
      pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      send({ id, method, params });
    });
  };
  const close = (): void => {
    end(new CodexRpcError('closed'));
    // The end of its input stops the server behind a wrapper script too, which a signal to the wrapper may not.
    child.stdin.end();
    child.kill();
    const last = setTimeout(() => child.kill('SIGKILL'), 2000);
    last.unref();
    child.once('close', () => clearTimeout(last));
  };
  return request('initialize', {
    clientInfo: { name: 'codev', version: '1' },
    capabilities: { experimentalApi: true },
  }).then(
    (info) => {
      send({ method: 'initialized', params: {} });
      return { request, close, info: (info && typeof info === 'object' ? info : {}) as Record<string, unknown> };
    },
    (e) => {
      close();
      throw e;
    },
  );
};

export interface CodexServerDeps {
  /** The daemon's socket; null when none runs. */
  socketOf: (home: string) => string | null;
  connect: (socket: string) => Promise<CodexRpc>;
  start: (home: string) => Promise<CodexRpc>;
}

export const realServerDeps: CodexServerDeps = {
  socketOf: resolveControlSocket,
  connect: (s) => connectCodexRpc(s, { clientName: 'codev-sessions' }),
  start: (home) => startCodexServer(home),
};

/**
 * The daemon of `home`; null when none runs, also when only the socket of one
 * that ended is left. Rejects when one is there and does not answer.
 */
export const connectDaemon = async (
  home: string,
  deps: Pick<CodexServerDeps, 'socketOf' | 'connect'>,
): Promise<CodexRpc | null> => {
  const sock = deps.socketOf(home);
  if (!sock) return null;
  try {
    return await deps.connect(sock);
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (code === 'ECONNREFUSED' || code === 'ENOENT') return null;
    throw e;
  }
};

/** Run `ask` against the daemon of `home`, or a server started for it. */
export const withCodexServer = async <T>(
  home: string,
  ask: (rpc: CodexRpc) => Promise<T>,
  deps: CodexServerDeps = realServerDeps,
): Promise<T> => {
  const rpc = (await connectDaemon(home, deps)) ?? (await deps.start(home));
  try {
    return await ask(rpc);
  } finally {
    rpc.close();
  }
};
