/**
 * What each running session costs this Mac: CPU and memory of its `claude`
 * process and of everything below it (docs/session-load-design.md). Pure.
 *
 * The figure on `claude` alone hides the culprit: in one measured case it
 * said 3% while the tests and browsers the session had started used 242%.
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
 */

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
}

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

export const processKey = (p: Pick<LoadProcess, 'pid' | 'start'>): string => `${p.pid} ${p.start}`;

/** Also `claude bg-spare`, the background service's processes. */
const isClaude = (comm: string): boolean => /(^|\/)claude(\s|$)/.test(comm);

const INTERPRETER = /^(node|bun|deno|python[\d.]*|ruby|perl|java|sh|bash|zsh)$/i;
/** Options of those that take the next word. */
const WITH_VALUE = new Set(['-r', '--require', '--import', '--loader', '-W', '-X']);
const PLAIN_NAME = /^(index|main|cli|bin|run|server|start)$/;

/**
 * The script an interpreter runs, from its command line: `vitest`, `tsc`,
 * `make-build.sh`. Null when it runs none (`sh -c …`, a login shell). A name
 * to read, never the arguments: those can hold secrets.
 */
export const scriptName = (command: string): string | null => {
  const words = command.trim().split(/\s+/).slice(1);
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (/^-([a-zA-Z]*[cep]|-eval|-print)$/.test(word)) return null;
    if (word === '-m') return words[i + 1] ?? null;
    if (WITH_VALUE.has(word)) i++;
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
  if (isClaude(bare)) return 'claude';
  // The outermost bundle: a browser's helpers are the browser. Xcode's is also a folder of tools.
  const app = /(?:^|\/)([^/]+)\.app\/(?!Contents\/Developer\/)/.exec(bare);
  if (app) return app[1];
  // `node (vitest 3)`: the program names itself.
  const own = /^node \((\S+).*\)$/.exec(bare);
  if (own) return own[1];
  const base = (bare.startsWith('/') ? bare.slice(bare.lastIndexOf('/') + 1) : bare.split(' ').slice(0, 3).join(' '));
  return (INTERPRETER.test(base) && script) || base || '?';
};

export interface ProgramLoad {
  name: string;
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

export interface LoadReport {
  /** Between the two listings. */
  seconds: number;
  /** Highest CPU first, then memory. */
  sessions: SessionTreeLoad[];
  /** Started by a session that does not run now (or has another id since). */
  leftBehind: (TreeLoad & { sessionId: string; pids: number[] })[];
  /** Every other process of this Mac. */
  rest: TreeLoad;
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
 * below a terminal app is the person's own work. A `claude` without a parent is
 * Claude Code's background service: it serves many sessions, so whichever
 * started it says nothing.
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
  for (const p of table.values()) if (p.ppid === 1 && p.pid !== 1 && !SYSTEM.test(p.comm) && !isClaude(p.comm)) visit(p.pid);
  return [...asked];
};

/** The session named in one process's environment, from `ps eww -o command=`. */
export const sessionInEnvironment = (commandAndEnvironment: string): string | null =>
  / CLAUDE_CODE_SESSION_ID=([0-9a-f]{8}-[0-9a-f-]{27})(?: |$)/.exec(commandAndEnvironment)?.[1] ?? null;

type Owner = { root: SessionRoot; adopted: boolean } | { left: string } | null;

/** Whose each process is. */
export const ownersOf = (
  table: LoadTable,
  roots: readonly SessionRoot[],
  sessionOfPid: (pid: number) => string | null,
): Map<number, Owner> => {
  const byPid = new Map(roots.filter((r) => table.has(r.pid)).map((r) => [r.pid, r]));
  // Two processes can run one session: which of them started it is not known, the first stands for both.
  const byId = new Map([...byPid.values()].reverse().map((r) => [r.sessionId, r]));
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
      const named = owner === null && ask.has(pid) ? sessionOfPid(pid) : null;
      const home = named && byId.get(named);
      if (home) owner = { root: home, adopted: true };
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

const share = (before: LoadSample, now: LoadSample, p: LoadProcess): number =>
  (usedMs(before.table, p) / Math.max(1, now.at - before.at)) * 100;

/**
 * The interpreters worth asking what they run. Not every `sh`: asking costs
 * more than the listing itself, and most are gone before the answer.
 */
export const pidsToName = (before: LoadSample, now: LoadSample): number[] =>
  [...now.table.values()]
    .filter((p) => INTERPRETER.test(programName(p.comm)) && (p.rssKb >= 50 * 1024 || share(before, now, p) >= 2))
    .map((p) => p.pid);

const heavier = (a: { cpu: number; rssKb: number }, b: { cpu: number; rssKb: number }): number =>
  Math.round(b.cpu) - Math.round(a.cpu) || b.rssKb - a.rssKb;

export const composeLoad = (
  before: LoadSample,
  now: LoadSample,
  roots: readonly SessionRoot[],
  facts: {
    /** The session a process's environment names, for the pids of `pidsToAsk`. */
    sessionOfPid: (pid: number) => string | null;
    /** What an interpreter runs, for the pids of `pidsToName`. */
    scriptOf?: (pid: number) => string | null | undefined;
  },
  programLimit = 6,
): LoadReport => {
  const owners = ownersOf(now.table, roots, facts.sessionOfPid);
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
    const g = groupOf(owner === null ? 'rest' : 'left' in owner ? `left ${owner.left}` : `pid ${owner.root.pid}`);
    const cpu = cpuOf(p);
    const name = programName(p.comm, facts.scriptOf?.(p.pid));
    const program = g.byName.get(name) ?? { name, processes: 0, cpu: 0, rssKb: 0 };
    g.byName.set(name, program);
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
  };
};
