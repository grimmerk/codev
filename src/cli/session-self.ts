/**
 * "Which session am I?" — for a command run from inside a Claude Code session
 * (`codev session self`).
 *
 * What exists to go on, checked on Claude Code 2.1.329 on 2026-11-20:
 *
 * - every running session writes `<config dir>/sessions/<its pid>.json`
 *   (`pid`, `sessionId`, `cwd`, `procStart`, `name`, `status`, …) under ITS
 *   OWN account's config dir, so the directory the file is in names the
 *   account. `procStart` is the process start as `ps -o lstart=` prints it in
 *   UTC — an exact match proves the file belongs to the process now holding
 *   that pid, not to an earlier one that had the same number. It can be
 *   missing (`isLive` says what decides then);
 * - a child process of the session also gets `CLAUDE_CODE_SESSION_ID` in its
 *   environment. It says nothing about the account, and whether it follows a
 *   `/branch` (which gives the same process a new session id) was not tested.
 *
 * So the registration is the answer and the environment variable a second
 * opinion: walk up from this process, and the nearest ancestor that owns a
 * registration is the session. Nothing here guesses — a registration that
 * cannot be tied to its process is not used, and two that both can are a
 * refusal.
 */
import { execFile, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { isClaudeCommand } from './claude-command';
import { IdentityAccount, isSessionId } from './session-identity';

export { isClaudeCommand };

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** `ps -o lstart=` under TZ=UTC, whitespace-normalised. */
  startUtc: string;
  /** Executable path or name. */
  command: string;
}

export interface Registration {
  pid: number;
  sessionId: string;
  cwd: string;
  /** '' when the file has none: an older Claude Code, or one whose `ps` gave no answer. */
  procStart: string;
  /** The session's name as Claude Code itself holds it; '' when unnamed. */
  name: string;
  /** Claude Code made that name up from the folder; nobody chose it. */
  nameDerived?: true;
  status: string;
  /** With `status` `waiting`, for what: `permission prompt`, `input needed`, …; '' otherwise. */
  waitingFor?: string;
  /** `interactive`, …; '' when the file has none. */
  kind: string;
  /**
   * What started the session: `cli` (a terminal), `claude-vscode`,
   * `claude-desktop`, …; '' when the file has none.
   */
  entrypoint: string;
  /** Epoch ms; 0 when the file has none. */
  startedAt: number;
  /** Epoch ms of the registration's last write; 0 when the file has none. */
  updatedAt: number;
  /** Epoch ms when `status` last changed; absent when the file has none. */
  statusUpdatedAt?: number;
  /**
   * The Unix socket other sessions message this one through
   * (`SendMessage` to `uds:<path>`); '' when the file has none.
   */
  messagingSocketPath: string;
  /**
   * A background session's (`kind` `bg`) short id, the one `claude attach`
   * takes; '' when the file has none (every other kind).
   */
  jobId: string;
  /**
   * Set once `←` was pressed in the session's tab: its talk goes on in the
   * background session with this `jobId`, under another session id. The file
   * stays as it was otherwise (same `sessionId`, `idle`), and the field stays
   * also after `Esc` or `↩` in the list (measured with 2.1.358). Neither the
   * tab nor the socket reaches the session of this file any more.
   */
  parkedJobId?: string;
  accountLabel: string;
  accountDir: string;
}

/** How a registration was tied to the ancestor process. */
export type SelfProof = 'process-start' | 'environment';

export type SelfResult =
  | {
      ok: true;
      registration: Registration;
      proof: SelfProof;
      /** null when the environment carries no session id. */
      environmentAgrees: boolean | null;
    }
  | { ok: false; reason: 'not-in-session' | 'ambiguous'; detail: string };

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Why this registration may be trusted for this process, or null. Pure. */
export const proofFor = (
  reg: Registration,
  proc: ProcessInfo,
  envSessionId: string | undefined,
): SelfProof | null => {
  if (isLive(reg, proc)) return 'process-start';
  // A file that states no start time, and a process that `isLive` cannot tie
  // to it: only the environment naming the same session still can. A file
  // that does state one is someone else's when it does not match.
  if (!reg.procStart && envSessionId && reg.sessionId === envSessionId) return 'environment';
  return null;
};

/**
 * Pick the session from the ancestor chain (nearest first). Pure: the
 * registrations for a pid come from `registrationsFor`.
 */
export const resolveSelf = (
  ancestors: ProcessInfo[],
  registrationsFor: (pid: number) => Registration[],
  envSessionId?: string,
): SelfResult => {
  for (const proc of ancestors) {
    const proven = registrationsFor(proc.pid)
      .map((reg) => ({ reg, proof: proofFor(reg, proc, envSessionId) }))
      .filter((x): x is { reg: Registration; proof: SelfProof } => !!x.proof);
    if (proven.length === 0) continue;
    // One pid registered under two accounts: at most one can be live. The
    // environment may say which; otherwise nobody can.
    let chosen = proven;
    if (proven.length > 1) {
      chosen = proven.filter((x) => x.reg.sessionId === envSessionId);
      if (chosen.length !== 1) {
        return {
          ok: false,
          reason: 'ambiguous',
          detail: `process ${proc.pid} is registered as a session under ${proven.length} accounts (${proven.map((x) => x.reg.accountLabel).join(', ')})`,
        };
      }
    }
    return {
      ok: true,
      registration: chosen[0].reg,
      proof: chosen[0].proof,
      environmentAgrees: envSessionId
        ? chosen[0].reg.sessionId === envSessionId
        : null,
    };
  }
  return {
    ok: false,
    reason: 'not-in-session',
    detail:
      'no parent process is a registered Claude Code session — run this from inside one',
  };
};

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------

/** Parse one `ps -o pid=,ppid=,lstart=,comm=` line. Pure. */
export const parsePsLine = (line: string): ProcessInfo | null => {
  // pid ppid Dow Mon DD HH:MM:SS YYYY command…
  const m = line.match(
    /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/,
  );
  if (!m) return null;
  return {
    pid: Number(m[1]),
    ppid: Number(m[2]),
    startUtc: squash(m[3]),
    command: m[4],
  };
};

/** This process's ancestors, nearest first (the parent, its parent, …). */
export const readAncestors = (fromPid = process.ppid): ProcessInfo[] => {
  const out: ProcessInfo[] = [];
  let pid = fromPid;
  // 32 levels is far beyond any real chain; the cap only stops a loop.
  for (let i = 0; i < 32 && pid > 1; i++) {
    let line: string;
    try {
      line = execFileSync(
        'ps',
        ['-o', 'pid=,ppid=,lstart=,comm=', '-p', String(pid)],
        {
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'ignore'],
          // The registration's procStart is UTC, in the C locale's format.
          env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
        },
      );
    } catch {
      break; // the process is gone
    }
    const info = parsePsLine(line.split('\n')[0] || '');
    if (!info) break;
    out.push(info);
    pid = info.ppid;
  }
  return out;
};

/** One parsed `sessions/<pid>.json`, or null when it is not a session's. Pure. */
export const registrationFrom = (
  raw: unknown,
  pid: number,
  account: IdentityAccount,
): Registration | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  // A file that names no session (only a peer token, seen on 2.1.329) or
  // another pid than its own file name is not a registration.
  if (r.pid !== pid || !isSessionId(r.sessionId)) return null;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const num = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return {
    pid,
    sessionId: r.sessionId,
    cwd: str(r.cwd),
    procStart: str(r.procStart),
    name: str(r.name),
    ...(r.nameSource === 'derived' ? { nameDerived: true as const } : {}),
    status: str(r.status),
    waitingFor: str(r.waitingFor),
    kind: str(r.kind),
    entrypoint: str(r.entrypoint),
    startedAt: num(r.startedAt),
    updatedAt: num(r.updatedAt),
    ...(num(r.statusUpdatedAt) > 0 ? { statusUpdatedAt: num(r.statusUpdatedAt) } : {}),
    messagingSocketPath: str(r.messagingSocketPath),
    jobId: str(r.jobId),
    ...(str(r.parkedJobId) ? { parkedJobId: str(r.parkedJobId) } : {}),
    accountLabel: account.label,
    accountDir: account.dir,
  };
};

/** Told of what is there and could not be read: a session may be missing from the answer. */
export type Unread = (message: string) => void;

const pidExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Claude Code empties the file and writes it anew at each change: about 20 µs (measured), longer when it is stopped in between. */
const AGAIN_MS = 5;

/** Null: no file for this pid under this account, or not a session's. One that cannot be read is neither. */
const readRegistrationFile = (
  account: IdentityAccount,
  pid: number,
  unread?: Unread,
): Registration | null => {
  const file = path.join(account.dir, 'sessions', `${pid}.json`);
  for (let again = false; ; again = true) {
    try {
      return registrationFrom(JSON.parse(fs.readFileSync(file, 'utf-8')), pid, account);
    } catch (e) {
      // The broken file of a process that has ended hides nobody.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' || !pidExists(pid)) return null;
      if (again) {
        unread?.(`the registration of process ${pid} of "${account.label}" could not be read (${(e as Error).message}); its session may be missing`);
        return null;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, AGAIN_MS);
    }
  }
};

/** `sessions/<pid>.json` of every account that has one for this pid. */
export const readRegistrations = (
  accounts: IdentityAccount[],
  pid: number,
): Registration[] =>
  accounts
    .map((account) => readRegistrationFile(account, pid))
    .filter((r): r is Registration => r !== null);

/**
 * Every `sessions/<pid>.json` of every account — running or not: Claude Code
 * leaves the file of a process that died without cleaning up. `isLive` says
 * which are running.
 */
export const readAllRegistrations = (
  accounts: IdentityAccount[],
  unread?: Unread,
): Registration[] => {
  const out: Registration[] = [];
  for (const account of accounts) {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(account.dir, 'sessions'));
    } catch (e) {
      // An account that never ran a session has no directory. Any other reason says nothing about its sessions.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        unread?.(`the running sessions of "${account.label}" could not be listed (${(e as Error).message}); they are missing`);
      }
      continue;
    }
    for (const name of names) {
      const m = name.match(/^(\d+)\.json$/);
      if (!m) continue;
      const reg = readRegistrationFile(account, Number(m[1]), unread);
      if (reg) out.push(reg);
    }
  }
  return out;
};

/**
 * The one process listing the running rule reads: every process, with the
 * columns `parsePsLine` takes. `ps -p <pids>` with the same columns looked
 * cheaper and is not: on macOS it costs as much for two pids as for fifty,
 * and two to three times what listing every process does (measured
 * 2026-12-10 at load ~30, 50 registered pids, ~1,080 processes: `-p` 182–195
 * ms median, `-axo` 61–97 ms). The terminal badges walk the same listing
 * (`terminal-detect.ts`), so in the app one run answers both.
 */
export const PROCESS_LISTING_ARGS = ['-axo', 'pid=,ppid=,lstart=,comm='];

/** `lstart` in the form a registration's `procStart` has: UTC, in the C locale. */
const psEnv = (): NodeJS.ProcessEnv => ({ ...process.env, TZ: 'UTC', LC_ALL: 'C' });

/** Only the requested pids of a listing; a pid that is not running is absent. Pure. */
const pick = (all: Map<number, ProcessInfo>, pids: number[]): Map<number, ProcessInfo> => {
  const found = new Map<number, ProcessInfo>();
  for (const pid of pids) {
    const info = all.get(pid);
    if (info) found.set(pid, info);
  }
  return found;
};

/**
 * The given processes as `ps` sees them now, keyed by pid; a pid that is not
 * running is absent. One `ps` call (`PROCESS_LISTING_ARGS`) for all of them.
 */
export const readProcesses = (pids: number[]): Map<number, ProcessInfo> => {
  // With nothing to look up, `ps` is skipped — unless the last listing
  // failed: then it runs, so that failure is not reported again unchecked.
  if (pids.length === 0 && lastListingFailure === null) return new Map();
  let text = '';
  try {
    text = execFileSync('ps', PROCESS_LISTING_ARGS, {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
      env: psEnv(),
    });
    // `ps` lists at least itself: a run that parsed to nothing saw nothing.
    lastListingFailure = processesFromPs(text).size ? null : 'ps listed no processes';
  } catch (e) {
    // Whatever it printed before failing is still what it saw.
    text = String((e as { stdout?: unknown }).stdout ?? '');
    const why = String((e as { stderr?: unknown }).stderr ?? '').trim() || (e as Error).message;
    // Nothing listed at all: not "no process runs" but "could not look"
    // (`ps` is denied in Codex's sandbox: "Operation not permitted").
    lastListingFailure = text.trim() ? null : why || 'ps failed';
  }
  return pick(processesFromPs(text), pids);
};

let lastListingFailure: string | null = null;

/**
 * Why the last `readProcesses` listing saw nothing because `ps` failed, or
 * null when it ran. A caller that would conclude "not running" from an
 * empty listing must check this first.
 */
export const processListingFailure = (): string | null => lastListingFailure;

/** Every `pid ppid lstart comm` line of a `ps` output, keyed by pid. Pure. */
export const processesFromPs = (
  text: string,
  into: Map<number, ProcessInfo> = new Map(),
): Map<number, ProcessInfo> => {
  for (const line of text.split('\n')) {
    const info = parsePsLine(line);
    if (info) into.set(info.pid, info);
  }
  return into;
};

/** What one listing run gave: its stdout, and the `execFile` callback's error (null when it ran). */
export interface ListingRun {
  stdout: string;
  error: { killed?: unknown; code?: unknown; signal?: unknown } | null;
}

/** Run `ps PROCESS_LISTING_ARGS` without blocking. Never rejects. */
export const runProcessListing = (timeoutMs: number): Promise<ListingRun> =>
  new Promise((resolve) => {
    try {
      execFile(
        'ps',
        PROCESS_LISTING_ARGS,
        { encoding: 'utf-8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: psEnv() },
        (err, stdout) =>
          resolve({ stdout: typeof stdout === 'string' ? stdout : '', error: err ?? null }),
      );
    } catch (err) {
      resolve({
        stdout: '',
        error: err && typeof err === 'object' ? (err as ListingRun['error']) : {},
      });
    }
  });

/** A listing usable as an answer: it ran without an error and listed at least one process. */
const usable = (run: ListingRun): boolean =>
  !run.error && typeof run.stdout === 'string' && processesFromPs(run.stdout).size > 0;

export type SharedListing = (
  timeoutMs: number,
  options?: { maxAgeMs?: number },
) => Promise<ListingRun>;

/**
 * One listing for every caller that asks within `ttlMs` of a good one, and
 * one run for every caller that asks while a run is in flight: on a window
 * open, the running check, the terminal badges and (in the background) the
 * notch pill each used to start their own `ps`.
 *
 * Only a usable listing is kept; after a failure the next caller runs again.
 * `maxAgeMs: 0` (a caller that must see the processes as they are now)
 * skips the kept listing but not a run already in flight — that one started
 * after the caller asked, so it is not older than the question.
 */
export const createSharedListing = (
  run: (timeoutMs: number) => Promise<ListingRun>,
  ttlMs: number,
  now: () => number = Date.now,
): SharedListing & { clear(): void } => {
  let kept: { at: number; run: ListingRun } | null = null;
  let inFlight: Promise<ListingRun> | null = null;
  let generation = 0;
  const shared = (timeoutMs: number, options: { maxAgeMs?: number } = {}) => {
    const maxAge = options.maxAgeMs ?? ttlMs;
    if (kept && now() - kept.at < maxAge) return Promise.resolve(kept.run);
    if (inFlight) return inFlight;
    const started = now();
    const gen = generation;
    const p = run(timeoutMs).then(
      (r) => r,
      (err): ListingRun => ({ stdout: '', error: err && typeof err === 'object' ? err : {} }),
    );
    inFlight = p;
    void p.then((r) => {
      if (gen !== generation) return; // cleared meanwhile
      if (inFlight === p) inFlight = null;
      // Stamped with when it STARTED: the processes are as old as the run.
      if (usable(r)) kept = { at: started, run: r };
    });
    return p;
  };
  return Object.assign(shared, {
    clear: () => {
      generation++;
      kept = null;
      inFlight = null;
    },
  });
};

/**
 * How long one listing answers for the app. A window open asks for the
 * running check and then, once that answer is back, for the badges; 2 s
 * covers that sequence and is far below how long a session lives.
 */
export const PROCESS_LISTING_TTL_MS = 2000;

/** The app's shared listing (the CLI runs once and uses `readProcesses`). */
export const sharedProcessListing = createSharedListing(
  runProcessListing,
  PROCESS_LISTING_TTL_MS,
);

/**
 * `readProcesses` without blocking: for the app's main process, where a
 * synchronous `ps` would freeze the window. Read from the shared listing.
 * `failed` is true only when `ps` could not answer at all (it could not
 * start, timed out, or listed nothing — a process table is never empty) —
 * then nobody knows which pids run, and the caller must not read the empty
 * map as "nothing is running". A pid that is simply not running is absent.
 */
export const readProcessesAsync = async (
  pids: number[],
  timeoutMs = 10000,
  options: { maxAgeMs?: number; listing?: SharedListing } = {},
): Promise<{ processes: Map<number, ProcessInfo>; failed: boolean }> => {
  if (pids.length === 0) return { processes: new Map(), failed: false };
  const ran = await (options.listing ?? sharedProcessListing)(timeoutMs, {
    maxAgeMs: options.maxAgeMs,
  });
  if (ran.error) return { processes: new Map(), failed: true };
  const all = processesFromPs(ran.stdout);
  if (all.size === 0) return { processes: new Map(), failed: true };
  return { processes: pick(all, pids), failed: false };
};

/** The part of a registration that says which process wrote it. */
export type RegisteredStart = Pick<Registration, 'pid' | 'procStart' | 'startedAt'>;

/**
 * `ps` cuts a start to the whole second, so the writer's never looks later
 * than its file; this much is for a clock that was set back in between.
 */
const START_SLACK_MS = 2000;

/**
 * The registration under which `reg`'s talk goes on: itself, or for a parked
 * one (`parkedJobId`) the background session's; null when that does not run. Pure.
 */
export const goesOnAs = (reg: Registration, all: readonly Registration[]): Registration | null =>
  reg.parkedJobId ? all.find((r) => r.jobId === reg.parkedJobId && r.accountDir === reg.accountDir) ?? null : reg;

/**
 * Is the process this registration describes still running? Pure.
 *
 * THE rule for "running" — the `codev session` CLI and the app's Sessions
 * tab (`joinLiveSessions`, `detectActiveSessions`) all ask this function, so
 * the two views cannot list different sessions as running (#175).
 *
 * The pid being alive is not enough: pids are reused, and a leftover file of
 * a dead session would then pass for a running one. The registration's
 * `procStart` must match the process's start exactly.
 *
 * A file can lack it: Claude Code asks `ps` for it at the start, and on a
 * very busy Mac that gave nothing (2.1.358, measured 2026-12-26; the running
 * session was then missing everywhere). The process is the registered one
 * when it is a Claude Code process that started BEFORE the file was made
 * (`startedAt`): whoever is given the pid later starts later. Before, not
 * "at about the same time": a background session can run in a process that
 * had waited for hours as a spare. With neither time in the file nothing
 * ties the two together, and it does not count.
 */
export const isLive = (
  reg: RegisteredStart,
  proc: Pick<ProcessInfo, 'pid' | 'startUtc' | 'command'> | undefined,
): boolean => {
  if (!proc || proc.pid !== reg.pid) return false;
  if (reg.procStart) return squash(reg.procStart) === squash(proc.startUtc);
  return (
    reg.startedAt > 0 &&
    isClaudeCommand(proc.command) &&
    Date.parse(`${squash(proc.startUtc)} UTC`) <= reg.startedAt + START_SLACK_MS
  );
};

/**
 * Does this registration name a session a person works in? Not when Claude
 * Code was started programmatically: a `claude -p` one-shot registers too
 * (measured on 2.1.329: `entrypoint` `sdk-cli`, while it runs), as do the
 * Agent SDK's processes (`sdk-ts`, `sdk-py`). The app's live view never
 * listed a `-p` run (`isSessionArgs`); this is the same decision made from
 * the file, so the CLI, which reads no command lines, makes it too. Pure.
 */
export const isInteractiveRegistration = (reg: { entrypoint: string }): boolean =>
  !reg.entrypoint.startsWith('sdk-');

/**
 * The registrations whose process is running now, one-shots left out unless
 * `includeOneShots`: a list hides a `claude -p --resume` run, but whatever
 * decides that a session is NOT running (and may be given one more turn)
 * must still see it.
 */
export const liveRegistrations = (
  accounts: IdentityAccount[],
  processes: (pids: number[]) => Map<number, ProcessInfo> = readProcesses,
  opts: { includeOneShots?: boolean; unread?: Unread } = {},
): Registration[] => {
  const all = readAllRegistrations(accounts, opts.unread).filter(
    (r) => opts.includeOneShots || isInteractiveRegistration(r),
  );
  const procs = processes([...new Set(all.map((r) => r.pid))]);
  return all.filter((r) => isLive(r, procs.get(r.pid)));
};
