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

import { parseFootprints, runTop } from './memory-footprint';
import type { IdentityAccount } from './session-identity';
import { isInteractiveRegistration, isLive, readAllRegistrations, Registration } from './session-self';
import {
  composeLoad,
  LOAD_LISTING_ARGS,
  LoadReport,
  LoadSample,
  LoadTable,
  Owner,
  ownersOf,
  parseLoadTable,
  pidsToAsk,
  pidsToName,
  programKey,
  scriptName,
  sessionInEnvironment,
  SessionRoot,
  weightyPids,
} from './session-load';
import { mayBeService, serviceByCommand, serviceByName } from './shared-services';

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
      (err, stdout) =>
        !err || (err.code === 1 && args.includes('-p'))
          ? resolve(stdout)
          : // Not its own message: that is the whole command line.
            reject(new Error(err.killed ? `ps did not answer within ${PS_TIMEOUT_MS / 1000} seconds` : `ps failed (${err.code ?? err.signal})`)),
    );
  });

export interface LoadDeps {
  ps: RunPs;
  /** Every registration file of every account; those of other processes are sorted out here. */
  registrations: () => Registration[];
  /** ms, only forward. */
  clock: () => number;
  wait: (ms: number) => Promise<void>;
  /** This process: the `ps` it starts is its child. */
  pid?: number;
  /** `top`, for a reading with footprints. */
  top?: () => Promise<string>;
}

export const realLoadDeps = (accounts: () => IdentityAccount[]): LoadDeps => ({
  ps: runPs,
  registrations: () => readAllRegistrations(accounts()),
  clock: () => performance.now(),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  pid: process.pid,
  top: runTop,
});

export interface LoadReading extends LoadReport {
  /** The registration of each session in `sessions`, by its pid. */
  registrations: Map<number, Registration>;
  /** How long `ps` took for it, without the wait between two listings. */
  busyMs: number;
  /**
   * What the memory figures are. `footprint` when it was asked for and `top`
   * answered; else resident sizes, which leave out what is swapped out.
   */
  memoryIs: 'footprint' | 'resident';
  /** What it was made of, for the pause (session-pause.ts). */
  facts: LoadFacts;
}

export interface LoadFacts {
  before: LoadSample;
  /** With `memoryIs` `footprint`, `rssKb` in it is the footprint. */
  now: LoadSample;
  owners: Map<number, Owner>;
  /** Those with a Claude Code registration of their own, one-shot runs too. */
  registered: Set<number>;
  /**
   * Shared services (shared-services.ts) and when they began. In a reading with
   * footprints also those that can be one and did not say: not to know is no
   * reason to stop it.
   */
  services: Map<number, string>;
  scriptOf: (pid: number) => string | null | undefined;
}

/** A sample younger than this gives percentages that jump. */
export const MIN_SPAN_MS = 1500;
/** One older than this says what was, not what is. */
export const MAX_SPAN_MS = 60_000;

/**
 * Keeps the last listing, so that a view that asks every few seconds pays for
 * one listing each time, and what it learned about processes that live on.
 */
export const createLoadReader = (deps: LoadDeps) => {
  let last: LoadSample | null = null;
  const named = new Map<string, string | null>();
  const scripts = new Map<string, string | null>();
  /** Of those that can be a shared service: which one it is, null for none. */
  const serves = new Map<string, string | null>();

  let busyMs = 0;
  const timed = async <T>(work: () => Promise<T>): Promise<T> => {
    const from = deps.clock();
    try {
      return await work();
    } finally {
      busyMs += deps.clock() - from;
    }
  };

  const sample = async (): Promise<LoadSample> => {
    const from = deps.clock();
    const table = parseLoadTable(await deps.ps(LOAD_LISTING_ARGS));
    // `ps` lists at least itself.
    if (table.size === 0) throw new Error('ps listed no processes');
    // Others can run a `ps` too; this one is a child of ours, and the last of them.
    const lister = Math.max(0, ...[...table.values()].filter((p) => p.ppid === deps.pid && /(^|\/)ps$/.test(p.comm)).map((p) => p.pid));
    return { at: (from + deps.clock()) / 2, table, ...(lister ? { lister: { pid: lister, at: from } } : {}) };
  };

  /** The rest of the line by pid; null when `ps` failed: they stay unknown, and are asked again. */
  const ask = async (args: string[], pids: number[]): Promise<Map<number, string> | null> => {
    const answers = new Map<number, string>();
    if (!pids.length) return answers;
    try {
      for (const line of (await deps.ps([...args, '-p', pids.join(',')])).split('\n')) {
        const m = /^\s*(\d+)\s(.*)$/.exec(line);
        if (m) answers.set(Number(m[1]), m[2]);
      }
      return answers;
    } catch {
      return null;
    }
  };

  const forget = (table: LoadTable) => {
    const alive = new Set([...table.values()].map(programKey));
    for (const m of [named, scripts, serves]) for (const k of m.keys()) if (!alive.has(k)) m.delete(k);
  };

  /** The same listing with footprints; null when `top` did not answer. */
  const withFootprints = (sampled: LoadSample, out: string | null): LoadSample | null => {
    const footprints = parseFootprints(out ?? '');
    if (footprints.size === 0) return null;
    const table: LoadTable = new Map();
    // One that began after `top` looked keeps its resident size: it is new, so nothing of it is moved out.
    for (const p of sampled.table.values()) table.set(p.pid, { ...p, rssKb: footprints.get(p.pid) ?? p.rssKb });
    return { ...sampled, table };
  };

  return async ({ footprint = false }: { footprint?: boolean } = {}): Promise<LoadReading> => {
    busyMs = 0;
    let before = last;
    if (!before || deps.clock() - before.at > MAX_SPAN_MS) before = await timed(sample);
    const early = MIN_SPAN_MS - (deps.clock() - before.at);
    if (early > 0) await deps.wait(early);
    const [sampled, top] = await timed(() =>
      Promise.all([sample(), footprint && deps.top ? deps.top().catch((): null => null) : null]),
    );
    last = sampled;
    const measured = footprint ? withFootprints(sampled, top) : null;
    const now = measured ?? sampled;
    forget(now.table);

    const registrations = new Map<number, Registration>();
    const oneShots: SessionRoot[] = [];
    for (const r of deps.registrations()) {
      const p = now.table.get(r.pid);
      if (!isLive(r, p && { pid: p.pid, startUtc: p.start, command: p.comm })) continue;
      if (isInteractiveRegistration(r)) registrations.set(r.pid, r);
      else oneShots.push({ pid: r.pid, sessionId: r.sessionId });
    }
    const roots = [...registrations.values()].map((r) => ({ pid: r.pid, sessionId: r.sessionId }));

    const commOf = (pid: number) => now.table.get(pid)?.comm ?? '';
    const keyOf = (pid: number) => programKey(now.table.get(pid) ?? { pid, start: '', comm: '' });
    const weighty = weightyPids(before, now);
    const toName = pidsToAsk(now.table, roots).filter((pid) => weighty.has(pid) && !named.has(keyOf(pid)));
    const toRead = pidsToName(before, now).filter((pid) => !scripts.has(keyOf(pid)));
    // For a pause the light ones too: one can be part of something heavy.
    const toTell = [...now.table.values()].filter((p) => mayBeService(p) && (footprint || weighty.has(p.pid)) && !serves.has(programKey(p)));
    const [environments, commands] = await timed(() =>
      Promise.all([
        ask(['eww', '-o', 'pid=,command='], toName),
        ask(['-ww', '-o', 'pid=,command='], [...new Set([...toName, ...toRead, ...toTell.map((p) => p.pid)])]),
      ]),
    );
    if (commands) for (const pid of toRead) if (commands.has(pid)) scripts.set(keyOf(pid), scriptName(commands.get(pid) as string));
    for (const p of toTell) if (commands?.has(p.pid)) serves.set(programKey(p), serviceByCommand(p, commands.get(p.pid) as string));
    // One that has ended meanwhile answers nothing, and leaves nothing open.
    let incomplete = (toName.length > 0 && !environments) || (toName.length + toTell.length > 0 && !commands);
    for (const pid of toName) {
      const command = commands?.get(pid);
      const withEnvironment = environments?.get(pid);
      if (command === undefined || withEnvironment === undefined) continue;
      const session = sessionInEnvironment(commOf(pid), command, withEnvironment);
      if (session === undefined) incomplete = true;
      else named.set(keyOf(pid), session);
    }
    const sessionOfPid = (pid: number) => named.get(keyOf(pid)) ?? null;
    const scriptOf = (pid: number) => scripts.get(keyOf(pid));
    const serviceOf = (pid: number) => serves.get(keyOf(pid)) ?? null;
    const registered = new Set([...roots, ...oneShots].map((r) => r.pid));
    const services = [...now.table.values()].filter(
      (p) => !registered.has(p.pid) && (serviceByName(p) || serviceOf(p.pid) || (footprint && mayBeService(p) && !serves.has(programKey(p)))),
    );
    return {
      ...composeLoad(before, now, roots, { sessionOfPid, oneShots, serviceOf, scriptOf, incomplete }, footprint ? 'memory' : 'cpu'),
      registrations,
      busyMs,
      memoryIs: measured ? 'footprint' : 'resident',
      facts: {
        before,
        now,
        owners: ownersOf(now.table, roots, sessionOfPid, oneShots, serviceOf),
        registered,
        services: new Map(services.map((p) => [p.pid, p.start])),
        scriptOf,
      },
    };
  };
};
