/**
 * The Unix socket the permission hook dials (`permission-hook.ts`), feeding
 * `PermissionBroker` (`permission-approval.ts`). Main process only; node
 * `net` and `fs`, no Electron, so it is tested with a real socket.
 *
 * - The socket lives in a directory that is the user's own, mode 0700, and
 *   not a symlink: only the user's processes can reach it. No TCP port.
 * - One connection = one request: the hook writes one line and waits; CodeV
 *   answers with one line (a decision) or closes the connection (no
 *   decision). A connection that closes first ends its request.
 * - While requests are pending, each one's transcript is checked every
 *   second: a new user/assistant record means the terminal answered first.
 *   So is the process that asked: a killed one leaves its hook waiting.
 *   `look` does both at once, right before a decision is applied.
 */
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';

import {
  MAX_REQUEST_BYTES,
  parseHookRequest,
  type PermissionBroker,
} from './permission-approval';

/** How often a pending request's transcript is checked. */
const TRANSCRIPT_POLL_MS = 1000;

/** The most transcript text read per check (a turn rarely appends more). */
const MAX_TRANSCRIPT_READ = 1024 * 1024;

/** How much of the transcript before a request is read to find its tool_use. */
const PRIOR_TAIL = 256 * 1024;

/** Bytes [start, end) of a file as text, or '' when it cannot be read. */
const readRange = (file: string, start: number, end: number): string => {
  if (end <= start) return '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const b = Buffer.alloc(end - start);
      const n = fs.readSync(fd, b as unknown as Uint8Array, 0, end - start, start);
      return b.subarray(0, n).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
};

/** Do two paths name one file? By the file itself: folders can be links. One that is not there is no other's. */
export const isSameFile = (a: string, b: string): boolean => {
  if (a === b) return true;
  try {
    const [x, y] = [fs.statSync(a), fs.statSync(b)];
    return x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
};

/**
 * The processes that can have asked: those of the account whose transcript the
 * request names. Another account can run a session with the same id, and its
 * process says nothing about this one. By the path as the asking process wrote
 * it, else by the real one; none when no account fits, and then nobody is
 * taken for ended.
 */
export const pidsThatAsked = (
  registrations: readonly { pid: number; sessionId: string; accountDir: string }[],
  sessionId: string,
  transcript: string,
  realpath: (p: string) => string = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  },
): number[] => {
  const mine = registrations.filter((r) => r.sessionId === sessionId);
  if (!transcript) return mine.map((r) => r.pid);
  const under = (dir: string, file: string) => file.startsWith(path.join(dir, 'projects') + path.sep);
  const named = mine.filter((r) => under(r.accountDir, transcript));
  return (named.length ? named : mine.filter((r) => under(realpath(r.accountDir), realpath(transcript)))).map((r) => r.pid);
};

/**
 * Make `dir` (0700) and check it is a real directory owned by this user, so
 * no other user can have placed or opened it. Throws when it is not.
 */
export const prepareSocketDir = (dir: string): void => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
    throw new Error(`${dir} is not owned by this user`);
  }
  if ((st.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
};

export interface PermissionServerDeps {
  socketPath: string;
  broker: PermissionBroker;
  log?: (msg: string) => void;
  /** The running processes that can have asked; none when it cannot be told. */
  pidsOf?: (sessionId: string, transcript: string) => number[];
  isAlive?: (pid: number) => boolean;
}

export class PermissionServer {
  private server: net.Server | null = null;
  private sockets = new Set<net.Socket>();
  private transcriptOffsets = new Map<string, { path: string; offset: number }>();
  /** Request → the processes that can have asked it. */
  private askers = new Map<string, number[]>();
  private poll: ReturnType<typeof setInterval> | null = null;
  /** Start and stop run one at a time, in the order they were asked for. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: PermissionServerDeps) {}

  get listening(): boolean {
    return this.server !== null;
  }

  /** Listen (no-op when listening). Queued behind any start or stop in flight. */
  start(): Promise<void> {
    return this.enqueue(() => this.doStart());
  }

  /** Stop listening; every pending request goes back to its terminal. Queued too. */
  stop(): Promise<void> {
    return this.enqueue(() => this.doStop());
  }

  private enqueue(step: () => Promise<void>): Promise<void> {
    const run = this.queue.then(step, step);
    this.queue = run.catch(() => {});
    return run;
  }

  private async doStart(): Promise<void> {
    if (this.server) return;
    const { socketPath } = this.deps;
    prepareSocketDir(path.dirname(socketPath));
    // A socket file left by a crashed run: nobody listens on it, replace it.
    // Anything else at that path is not ours to delete.
    try {
      if (fs.lstatSync(socketPath).isSocket()) fs.unlinkSync(socketPath);
    } catch {
      // not there
    }
    const server = net.createServer((sock) => this.accept(sock));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch {
      // the directory's 0700 already keeps others out
    }
    server.on('error', (err) => this.deps.log?.(`[permission] server error: ${err}`));
    this.server = server;
    this.poll = setInterval(() => this.look(), TRANSCRIPT_POLL_MS);
  }

  private async doStop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    this.deps.broker.endAll();
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    this.transcriptOffsets.clear();
    this.askers.clear();
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      if (fs.lstatSync(this.deps.socketPath).isSocket()) fs.unlinkSync(this.deps.socketPath);
    } catch {
      // gone already
    }
  }

  private accept(sock: net.Socket): void {
    this.sockets.add(sock);
    let buf = '';
    let requestId: string | null = null;
    let finished = false;
    const finish = (line: string | null) => {
      if (finished) return;
      finished = true;
      if (requestId) this.forget(requestId);
      if (line !== null) sock.end(line + '\n');
      else sock.end();
    };
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      if (requestId || finished) return; // one line per connection
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl < 0) {
        if (Buffer.byteLength(buf) > MAX_REQUEST_BYTES) finish(null);
        return;
      }
      const line = buf.slice(0, nl);
      if (Buffer.byteLength(line) > MAX_REQUEST_BYTES) {
        finish(null);
        return;
      }
      const req = parseHookRequest(line);
      buf = '';
      if (!req) {
        finish(null);
        return;
      }
      const opened = this.deps.broker.open(req, finish);
      requestId = opened.id;
      if (req.transcriptPath && !finished) {
        let offset = 0;
        try {
          offset = fs.statSync(req.transcriptPath).size;
        } catch {
          // no transcript yet: everything written from now counts
        }
        // The tail before the request teaches the watch this call's
        // tool_use id (when the record is already written).
        const start = Math.max(0, offset - PRIOR_TAIL);
        const prior = readRange(req.transcriptPath, start, offset);
        // A read from inside the file starts mid-record: drop that part. A
        // read from the start begins on a whole record and keeps it.
        const nl = prior.indexOf('\n');
        const whole = start === 0 ? prior : nl >= 0 ? prior.slice(nl + 1) : '';
        this.deps.broker.onTranscript(opened.id, '', whole);
        if (!finished) this.transcriptOffsets.set(opened.id, { path: req.transcriptPath, offset });
      }
      if (!finished) this.askers.set(opened.id, this.deps.pidsOf?.(req.sessionId, req.transcriptPath) ?? []);
    });
    const gone = () => {
      this.sockets.delete(sock);
      if (requestId && !finished) {
        finished = true;
        this.forget(requestId);
        this.deps.broker.hookGone(requestId);
      }
    };
    sock.on('close', gone);
    sock.on('error', () => sock.destroy());
  }

  private forget(id: string): void {
    this.transcriptOffsets.delete(id);
    this.askers.delete(id);
  }

  /**
   * End every pending request that is over: answered in the terminal, or its
   * session gone. Every second, and right before a decision is applied: the
   * answer in the terminal can be younger than the last look.
   */
  look(): void {
    this.checkTranscripts();
    const { isAlive, broker } = this.deps;
    if (!isAlive) return;
    for (const [id, pids] of [...this.askers]) {
      if (pids.length > 0 && !pids.some(isAlive)) broker.sessionEnded(id);
    }
  }

  private checkTranscripts(): void {
    for (const [id, t] of [...this.transcriptOffsets]) {
      let size: number;
      try {
        size = fs.statSync(t.path).size;
      } catch {
        continue;
      }
      if (size <= t.offset) continue;
      const len = Math.min(size - t.offset, MAX_TRANSCRIPT_READ);
      const appended = readRange(t.path, t.offset, t.offset + len);
      if (!appended) continue;
      // Advance past complete lines only; a half-written line is read again.
      const lastNl = appended.lastIndexOf('\n');
      // A single line longer than one read is skipped (it cannot be parsed
      // from a part); the request then ends by timeout at the latest.
      if (lastNl >= 0) t.offset += Buffer.byteLength(appended.slice(0, lastNl + 1));
      else if (len === MAX_TRANSCRIPT_READ) t.offset += len;
      this.deps.broker.onTranscript(id, appended);
    }
  }
}
