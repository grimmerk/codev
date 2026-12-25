/**
 * Reads what session-load.ts composes: process listings, the running sessions
 * and, for processes whose parent has ended, the session their environment
 * names. Nothing runs between two calls.
 *
 * `ps eww` prints whole environments, and command lines have arguments: both
 * can hold secrets. A session id and a script's name are taken out of them at
 * once; the text itself is never kept, logged or returned.
 */
import { execFile } from 'child_process';

import type { IdentityAccount } from './session-identity';
import { isInteractiveRegistration, readAllRegistrations, Registration } from './session-self';
import {
  composeLoad,
  LOAD_LISTING_ARGS,
  LoadReport,
  LoadSample,
  LoadTable,
  parseLoadTable,
  pidsToAsk,
  pidsToName,
  processKey,
  scriptName,
  sessionInEnvironment,
} from './session-load';

/** A Mac under load answers late: 15 s, as for the live view's listing. */
const PS_TIMEOUT_MS = 15_000;

export type RunPs = (args: string[]) => Promise<string>;

/** Rejects when `ps` failed or was stopped: half a listing is none. */
export const runPs: RunPs = (args) =>
  new Promise((resolve, reject) => {
    execFile(
      'ps',
      args,
      { encoding: 'utf-8', timeout: PS_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } },
      // `ps -p` exits 1 when one of the pids has ended; what it printed is good.
      (err, stdout) => (err && !(err.code === 1 && args.includes('-p')) ? reject(err) : resolve(stdout)),
    );
  });

export interface LoadDeps {
  ps: RunPs;
  /** Every registration file of every account; those of other processes are sorted out here. */
  registrations: () => Registration[];
  /** ms, only forward. */
  clock: () => number;
  wait: (ms: number) => Promise<void>;
}

export const realLoadDeps = (accounts: () => IdentityAccount[]): LoadDeps => ({
  ps: runPs,
  registrations: () => readAllRegistrations(accounts()),
  clock: () => performance.now(),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
});

export interface LoadReading extends LoadReport {
  /** The registration of each session in `sessions`, by its pid. */
  registrations: Map<number, Registration>;
}

/** A sample younger than this gives percentages that jump. */
export const MIN_SPAN_MS = 1500;
/** One older than this says what was, not what is. */
export const MAX_SPAN_MS = 20_000;

/**
 * Keeps the last listing, so that a view that asks every few seconds pays for
 * one listing each time, and what it learned about processes that live on.
 */
export const createLoadReader = (deps: LoadDeps) => {
  let last: LoadSample | null = null;
  const named = new Map<string, string | null>();
  const scripts = new Map<string, string | null>();

  const sample = async (): Promise<LoadSample> => {
    const from = deps.clock();
    const table = parseLoadTable(await deps.ps(LOAD_LISTING_ARGS));
    // `ps` lists at least itself.
    if (table.size === 0) throw new Error('ps listed no processes');
    return { at: (from + deps.clock()) / 2, table };
  };

  /** `pid rest-of-line` for these pids. A failure leaves them unknown, to be asked again. */
  const ask = async (args: string[], pids: number[], use: (pid: number, text: string) => void): Promise<void> => {
    if (!pids.length) return;
    try {
      for (const line of (await deps.ps([...args, '-p', pids.join(',')])).split('\n')) {
        const m = /^\s*(\d+)\s(.*)$/.exec(line);
        if (m) use(Number(m[1]), m[2]);
      }
    } catch {
      // Named by its program alone, and counted as not in a session.
    }
  };

  const forget = (table: LoadTable) => {
    const alive = new Set([...table.values()].map(processKey));
    for (const m of [named, scripts]) for (const k of m.keys()) if (!alive.has(k)) m.delete(k);
  };

  return async (): Promise<LoadReading> => {
    let before = last;
    if (!before || deps.clock() - before.at > MAX_SPAN_MS) before = await sample();
    const early = MIN_SPAN_MS - (deps.clock() - before.at);
    if (early > 0) await deps.wait(early);
    const now = await sample();
    last = now;
    forget(now.table);

    const registrations = new Map<number, Registration>();
    for (const r of deps.registrations()) {
      const p = now.table.get(r.pid);
      // The start time proves that the file is this process's.
      if (p && isInteractiveRegistration(r) && r.procStart.replace(/\s+/g, ' ').trim() === p.start) registrations.set(r.pid, r);
    }
    const roots = [...registrations.values()].map((r) => ({ pid: r.pid, sessionId: r.sessionId }));

    const keyOf = (pid: number) => processKey(now.table.get(pid) ?? { pid, start: '' });
    const toName = pidsToAsk(now.table, roots).filter((pid) => !named.has(keyOf(pid)));
    const toRead = pidsToName(before, now).filter((pid) => !scripts.has(keyOf(pid)));
    await Promise.all([
      ask(['eww', '-o', 'pid=,command='], toName, (pid, text) => named.set(keyOf(pid), sessionInEnvironment(text))),
      ask(['-o', 'pid=,command='], toRead, (pid, text) => scripts.set(keyOf(pid), scriptName(text))),
    ]);
    return {
      ...composeLoad(before, now, roots, {
        sessionOfPid: (pid) => named.get(keyOf(pid)) ?? null,
        scriptOf: (pid) => scripts.get(keyOf(pid)),
      }),
      registrations,
    };
  };
};
