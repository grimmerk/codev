/**
 * What each running session costs this Mac: CPU and memory of its `claude`
 * process and of everything below it (docs/session-load-design.md). Pure.
 *
 * The figure on `claude` alone hides the culprit: it says a few percent while
 * the tests and browsers the session has started use whole cores.
 *
 * - CPU is what the processes used BETWEEN two listings, not `ps`'s own
 *   `%cpu` (an average that decays, so a finished build looks busy). A process
 *   that began and ended between them is not seen: read it as "at least".
 *   100% is one core.
 * - Memory is the sum of resident sizes. Pages that processes share count
 *   once for each of them, so a browser's sum is higher than its real use.
 * - A process belongs to the nearest session above it. One whose parent has
 *   ended (macOS gives it pid 1 as parent) belongs to a session only if its
 *   own environment says so (`CLAUDE_CODE_SESSION_ID`, which Claude Code sets
 *   for what it starts). Nothing is guessed: all others are `rest`.
 * - What serves everybody who connects to it (shared-services.ts) belongs to no
 *   session, whoever started it, and neither does what runs below it. A
 *   session that runs in there is itself, with its own programs.
 * - `open` gives its environment to the app it opens. So an installed app that
 *   names a session was opened for the person: their browser, their terminal.
 */

import { isClaudeCommand } from './claude-command';
import { serviceByName } from './shared-services';

export interface LoadProcess {
  pid: number;
  ppid: number;
  rssKb: number;
  /** CPU time used since it began. */
  cpuMs: number;
  /** `lstart`, spaces squashed: with the pid it names one process. */
  start: string;
  /** The executable, a full path or what the program calls itself. */
  comm: string;
}

export type LoadTable = Map<number, LoadProcess>;

/** One listing, and when it was taken (any clock that only goes forward, ms). */
export interface LoadSample {
  at: number;
  table: LoadTable;
  /** The process number of the `ps` that made the listing, when it is in it, and when it was started: the newest number then. */
  lister?: { pid: number; at: number };
}

/** macOS gives process numbers in turn, and begins again below this. */
const PID_LIMIT = 99_999;

/**
 * About how many programs were started per second between two listings: how far
 * the process numbers moved. An estimate: it cannot see a second time round
 * (over 1,500 a second for a minute), and counts what only forked. Null when a
 * listing does not say its own number.
 */
export const newPerSecond = (before: LoadSample, now: LoadSample): number | null => {
  if (!before.lister || !now.lister || now.lister.at <= before.lister.at) return null;
  return ((now.lister.pid - before.lister.pid + PID_LIMIT) % PID_LIMIT) / ((now.lister.at - before.lister.at) / 1000);
};

export const LOAD_LISTING_ARGS = ['-axo', 'pid=,ppid=,rss=,time=,lstart=,comm='];

/** `ps`'s CPU time: `1:02.25`, `2003:42.35`, `1-02:03:04`. NaN when it is none. */
export const cpuTimeMs = (text: string): number => {
  const m = /^(?:(\d+)-)?(\d+(?::\d+)*)(\.\d+)?$/.exec(text);
  if (!m) return NaN;
  const seconds = m[2].split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  return Math.round((Number(m[1] ?? 0) * 86400 + seconds + Number(m[3] ?? 0)) * 1000);
};

/** Parse `ps LOAD_LISTING_ARGS` run with TZ=UTC, LC_ALL=C. Other lines are skipped. */
export const parseLoadTable = (out: string): LoadTable => {
  const table: LoadTable = new Map();
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/.exec(line);
    const cpuMs = m ? cpuTimeMs(m[4]) : NaN;
    if (!m || Number.isNaN(cpuMs)) continue;
    const pid = Number(m[1]);
    table.set(pid, { pid, ppid: Number(m[2]), rssKb: Number(m[3]), cpuMs, start: m[5].replace(/\s+/g, ' '), comm: m[6] });
  }
  return table;
};

/** One program in one process: `exec` keeps the pid and the start, and shows another environment. */
export const programKey = (p: Pick<LoadProcess, 'pid' | 'start' | 'comm'>): string => `${p.pid} ${p.start} ${p.comm}`;

const INTERPRETER = /^(node|bun|deno|python[\d.]*|ruby|perl|java|sh|bash|zsh)$/i;
/** Options of those that take the next word; Python's `-O` takes none. */
const WITH_VALUE = new Set(['-r', '--require', '--import', '--loader', '-W', '-X']);
const SHELL = /(^|\/)-?(sh|bash|zsh)$/;
const SHELL_WITH_VALUE = new Set(['-o', '+o', '-O', '+O']);
const PLAIN_NAME = /^(index|main|cli|bin|run|server|start)$/;

/**
 * The script an interpreter runs, from its command line: `vitest`, `tsc`,
 * `make-build.sh`. Null when it runs none (`sh -c …`, a login shell). A name
 * to read, never the arguments: those can hold secrets.
 */
export const scriptName = (command: string): string | null => {
  const [program, ...words] = command.trim().split(/\s+/);
  const shell = SHELL.test(program);
  const withValue = shell ? SHELL_WITH_VALUE : WITH_VALUE;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    // What follows is code, or (`sh -s`) the arguments of a script nobody names.
    if (/^-([a-zA-Z]*[ceps]|[cep]\S+|-(eval|print)(=.*)?)?$/.test(word)) return null;
    if (word === 'run' && /(^|\/)(bun|deno)\s/.test(command)) continue;
    if (word === '-m') return words[i + 1] ?? null;
    if (shell && /^-[a-zA-Z]*[cs]/.test(word)) return null; // also `-su`
    if (withValue.has(word)) i++;
    if (word.startsWith('-')) continue;
    const parts = word.split('/').filter(Boolean);
    const last = (parts[parts.length - 1] ?? '').replace(/\.[cm]?[jt]s$/, '');
    if (!last) return null;
    const pkg = parts.lastIndexOf('node_modules');
    if (PLAIN_NAME.test(last) && pkg >= 0 && parts[pkg + 1]) {
      return parts[pkg + 1].startsWith('@') ? `${parts[pkg + 1]}/${parts[pkg + 2]}` : parts[pkg + 1];
    }
    return PLAIN_NAME.test(last) && parts.length > 1 ? `${parts[parts.length - 2]}/${last}` : last;
  }
  return null;
};

/** What a person calls this program. `script`: what it runs (`scriptName`), when that was read. */
export const programName = (comm: string, script?: string | null): string => {
  // `(git)`: it has ended and its parent has not taken note yet.
  const bare = comm.replace(/^\((.*)\)$/, '$1').replace(/^-/, '');
  if (isClaudeCommand(bare)) return 'claude';
  // The outermost bundle: a browser's helpers are the browser. Xcode's is also a folder of tools.
  const app = /(?:^|\/)([^/]+)\.app\/(?!Contents\/Developer\/)/.exec(bare);
  // (Python on macOS is an app by its folder's name only.)
  if (app && app[1] !== 'Python') return app[1];
  // `node (vitest 3)`: the program names itself.
  const own = /^node \((\S+).*\)$/.exec(bare);
  if (own) return own[1];
  const base = (bare.startsWith('/') ? bare.slice(bare.lastIndexOf('/') + 1) : bare.split(' ').slice(0, 3).join(' '));
  return (INTERPRETER.test(base) && script) || base || '?';
};

export interface ProgramLoad {
  name: string;
  /** The shared service it runs in; whose it is cannot be told there. */
  within?: string;
  processes: number;
  /** Percent of one core. */
  cpu: number;
  rssKb: number;
}

export interface TreeLoad {
  cpu: number;
  rssKb: number;
  processes: number;
  /** By CPU, then memory; the biggest ones. */
  programs: ProgramLoad[];
}

export interface SessionTreeLoad extends TreeLoad {
  /** The session's own `claude` process. */
  pid: number;
  sessionId: string;
  own: { cpu: number; rssKb: number };
  /** Processes counted here because their environment names the session. */
  adopted: number;
}

export interface LeftBehind extends TreeLoad {
  sessionId: string;
  pids: number[];
}

export interface LoadReport {
  /** Between the two listings. */
  seconds: number;
  /** Programs started per second, about; null when it cannot be told. */
  newPerSecond: number | null;
  /** Highest CPU first, then memory. */
  sessions: SessionTreeLoad[];
  /** Started by a session that does not run now (or has another id since). */
  leftBehind: LeftBehind[];
  /** Every other process of this Mac. */
  rest: TreeLoad;
  /** Whose some processes are could not be asked: they are in `rest`, and may be a session's. */
  incomplete: boolean;
}

export interface SessionRoot {
  pid: number;
  sessionId: string;
}

/** What launchd runs for macOS itself. */
const SYSTEM = /^\/(System|usr\/(libexec|sbin)|Library\/Apple)\//;

const childrenOf = (table: LoadTable): Map<number, number[]> => {
  const children = new Map<number, number[]>();
  for (const p of table.values()) {
    const list = children.get(p.ppid);
    if (list) list.push(p.pid);
    else children.set(p.ppid, [p.pid]);
  }
  return children;
};

/**
 * The processes whose environment can settle whose they are: those with no
 * parent left, and all that runs below them, because macOS does not show the
 * environment of its own programs (a shell, `lockf`, `sleep`) but does show
 * that of the `node` they started. Of an app only its first process: what runs
 * below a terminal app is the person's own work. A shared service is not asked:
 * whichever session started it says nothing.
 */
export const pidsToAsk = (table: LoadTable, roots: readonly SessionRoot[]): number[] => {
  const isRoot = new Set(roots.map((r) => r.pid));
  const children = childrenOf(table);
  const asked = new Set<number>();
  const visit = (pid: number): void => {
    const p = table.get(pid);
    if (!p || asked.has(pid) || isRoot.has(pid)) return;
    asked.add(pid);
    if (!/\.app\//.test(p.comm)) for (const child of children.get(pid) ?? []) visit(child);
  };
  for (const p of table.values()) if (p.ppid === 1 && p.pid !== 1 && !SYSTEM.test(p.comm) && !serviceByName(p)) visit(p.pid);
  return [...asked];
};

const INSTALLED_APP = /^(\/System|\/Users\/[^/]+)?\/Applications\/.*\.app\//;
/** Options a program gives a browser, and a person never does. */
const DRIVEN = / --(headless|remote-debugging-(port|pipe)|user-data-dir)\b/;

/**
 * The session one process's environment names; `command` is its command line
 * alone (`ps -ww -o command=`), `withEnvironment` the same with the environment
 * behind it (`ps eww`). Only what is behind it counts: an argument can hold
 * these words too, and would make somebody else's process the session's. Null
 * also for an installed app, unless a program drives it. Undefined when the
 * two do not fit, because the process changed its title in between.
 */
export const sessionInEnvironment = (comm: string, command: string, withEnvironment: string): string | null | undefined => {
  if (!withEnvironment.startsWith(command)) return undefined;
  if (INSTALLED_APP.test(comm) && !DRIVEN.test(command)) return null;
  const environment = withEnvironment.slice(command.length);
  return [...environment.matchAll(/ CLAUDE_CODE_SESSION_ID=([0-9a-f]{8}-[0-9a-f-]{27})(?= |$)/g)].pop()?.[1] ?? null;
};

/** `service`: the shared service it is, or runs in. */
export type Owner = { root: SessionRoot; adopted: boolean } | { left: string } | { service: string } | null;

/** Whose each process is. */
export const ownersOf = (
  table: LoadTable,
  roots: readonly SessionRoot[],
  sessionOfPid: (pid: number) => string | null,
  /** `claude -p` and the like: no sessions here, but they run. */
  oneShots: readonly SessionRoot[] = [],
  /** Shared services that only their command line tells. */
  serviceOf: (pid: number) => string | null = () => null,
): Map<number, Owner> => {
  const byPid = new Map(roots.filter((r) => table.has(r.pid)).map((r) => [r.pid, r]));
  // Two processes can run one session: which of them started it is not known, the first stands for both.
  const byId = new Map([...byPid.values()].reverse().map((r) => [r.sessionId, r]));
  const runs = new Map(oneShots.filter((r) => table.has(r.pid)).map((r) => [r.sessionId, r.pid]));
  const owners = new Map<number, Owner>();
  const ask = new Set(pidsToAsk(table, roots));
  const find = (pid: number): Owner => {
    const known = owners.get(pid);
    if (known !== undefined) return known;
    owners.set(pid, null); // a loop of parents (pids reused while ps read) ends here
    const p = table.get(pid);
    let owner: Owner = null;
    const root = byPid.get(pid);
    if (root) owner = { root, adopted: false };
    else if (p) {
      owner = p.ppid > 1 && table.has(p.ppid) ? find(p.ppid) : null;
      const service = serviceByName(p) ?? serviceOf(pid);
      if (service) owner = { service };
      const named = owner === null && ask.has(pid) ? sessionOfPid(pid) : null;
      const home = named && byId.get(named);
      if (home) owner = { root: home, adopted: true };
      // Started by a one-shot run that goes on: whose that run is.
      else if (named && runs.has(named)) owner = runs.get(named) === pid ? null : find(runs.get(named) as number);
      else if (named) owner = { left: named };
    }
    owners.set(pid, owner);
    return owner;
  };
  for (const pid of table.keys()) find(pid);
  return owners;
};

/** CPU a process used between the listings; a new one used all of its time there. */
const usedMs = (before: LoadTable, p: LoadProcess): number => {
  const then = before.get(p.pid);
  return then && then.start === p.start ? Math.max(0, p.cpuMs - then.cpuMs) : p.cpuMs;
};

/** Percent of one core, between the listings. */
export const share = (before: LoadSample, now: LoadSample, p: LoadProcess): number =>
  (usedMs(before.table, p) / Math.max(1, now.at - before.at)) * 100;

/**
 * The pids worth a question of their own: those that weigh something together
 * with all below them (a browser is many small processes). A `ps -p` costs as
 * much as the whole listing, and on a busy Mac there are new small helpers at
 * every look, most of them gone before the answer.
 */
export const weightyPids = (before: LoadSample, now: LoadSample): Set<number> => {
  const sums = new Map<number, { cpu: number; rssKb: number }>();
  for (const p of now.table.values()) {
    const cpu = share(before, now, p);
    const seen = new Set<number>();
    for (let q: LoadProcess | undefined = p; q && q.pid > 1 && !seen.has(q.pid); q = now.table.get(q.ppid)) {
      seen.add(q.pid);
      const sum = sums.get(q.pid) ?? { cpu: 0, rssKb: 0 };
      sums.set(q.pid, { cpu: sum.cpu + cpu, rssKb: sum.rssKb + p.rssKb });
    }
  }
  return new Set([...sums].filter(([, s]) => s.rssKb >= 30 * 1024 || s.cpu >= 2).map(([pid]) => pid));
};

/** The interpreters to ask what they run: only those that weigh something themselves. */
export const pidsToName = (before: LoadSample, now: LoadSample): number[] =>
  [...now.table.values()]
    .filter((p) => INTERPRETER.test(programName(p.comm)) && (p.rssKb >= 30 * 1024 || share(before, now, p) >= 2))
    .map((p) => p.pid);

type Weight = { cpu: number; rssKb: number };
const byCpu = (a: Weight, b: Weight): number => Math.round(b.cpu) - Math.round(a.cpu) || b.rssKb - a.rssKb;
const byMemory = (a: Weight, b: Weight): number => b.rssKb - a.rssKb;

export const composeLoad = (
  before: LoadSample,
  now: LoadSample,
  roots: readonly SessionRoot[],
  facts: {
    /** The session a process's environment names, for the pids of `pidsToAsk`. */
    sessionOfPid: (pid: number) => string | null;
    oneShots?: readonly SessionRoot[];
    serviceOf?: (pid: number) => string | null;
    /** What an interpreter runs, for the pids of `pidsToName`. */
    scriptOf?: (pid: number) => string | null | undefined;
    incomplete?: boolean;
  },
  /** What "heaviest first" means, for the sessions and for the programs of each. */
  heaviestBy: 'cpu' | 'memory' = 'cpu',
  programLimit = 6,
): LoadReport => {
  const heavier = heaviestBy === 'cpu' ? byCpu : byMemory;
  const owners = ownersOf(now.table, roots, facts.sessionOfPid, facts.oneShots, facts.serviceOf);
  const groups = new Map<string, { sum: TreeLoad; byName: Map<string, ProgramLoad>; adopted: number; pids: number[] }>();
  const groupOf = (key: string) => {
    let g = groups.get(key);
    if (!g) {
      g = { sum: { cpu: 0, rssKb: 0, processes: 0, programs: [] }, byName: new Map(), adopted: 0, pids: [] };
      groups.set(key, g);
    }
    return g;
  };
  const cpuOf = (p: LoadProcess) => share(before, now, p);
  for (const p of now.table.values()) {
    const owner = owners.get(p.pid) ?? null;
    const within = owner && 'service' in owner ? owner.service : undefined;
    const g = groupOf(owner === null || 'service' in owner ? 'rest' : 'left' in owner ? `left ${owner.left}` : `pid ${owner.root.pid}`);
    const cpu = cpuOf(p);
    const name = programName(p.comm, facts.scriptOf?.(p.pid));
    const key = `${within ?? ''}\0${name}`;
    const program = g.byName.get(key) ?? { name, ...(within ? { within } : {}), processes: 0, cpu: 0, rssKb: 0 };
    g.byName.set(key, program);
    for (const sum of [g.sum, program]) {
      sum.cpu += cpu;
      sum.rssKb += p.rssKb;
      sum.processes += 1;
    }
    if (owner && 'root' in owner && owner.adopted) g.adopted += 1;
    if (owner && 'left' in owner) g.pids.push(p.pid);
  }
  const treeOf = (key: string): TreeLoad => {
    const g = groupOf(key);
    return { ...g.sum, programs: [...g.byName.values()].sort(heavier).slice(0, programLimit) };
  };
  return {
    seconds: Math.max(1, now.at - before.at) / 1000,
    newPerSecond: newPerSecond(before, now),
    sessions: roots
      .filter((r) => now.table.has(r.pid))
      .map((r) => {
        const own = now.table.get(r.pid) as LoadProcess;
        return {
          ...treeOf(`pid ${r.pid}`),
          pid: r.pid,
          sessionId: r.sessionId,
          own: { cpu: cpuOf(own), rssKb: own.rssKb },
          adopted: groupOf(`pid ${r.pid}`).adopted,
        };
      })
      .sort(heavier),
    leftBehind: [...groups.keys()]
      .filter((k) => k.startsWith('left '))
      .map((k) => ({ ...treeOf(k), sessionId: k.slice('left '.length), pids: groupOf(k).pids }))
      .sort(heavier),
    rest: treeOf('rest'),
    incomplete: facts.incomplete ?? false,
  };
};
