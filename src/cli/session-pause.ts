/**
 * Pausing what a session started (docs/session-load-design.md, "Pause and
 * continue"): which programs, in which order, and what is remembered. Pure;
 * the signals are session-pause-run.ts.
 *
 * What is never stopped:
 * - a `claude`, registered or not: the session itself, another session or a
 *   one-shot run below it. It goes on; what it started can be paused;
 * - whatever a `claude` runs in: stopping the `tmux` or the script around
 *   another session would freeze that session as well;
 * - a service that others connect to (shared-services.ts), and what runs in it:
 *   every Codex window, the person's own tmux windows. A session in there can
 *   be paused as anywhere else;
 * - the program that does the pausing, what it runs in, and its own children;
 * - a process of another user, one that is stopped already (somebody else did
 *   that, and `unpause` must not undo it), and one whose number means another
 *   process by now.
 */
import { isClaudeCommand } from './claude-command';
import { LoadProcess, LoadSample, Owner, programName, share } from './session-load';
import { serviceByName } from './shared-services';

/** From here on a part of the tree is worth pausing; helpers such as MCP servers stay below, and Claude would hang without them. */
export const PAUSE_FROM = { rssKb: 300 * 1024, cpu: 100 };

/** One process as the listing right before a signal shows it. */
export interface PauseProcess {
  pid: number;
  ppid: number;
  uid: number;
  /** `ps`'s state: `T` is stopped, `Z` has ended. */
  state: string;
  start: string;
  comm: string;
}
export type PauseTable = Map<number, PauseProcess>;

export const PAUSE_LISTING_ARGS = ['-axo', 'pid=,ppid=,uid=,state=,lstart=,comm='];

/** Parse `ps PAUSE_LISTING_ARGS` run with TZ=UTC, LC_ALL=C. */
export const parsePauseTable = (out: string): PauseTable => {
  const table: PauseTable = new Map();
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    table.set(pid, { pid, ppid: Number(m[2]), uid: Number(m[3]), state: m[4], start: m[5].replace(/\s+/g, ' '), comm: m[6] });
  }
  return table;
};

export const isStopped = (p: Pick<PauseProcess, 'state'>): boolean => p.state.startsWith('T');

type Node = { pid: number; ppid: number; start: string; comm: string };

/** The listed processes above this one, the nearest first. */
export const ancestorsOf = (table: ReadonlyMap<number, Node>, pid: number): number[] => {
  const above: number[] = [];
  const seen = new Set([pid]);
  for (let q = table.get(pid)?.ppid ?? 0; q > 1 && table.has(q) && !seen.has(q); q = table.get(q)?.ppid ?? 0) {
    seen.add(q);
    above.push(q);
  }
  return above;
};

/** The processes that go on whatever is paused around them; see the top of this file. */
export const neverStopped = (
  table: ReadonlyMap<number, Node>,
  /** Processes with a Claude Code registration of their own. */
  registered: ReadonlySet<number>,
  /** The process that does the pausing. */
  self: number,
  /** Shared services by their command line, and when they began. */
  services: ReadonlyMap<number, string>,
): Set<number> => {
  const never = new Set<number>();
  const isAgent = (p: Node) => registered.has(p.pid) || isClaudeCommand(p.comm);
  const isService = (p: Node) => !!serviceByName(p) || services.get(p.pid) === p.start;
  for (const p of table.values()) {
    const above = ancestorsOf(table, p.pid);
    if (isAgent(p) || p.pid === self) {
      for (const pid of [p.pid, ...above]) never.add(pid);
    } else {
      // Its own child, or a service's; but not what a session in CodeV's Term tab, or in tmux, has started.
      const nearest = [p.pid, ...above].map((pid) => table.get(pid) as Node).find((q) => q.pid === self || isAgent(q) || isService(q));
      if (nearest && (nearest.pid === self || !isAgent(nearest))) never.add(p.pid);
    }
  }
  return never;
};

export interface PausePlan {
  /** Parents before their children. */
  processes: { pid: number; start: string; name: string }[];
  /** kB, and percent of one core, of all of them. */
  rssKb: number;
  cpu: number;
  /** The session's other programs that go on, since they weigh little; without `claude` itself. */
  small: number;
}

/**
 * What to pause of one session. Its programs are taken in parts: everything
 * below one program that a `claude` started, and, of those whose parent has
 * ended, all of one name together (forty test workers without a parent are
 * one thing, and each alone weighs little). A part is paused whole or not.
 */
export const planPause = (
  facts: {
    before: LoadSample;
    now: LoadSample;
    owners: ReadonlyMap<number, Owner>;
    registered: ReadonlySet<number>;
    services: ReadonlyMap<number, string>;
    scriptOf: (pid: number) => string | null | undefined;
  },
  root: number,
  self: number,
): PausePlan => {
  const { table } = facts.now;
  const never = neverStopped(table, facts.registered, self, facts.services);
  const mine = new Set<number>();
  for (const pid of table.keys()) {
    const owner = facts.owners.get(pid);
    if (owner && 'root' in owner && owner.root.pid === root && pid !== root && !never.has(pid)) mine.add(pid);
  }
  const nameOf = (p: LoadProcess) => programName(p.comm, facts.scriptOf(p.pid));
  const parts = new Map<string, LoadProcess[]>();
  const partOf = (p: LoadProcess): string => {
    let top = p;
    for (const above of ancestorsOf(table, p.pid)) {
      if (!mine.has(above)) break;
      top = table.get(above) as LoadProcess;
    }
    return never.has(top.ppid) ? `below ${top.pid}` : `alone ${nameOf(top)}`;
  };
  for (const pid of mine) {
    const p = table.get(pid) as LoadProcess;
    const key = partOf(p);
    parts.set(key, [...(parts.get(key) ?? []), p]);
  }
  const plan: PausePlan = { processes: [], rssKb: 0, cpu: 0, small: 0 };
  const depth = (pid: number) => ancestorsOf(table, pid).length;
  const chosen: LoadProcess[] = [];
  for (const part of parts.values()) {
    const rssKb = part.reduce((sum, p) => sum + p.rssKb, 0);
    const cpu = part.reduce((sum, p) => sum + share(facts.before, facts.now, p), 0);
    if (rssKb < PAUSE_FROM.rssKb && cpu < PAUSE_FROM.cpu) {
      plan.small += part.length;
      continue;
    }
    plan.rssKb += rssKb;
    plan.cpu += cpu;
    chosen.push(...part);
  }
  plan.processes = chosen
    .map((p) => ({ p, depth: depth(p.pid) }))
    .sort((a, b) => a.depth - b.depth || a.p.pid - b.p.pid)
    .map(({ p }) => ({ pid: p.pid, start: p.start, name: nameOf(p) }));
  return plan;
};

/**
 * The processes to stop now, parents first: of the planned ones those that are
 * still the same, and everything that runs below a planned or stopped one, so
 * that what was started meanwhile does not go on alone.
 */
export const toStop = (
  table: PauseTable,
  planned: ReadonlyMap<number, string>,
  registered: ReadonlySet<number>,
  self: number,
  uid: number,
  /** As the plan knew them. One that began since serves nobody else yet. */
  services: ReadonlyMap<number, string>,
): PauseProcess[] => {
  const never = neverStopped(table, registered, self, services);
  const isPlanned = (pid: number) => planned.has(pid) && planned.get(pid) === table.get(pid)?.start;
  const below = (pid: number): boolean => {
    for (const above of ancestorsOf(table, pid)) {
      if (never.has(above)) return false;
      if (isPlanned(above)) return true;
    }
    return false;
  };
  return [...table.values()]
    .filter((p) => !never.has(p.pid) && p.uid === uid && !isStopped(p) && !p.state.startsWith('Z') && (isPlanned(p.pid) || below(p.pid)))
    .map((p) => ({ p, depth: ancestorsOf(table, p.pid).length }))
    .sort((a, b) => a.depth - b.depth || a.p.pid - b.p.pid)
    .map(({ p }) => p);
};

// --- what is remembered ---

export interface PausedProcess {
  pid: number;
  start: string;
  name: string;
  /** When it was told to stop, ms since 1970. */
  at: number;
  /** What it ran in then, the nearest first: a job of `codev queue` can be among them. Not in a file of an older CodeV. */
  above?: number[];
}
export interface PausedRecord {
  sessionId: string;
  /** The session's `claude`: it keeps its number when `/clear` or `/branch` give it another id. */
  sessionPid: number;
  sessionStart: string;
  /** When the first of them was told to. */
  pausedAt: number;
  processes: PausedProcess[];
}

/**
 * The records of a store file; null when it is not one. Strict: programs that
 * a half-understood file leaves out would stay frozen with nobody knowing.
 */
export const parsePaused = (raw: unknown): PausedRecord[] | null => {
  const list = (raw as { paused?: unknown } | null)?.paused;
  if (!Array.isArray(list)) return null;
  const isProcess = (p: PausedProcess) => Number.isInteger(p?.pid) && p.pid > 1 && typeof p.start === 'string' && typeof p.name === 'string' && typeof p.at === 'number' && (p.above === undefined || (Array.isArray(p.above) && p.above.every(Number.isInteger)));
  const ok = list.every(
    (r: PausedRecord) =>
      typeof r?.sessionId === 'string' &&
      Number.isInteger(r.sessionPid) &&
      typeof r.sessionStart === 'string' &&
      typeof r.pausedAt === 'number' &&
      Array.isArray(r.processes) &&
      r.processes.every(isProcess),
  );
  return ok ? (list as PausedRecord[]) : null;
};

const sameSession = (a: PausedRecord, b: Pick<PausedRecord, 'sessionPid' | 'sessionStart'>): boolean =>
  a.sessionPid === b.sessionPid && a.sessionStart === b.sessionStart;

/** A paused session as the listing shows it. */
export interface PausedLook extends PausedRecord {
  /** So many of the processes were told to stop and are not stopped yet: the system lets them only once they are back from it. */
  stopping: number;
  /** Jobs that wait in `codev queue` while one of the processes keeps a turn there; null when none has one. */
  queueWaits: number | null;
  /** The id that the session's process has now; null when that process has ended, whoever has its number. */
  sessionNow: string | null;
}

/** With these processes added to the session's record; a second pause keeps the time of the first. */
export const withPaused = (records: readonly PausedRecord[], add: PausedRecord): PausedRecord[] => {
  const old = records.find((r) => sameSession(r, add));
  if (!old) return [...records, add];
  const known = new Set(old.processes.map((p) => `${p.pid} ${p.start}`));
  const merged = {
    ...old,
    sessionId: add.sessionId,
    processes: [...old.processes, ...add.processes.filter((p) => !known.has(`${p.pid} ${p.start}`))],
  };
  return records.map((r) => (r === old ? merged : r));
};

/** A stop takes effect once the process is back from the kernel: until then its running does not mean that somebody continued it. */
const SETTLE_MS = 60_000;

/**
 * What of the records is still true: processes that are stopped, and those
 * just told to that are not there yet. The rest is gone, or somebody continued
 * it. `takenAt`: when the listing began. It says nothing about what was told
 * to stop after that: another CodeV may have done so meanwhile.
 */
export const reconcile = (records: readonly PausedRecord[], table: PauseTable, takenAt: number): PausedRecord[] =>
  records
    .map((r) => ({
      ...r,
      processes: r.processes.filter((p) => {
        if (p.at >= takenAt) return true;
        const q = table.get(p.pid);
        return !!q && q.start === p.start && (isStopped(q) || q.state.startsWith('U') || takenAt - p.at < SETTLE_MS);
      }),
    }))
    .filter((r) => r.processes.length > 0);

export const stoppedIn = (table: PauseTable, p: Pick<PausedProcess, 'pid' | 'start'>): boolean => {
  const q = table.get(p.pid);
  return q?.start === p.start && isStopped(q);
};

/** The records without these processes; one that was told to stop again since then stays. */
export const withoutProcesses = (records: readonly PausedRecord[], gone: readonly PausedProcess[]): PausedRecord[] => {
  const key = (p: PausedProcess) => `${p.pid} ${p.start} ${p.at}`;
  const keys = new Set(gone.map(key));
  return records.map((r) => ({ ...r, processes: r.processes.filter((p) => !keys.has(key(p))) })).filter((r) => r.processes.length > 0);
};

/** The recorded processes that are still the same ones, children before their parents. */
export const toContinue = (table: PauseTable, processes: readonly PausedProcess[], uid: number): PauseProcess[] =>
  processes
    .flatMap((p) => {
      const q = table.get(p.pid);
      return q && q.start === p.start && q.uid === uid ? [{ q, depth: ancestorsOf(table, p.pid).length }] : [];
    })
    .sort((a, b) => b.depth - a.depth || b.q.pid - a.q.pid)
    .map(({ q }) => q);

/** `vitest ×40, tsc ×6`: the most frequent first. */
export const countNames = (names: readonly string[], limit = 3): string => {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  const shown = sorted.slice(0, limit).map(([n, c]) => (c > 1 ? `${n} ×${c}` : n));
  const more = sorted.length - shown.length;
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more kind${more === 1 ? '' : 's'}` : ''}`;
};

export const programs = (n: number): string => `${n} program${n === 1 ? '' : 's'}`;

/** For those told to stop that are not stopped yet: a program at work in the system stops when it is back from there. */
export const stoppingText = (n: number): string => `${programs(n)} will stop as soon as the system lets ${n === 1 ? 'it' : 'them'}`;

/** For a pause that holds up `codev queue`. */
export const queueWaitsText = (n: number): string =>
  `it keeps its turn in codev queue, where ${n ? `${n} job${n === 1 ? ' waits' : 's wait'} meanwhile` : 'every other job has to wait meanwhile'}`;

/** When `ps` did not say which session some processes name. */
export const INCOMPLETE = 'which session some programs belong to could not be found out';

/** For the command and the tooltips: what a paused program does and does not do. */
export const PAUSE_MEANS = [
  'A paused program keeps its memory, but macOS can move it out to the disk, and it asks for no more.',
  "Claude Code's time limit for a command goes on meanwhile: after it Claude is told that the command did not finish in time, and may start it again.",
];
