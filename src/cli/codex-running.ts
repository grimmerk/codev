/**
 * Which Codex threads run now, for each Codex home. Two sources:
 *
 * - **Codex's writer locks**, `thread-writer-locks/<thread id>.lock`: the
 *   process that has a thread open holds its file open, whether that is the
 *   daemon, a Codex app or a `codex exec`. It is the rule by which Codex
 *   itself refuses to open a thread twice. A file nobody holds is left over.
 * - **the home's daemon**, for the threads it has loaded: also what they are
 *   doing, and that `codev session send` can reach them.
 *
 * A source that is there and does not answer makes it "not known", never "not
 * running". A home that has neither (an older Codex, no daemon) has nothing to
 * ask: there a thread counts as not running, or it could never be resumed.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { CodexRpc, connectCodexRpc, resolveControlSocket } from './codex-rpc';
import { connectDaemon } from './codex-server';
import type { RunningThreads } from './codex-sessions';
import { patience } from './patience';
import { isFullSessionId } from './session-identity';
import { CodexHome, CodexThread, listHomeThreads } from './session-send';

/** One daemon's time to name its threads; each request has a limit of its own, and there may be dozens. */
export const DAEMON_READ_MS = 8000;

export interface CodexRunningDeps {
  socketOf: (home: string) => string | null;
  connect: (socket: string) => Promise<CodexRpc>;
  /** The files among these that some process has open. Rejects when it cannot tell. */
  openFiles: (files: string[]) => Promise<string[]>;
}

/** `lsof -Fn`: one `n<path>` line per open file. It exits 1 when any of the files is open nowhere. */
export const openFilesByLsof = (files: string[], bin = '/usr/sbin/lsof'): Promise<string[]> =>
  new Promise((resolve, reject) => {
    execFile(bin, ['-Fn', '--', ...files], { encoding: 'utf-8', timeout: patience(5000) }, (error: any, stdout) => {
      if (error && (error.killed || error.code !== 1)) return reject(error);
      resolve(
        (stdout || '')
          .split('\n')
          .filter((l) => l.startsWith('n'))
          .map((l) => l.slice(1)),
      );
    });
  });

/** The threads whose lock is held; `none` for a Codex without locks, `failed` when it cannot be told. */
const heldThreads = async (home: string, openFiles: CodexRunningDeps['openFiles']): Promise<string[] | 'none' | 'failed'> => {
  const dir = path.join(home, 'thread-writer-locks');
  if (!fs.existsSync(dir)) return 'none';
  try {
    const ids = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.lock'))
      .map((f) => f.slice(0, -'.lock'.length))
      .filter(isFullSessionId);
    if (!ids.length) return [];
    // By name: lsof may print another spelling of the folder.
    const open = new Set((await openFiles(ids.map((id) => path.join(dir, `${id}.lock`)))).map((f) => path.basename(f, '.lock')));
    return ids.filter((id) => open.has(id));
  } catch {
    return 'failed';
  }
};

const runningOf = async (h: CodexHome, deps: CodexRunningDeps): Promise<RunningThreads> => {
  const locked = heldThreads(h.home, deps.openFiles);
  let threads: CodexThread[] = [];
  /** Loaded, but the daemon did not say more about them. */
  const unread: string[] = [];
  let daemon: 'none' | 'answered' | 'failed' = 'none';
  let rpc: CodexRpc | null = null;
  let timer: NodeJS.Timeout | undefined;
  try {
    rpc = await connectDaemon(h.home, deps);
    if (rpc) {
      // Closed, every request still to come fails at once: those threads are "unread", which counts as open.
      const { close } = rpc;
      timer = setTimeout(() => close(), DAEMON_READ_MS);
      threads = await listHomeThreads(rpc, h, (id) => unread.push(id));
      daemon = 'answered';
    }
  } catch {
    daemon = 'failed';
  } finally {
    clearTimeout(timer);
    rpc?.close();
  }
  const held = await locked;
  // The locks alone tell everything; the daemon alone does not know the apps' threads.
  const asked = held === 'none' ? daemon !== 'failed' : held !== 'failed';
  return { asked, threads, held: Array.isArray(held) ? held : [], unread };
};

export const readRunningCodexThreads = async (
  homes: CodexHome[],
  deps: CodexRunningDeps = {
    socketOf: resolveControlSocket,
    connect: (s) => connectCodexRpc(s, { clientName: 'codev-sessions' }),
    openFiles: (files) => openFilesByLsof(files),
  },
): Promise<Map<string, RunningThreads>> =>
  new Map(await Promise.all(homes.map(async (h) => [h.home, await runningOf(h, deps)] as const)));
