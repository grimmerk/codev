/**
 * The pure half of the Rex terminal (rex.ts): which processes are Rex, what
 * a program's environment says about its pane, and how the `rex` CLI's JSON
 * answers read. No child processes, no fs.
 *
 * Rex (a macOS terminal, `com.superlogical.rex`) has two processes:
 * a server that owns every terminal, and the app, a client that shows them.
 * In its words a session holds windows (tabs), a window holds blocks (panes).
 * Measured with Rex 1.0.1 / 1.0.2, API revision 31. CodeV uses the CLI with
 * `--json` here: it finds the user's server, and its forms are for scripts.
 * Only the live view (src/rex-live) talks to the server's socket.
 */

export const REX_BUNDLE_ID = 'com.superlogical.rex';

/** Under the home folder: where the Rex app installs the server and its CLI. */
export const REX_CLI_IN_HOME =
  'Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex';

/**
 * A Rex process, by the path `ps` prints: the server (every terminal is its
 * descendant) or the app. The version folder in the server's path varies.
 */
export const isRexProcess = (comm: string): boolean =>
  comm.endsWith('/Rex Server.app/Contents/MacOS/rex') || comm.endsWith('/Rex.app/Contents/MacOS/Rex');

/** Where a program runs: its pane, and the server that owns it. */
export interface RexPlace {
  block: string;
  /** `unix://…`; absent when the program does not say (the default server). */
  server?: string;
}

const BLOCK_ID = /^block:[0-9a-f-]{36}$/i;

/**
 * The value of `name` in `ps eww` output: the command line, then the
 * environment, all separated by single spaces. The LAST match counts, so a
 * command line that merely contains `REX_BLOCK=…` (a prompt typed on it) does
 * not win over the environment behind it.
 */
const lastValue = (line: string, name: string): string | undefined => {
  let value: string | undefined;
  for (const m of line.matchAll(new RegExp(`(?:^|\\s)${name}=(\\S*)`, 'g'))) value = m[1];
  return value;
};

/**
 * The pane of a program, from `ps eww -o command= -p <pid>`. Rex gives every
 * terminal `REX_BLOCK` (it stays right when the tab moves to another session)
 * and `REX_SERVER`. Only a local server is accepted: the program is a process
 * of this Mac. Everything else in the line is ignored and never kept.
 */
export const parseRexPlace = (psLine: string): RexPlace | null => {
  const block = lastValue(psLine, 'REX_BLOCK');
  if (!block || !BLOCK_ID.test(block)) return null;
  const server = lastValue(psLine, 'REX_SERVER');
  if (server === undefined || server === '') return { block };
  return server.startsWith('unix://') ? { block, server } : null;
};

const parse = (json: string): any => {
  try {
    return JSON.parse(json) ?? null;
  } catch {
    return null;
  }
};
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** What a script of rex-scripts.ts answered, or `rex client ls --json`; a field of another shape is as if missing. */
export interface Answer {
  session: string | null;
  window: string | null;
  block: string | null;
  /** Tabs in the session. */
  tabs: number;
  /** The program Rex started in the pane. */
  root: number | null;
  clients: unknown;
  /** What stopped the script. */
  error: string | null;
  /** The app would not go there. */
  refused: string | null;
}

export const UNREADABLE = 'an answer CodeV cannot read';

export const parseAnswer = (json: string): Answer => {
  const o = parse(json);
  const block = str(o?.block);
  return {
    session: str(o?.session),
    window: str(o?.window),
    block: block && BLOCK_ID.test(block) ? block : null,
    tabs: Number.isInteger(o?.tabs) ? o.tabs : 0,
    root: Number.isInteger(o?.root) && o.root > 1 ? o.root : null,
    clients: o?.clients,
    error: o && typeof o === 'object' ? str(o.error) : UNREADABLE,
    refused: str(o?.refused),
  };
};

/** A connected Rex app: its id, the process that connected, and the sessions it is attached to. */
export interface RexApp {
  clientId: string;
  pid: number;
  sessions: string[];
}

/**
 * The macOS apps among the connected clients. An iPhone or a CLI is another
 * platform or kind; whether the app runs on THIS Mac is the caller's check
 * (its pid must be a Rex process here).
 */
export const appsOfClients = (clients: unknown): RexApp[] =>
  list(clients).flatMap((c) => {
    const clientId = str(c?.client_id);
    const pid = c?.principal?.pid;
    return clientId && c?.info?.kind === 'app' && c?.info?.platform === 'macos' && Number.isInteger(pid) && pid > 1
      ? [{ clientId, pid, sessions: list(c.session_ids).flatMap((s) => str(s) ?? []) }]
      : [];
  });

/** Whether `pid` is `root` or runs below it, from `ps -axo pid=,ppid=`. */
export const runsBelow = (psPairs: string, pid: number, root: number): boolean => {
  const parents = new Map<number, number>();
  for (const line of psPairs.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) parents.set(Number(m[1]), Number(m[2]));
  }
  const seen = new Set<number>();
  for (let p: number | undefined = pid; p && !seen.has(p); p = parents.get(p)) {
    if (p === root) return true;
    seen.add(p);
  }
  return false;
};
