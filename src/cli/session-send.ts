/**
 * `codev session send` and `codev session threads` — plain-text messages
 * between Claude Code sessions and Codex threads that are already running in
 * the user's own terminals, across every Claude account and Codex home CodeV
 * knows. Design and the reasons behind it: docs/session-send-design.md.
 *
 *   Claude target → one JSON line to the session's peer socket
 *                   (`messagingSocketPath` in <config dir>/sessions/<pid>.json),
 *                   the door Claude Code documents for "a script or hook to
 *                   post into a session".
 *   Codex target  → the target thread's OWN home's app-server daemon:
 *                   `codex queue` (the next turn; an idle thread starts it at once);
 *                   `--steer` → `turn/steer` into the running turn.
 *
 * Every message carries a one-line header naming the sender and an address
 * the receiver can hand straight back to `codev session send`.
 *
 * The pure parts (target syntax, routing decision, envelope, sender) are
 * exported and tested; everything that touches a socket, a process or the
 * file system comes in through `SendDeps`.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

import { execFile } from 'child_process';

import { childEnv } from './child-env';
import { CodexRpc, connectCodexRpc, resolveControlSocket } from './codex-rpc';
import { addScheduled, defaultScheduleDir, parseAt, pidAlive, replaceKeyed, runnerStatus } from './scheduled-send';
import { isFullSessionId } from './session-identity';
import { goesOnAs, type Registration } from './session-self';

// ---------------------------------------------------------------------------
// Target syntax
// ---------------------------------------------------------------------------

export type SendTarget =
  /** A Claude session by its peer address (what a reply-to carries). */
  | { kind: 'claude-uds'; socketPath: string }
  /** A Claude session by title or id — the `codev session show` resolver. */
  | { kind: 'claude'; query: string }
  /**
   * A Codex thread. `label` names a Codex account; `home` an explicit
   * CODEX_HOME not in the registry; `dir` a project folder (the home then
   * comes from the account rule); `thread` an id, id prefix or thread name.
   */
  | {
      kind: 'codex';
      label?: string;
      home?: string;
      dir?: string;
      thread?: string;
    };

const LABEL_RE = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
export const looksLikePath = (s: string): boolean =>
  s.startsWith('/') || s.startsWith('~') || s.startsWith('.');

/**
 * Parse a send target:
 *   uds:/tmp/cc-socks/123.sock     a Claude session's peer address
 *   claude:<title | id>            a Claude session (the prefix is optional)
 *   <title | id>                   a Claude session
 *   codex:<label>/<thread>         a thread in that Codex account's home
 *   codex:<thread>                 a thread in any known home (id, id prefix, name)
 *   codex:<dir>                    the one running thread whose folder is <dir>,
 *                                  in the home the account rule picks for it
 *   codex:home=<abs home>:<thread> a thread in a home CodeV's registry lacks
 * Pure.
 */
export const parseTarget = (raw: string): SendTarget | { error: string } => {
  const t = raw.trim();
  if (!t) return { error: 'give a target' };
  if (t.startsWith('uds:')) {
    const p = t.slice(4);
    return path.isAbsolute(p)
      ? { kind: 'claude-uds', socketPath: p }
      : { error: `"${t}": a uds: address names an absolute socket path` };
  }
  if (t.startsWith('claude:')) {
    const q = t.slice(7).trim();
    return q ? { kind: 'claude', query: q } : { error: 'claude: needs a title or id' };
  }
  if (!t.startsWith('codex:')) return { kind: 'claude', query: t };
  const rest = t.slice(6);
  if (!rest) return { error: 'codex: needs a thread, <label>/<thread> or a folder' };
  if (rest.startsWith('home=')) {
    const body = rest.slice(5);
    const colon = body.lastIndexOf(':');
    const home = colon > 0 ? body.slice(0, colon) : '';
    const thread = colon > 0 ? body.slice(colon + 1) : '';
    if (!home || !path.isAbsolute(home) || !thread) {
      return { error: `"${t}": write codex:home=<absolute CODEX_HOME>:<thread>` };
    }
    return { kind: 'codex', home, thread };
  }
  if (looksLikePath(rest)) return { kind: 'codex', dir: rest };
  const slash = rest.indexOf('/');
  if (slash > 0) {
    const label = rest.slice(0, slash);
    const thread = rest.slice(slash + 1);
    if (!LABEL_RE.test(label)) return { error: `"${label}" is not a Codex account label` };
    if (!thread) return { error: `"${t}": name the thread after the slash` };
    return { kind: 'codex', label, thread };
  }
  return { kind: 'codex', thread: rest };
};

// ---------------------------------------------------------------------------
// Codex threads
// ---------------------------------------------------------------------------

export interface CodexHome {
  /** The registry label, `default` for an unregistered ~/.codex, or `home`. */
  label: string;
  /** Realpath of the CODEX_HOME. */
  home: string;
  /** True when the label is not a registry label (address uses home=). */
  unregistered?: boolean;
}

export interface CodexThread {
  home: CodexHome;
  id: string;
  name: string | null;
  cwd: string;
  /** idle · active · notLoaded · systemError */
  status: string;
  /** For an active thread: waitingOnApproval / waitingOnUserInput. */
  activeFlags: string[];
  preview: string;
  updatedAt: number;
  /**
   * A thread Codex keeps in memory only — the TUI's short-lived helper that
   * names a new thread ("temporary-structured-…", no rollout file, unloaded
   * ~60 s later; study 2026-12-22). Always hidden from target resolution;
   * `threads --all` lists them.
   */
  ephemeral?: boolean;
  /** `user` or `subagent` (Codex's threadSource); null when not reported. */
  threadSource?: string | null;
  /** The client that started it: codex-tui, codex_exec, the desktop app…; null when not reported. */
  originator?: string | null;
}

/** The address another session sends to, to reach this thread. Pure. */
export const codexAddress = (h: CodexHome, threadId: string): string =>
  h.unregistered ? `codex:home=${h.home}:${threadId}` : `codex:${h.label}/${threadId}`;

// Four or more hex digits, hyphens allowed between them: `----` is not a prefix.
const isUuidPrefix = (s: string): boolean =>
  /^[0-9a-f-]+$/i.test(s) && s.replace(/-/g, '').length >= 4;

/** Threads `spec` names: an exact id, else a unique id prefix or names (case ignored). Pure. */
export const matchThreads = (spec: string, threads: CodexThread[]): CodexThread[] => {
  const q = spec.trim().toLowerCase();
  const exact = threads.filter((t) => t.id.toLowerCase() === q);
  if (exact.length) return exact;
  const byName = threads.filter((t) => (t.name || '').trim().toLowerCase() === q);
  const byPrefix = isUuidPrefix(q)
    ? threads.filter((t) => t.id.toLowerCase().replace(/-/g, '').startsWith(q.replace(/-/g, '')))
    : [];
  return [...new Map([...byName, ...byPrefix].map((t) => [`${t.home.home}\0${t.id}`, t])).values()];
};

export type ThreadPick =
  | { ok: true; thread: CodexThread }
  | { ok: false; reason: 'none' | 'ambiguous' | 'no-home'; message: string; matches?: CodexThread[] };

const realOrSelf = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

const expandTilde = (p: string): string =>
  p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;

/**
 * Choose the thread a codex target means, from the running threads of every
 * reachable home. `preferred` is the home the account rule
 * (`codev account codex which`) picks: for a folder target it is the only
 * home looked in; for a bare thread name it wins over the others. Pure
 * apart from realpath on folders.
 */
export const pickThread = (
  target: Extract<SendTarget, { kind: 'codex' }>,
  threads: CodexThread[],
  preferred: CodexHome | null,
  cwd: string,
): ThreadPick => {
  const one = (list: CodexThread[], what: string): ThreadPick =>
    list.length === 1
      ? { ok: true, thread: list[0] }
      : list.length === 0
        ? { ok: false, reason: 'none', message: `no running Codex thread matches ${what}` }
        : {
            ok: false,
            reason: 'ambiguous',
            message: `${list.length} running Codex threads match ${what}; use codex:<label>/<thread id>`,
            matches: list,
          };
  if (target.label !== undefined || target.home !== undefined) {
    const inHome = threads.filter((t) =>
      target.home !== undefined
        ? t.home.home === realOrSelf(target.home)
        : t.home.label === target.label,
    );
    return one(matchThreads(target.thread as string, inHome), `"${target.thread}" in that home`);
  }
  if (target.dir !== undefined) {
    if (!preferred) {
      return {
        ok: false,
        reason: 'no-home',
        message:
          'no Codex account rule applies to that folder (codev account codex which); ' +
          'name the account: codex:<label>/<thread>',
      };
    }
    const dir = realOrSelf(path.resolve(cwd, expandTilde(target.dir)));
    const inDir = threads.filter(
      (t) => t.home.home === preferred.home && realOrSelf(t.cwd) === dir,
    );
    return one(inDir, `folder ${dir} in Codex account "${preferred.label}"`);
  }
  const all = matchThreads(target.thread as string, threads);
  if (preferred) {
    const mine = all.filter((t) => t.home.home === preferred.home);
    if (mine.length) return one(mine, `"${target.thread}" in Codex account "${preferred.label}"`);
  }
  return one(all, `"${target.thread}"`);
};

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

export type CodexAction =
  | { action: 'start' }
  | { action: 'queue' }
  | { action: 'steer'; turnId: string }
  | { action: 'refuse'; why: string };

/**
 * How to deliver into a Codex thread, from its status and (for --steer) its
 * in-progress turn. Idle → a new turn (runSendCli delivers it through
 * `codex queue`, see there). Busy → queue as the next turn, or
 * with --steer join the running turn — but never while the turn waits on
 * an approval or a question: a message is not an answer to either. Pure.
 */
export const decideCodexAction = (
  status: string,
  activeFlags: string[],
  steer: boolean,
  inProgressTurnId: string | null,
): CodexAction => {
  if (status === 'notLoaded') {
    return { action: 'refuse', why: 'the thread is not running (not loaded in its daemon)' };
  }
  if (status === 'systemError') {
    return { action: 'refuse', why: 'the thread is in a system-error state' };
  }
  if (status === 'idle') return { action: 'start' };
  if (status !== 'active') return { action: 'refuse', why: `unknown thread status "${status}"` };
  if (!steer) return { action: 'queue' };
  const waiting = activeFlags.find((f) => f === 'waitingOnApproval' || f === 'waitingOnUserInput');
  if (waiting) {
    return {
      action: 'refuse',
      why: `the running turn is ${waiting === 'waitingOnApproval' ? 'waiting for an approval' : 'waiting for an answer'}; send without --steer to queue it as the next turn`,
    };
  }
  return inProgressTurnId
    ? { action: 'steer', turnId: inProgressTurnId }
    : { action: 'queue' };
};

// ---------------------------------------------------------------------------
// Sender and envelope
// ---------------------------------------------------------------------------

export interface Sender {
  kind: 'claude' | 'codex' | 'terminal';
  name: string;
  /** What the receiver passes back to `codev session send`; null when none. */
  replyTo: string | null;
}

/**
 * Who is sending, from the calling process's environment: a Claude Code
 * session exports its own peer socket (CLAUDE_CODE_MESSAGING_SOCKET); a
 * Codex shell command gets CODEX_THREAD_ID (and CODEX_HOME when not the
 * default). Anything else is a plain terminal with no reply address.
 * `--from-name` overrides the display name only, never the address.
 */
export const senderFrom = (
  env: Record<string, string | undefined>,
  opts: {
    isSocket: (p: string) => boolean;
    claudeName: (sessionId: string | undefined) => string | null;
    codexHomeOf: (home: string) => CodexHome;
    defaultCodexHome: string;
    nameOverride?: string;
  },
): Sender => {
  // Codex first: CODEX_THREAD_ID is set only by Codex, for the commands it
  // runs, while a Codex started from inside a Claude session (the Codex
  // plugin, a Bash call) inherits that session's CLAUDE_CODE_* variables —
  // with both present, the command was run by Codex.
  const thread = env.CODEX_THREAD_ID;
  if (thread) {
    const home = opts.codexHomeOf(realOrSelf(expandTilde(env.CODEX_HOME || opts.defaultCodexHome)));
    return {
      kind: 'codex',
      name: opts.nameOverride || `Codex thread ${thread.slice(0, 8)} (${home.label})`,
      replyTo: codexAddress(home, thread),
    };
  }
  const sock = env.CLAUDE_CODE_MESSAGING_SOCKET;
  if (sock && path.isAbsolute(sock) && opts.isSocket(sock)) {
    const sid = env.CLAUDE_CODE_SESSION_ID;
    return {
      kind: 'claude',
      name:
        opts.nameOverride ||
        opts.claudeName(sid) ||
        (sid ? `Claude session ${sid.slice(0, 8)}` : 'a Claude session'),
      replyTo: `uds:${sock}`,
    };
  }
  return { kind: 'terminal', name: opts.nameOverride || 'a terminal', replyTo: null };
};

const shellSingleQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * What the receiver reads: a header line, the text, and — when there is a
 * reply address and a reply is wanted — the exact command to answer with.
 * The header says plainly that this is from another agent, not the user.
 * Pure.
 */
export const renderEnvelope = (
  text: string,
  sender: Sender,
  messageId: string,
  wantsReply: boolean,
  sendCommand = 'codev session send',
  viaMcpTool = false,
): string => {
  const head =
    `[codev message from ${sender.name} — another agent, not your user · id ${messageId.slice(0, 8)}` +
    (sender.replyTo ? ` · reply-to ${sender.replyTo}` : ' · no reply address') +
    (wantsReply ? '' : ' · no reply needed') +
    ']';
  const command = sender.replyTo
    ? `${sendCommand} ${shellSingleQuote(sender.replyTo)} "<your answer>"`
    : '';
  // A Codex receiver whose home runs the codev MCP server answers through
  // its `send` tool: the shell command is blocked by Codex's sandbox (§ 7b).
  const tail =
    sender.replyTo && wantsReply
      ? viaMcpTool
        ? `\n[to answer: call the codev MCP tool \`send\` with to=${JSON.stringify(sender.replyTo)} and your answer as text` +
          ` (without that tool: ${command})]`
        : `\n[to answer: ${command}]`
      : '';
  return `${head}\n${text}${tail}`;
};

/**
 * This very CLI as an absolute command line ending in `send`, for the reply
 * hint of a message to a Codex thread: `codev` is a shell function that
 * ~/.zshrc defines, and Codex runs its commands in a shell that does not
 * read ~/.zshrc (measured: `type codev` → "codev not found"), while a Claude
 * Code Bash tool does. Null when run from source (ts-node). Pure.
 */
export const selfSendCommand = (
  argv: string[],
  execPath: string,
  isElectron: boolean,
): string | null => {
  // Through an npm bin link the script is an extensionless `codev`: its target is the .js.
  const script = argv[1] ? realOrSelf(argv[1]) : argv[1];
  if (!script || !path.isAbsolute(script) || !script.endsWith('.js')) return null;
  const words = path.basename(script) === 'codev-session.js' ? 'send' : 'session send';
  return (
    (isElectron ? 'ELECTRON_RUN_AS_NODE=1 ' : '') +
    `${shellSingleQuote(execPath)} ${shellSingleQuote(script)} ${words}`
  );
};

/**
 * One line for a Claude peer socket. Shape taken from what Claude Code
 * itself writes (study measured it; the schema is versioned `msgV: 1` but
 * not documented). No auth line: the token a session exports is for its own
 * children, and must never be written to another session's socket.
 * `from` is set only for a Claude sender — it is a peer address, and the
 * receiver's own SendMessage replies to it. Pure.
 */
export const claudePeerLine = (content: string, sender: Sender, messageId: string): string =>
  JSON.stringify({
    msgV: 1,
    msg_id: messageId,
    type: 'user',
    message: { role: 'user', content },
    priority: 'next',
    // Shown by the receiver as "Message from @<name>"; a claim, like the
    // name Claude Code's own SendMessage sends.
    name: sender.name,
    ...(sender.kind === 'claude' && sender.replyTo ? { from: sender.replyTo } : {}),
  }) + '\n';

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------

/** Write one line to a Unix socket and close; rejects on error or timeout. */
export const writeSocketLine = (socketPath: string, line: string, timeoutMs = 5000): Promise<void> =>
  new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`no answer from ${socketPath} within ${timeoutMs} ms`));
    }, timeoutMs);
    sock.on('connect', () => {
      sock.end(line, () => {
        clearTimeout(timer);
        // Written and flushed: do not wait for a peer that keeps its side open.
        sock.destroy();
        resolve();
      });
    });
    sock.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });

/** Environment for a `codex` child on `home`: nothing that would override the home's login. */
export const codexChildEnv = (
  base: Record<string, string | undefined>,
  home: string,
): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(childEnv(base))) {
    if (v === undefined) continue;
    if (k === 'CODEX_ACCESS_TOKEN' || k === 'CODEX_API_KEY' || k === 'OPENAI_API_KEY') continue;
    env[k] = v;
  }
  env.CODEX_HOME = home;
  return env;
};

/** The `codex` binary: on PATH, else the standalone installer's link. */
export const findCodexBinary = (env: Record<string, string | undefined>): string | null => {
  const dirs = (env.PATH || '').split(':').filter(Boolean);
  dirs.push(path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin');
  for (const d of dirs) {
    const p = path.join(d, 'codex');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      // next
    }
  }
  return null;
};

/** `codex queue --thread <id> --message <text>` on `home`. */
export const runCodexQueue = (
  home: string,
  threadId: string,
  text: string,
  env: Record<string, string | undefined> = process.env,
): Promise<string> =>
  new Promise((resolve, reject) => {
    const bin = findCodexBinary(env);
    if (!bin) {
      reject(new Error('codex is not on PATH (needed to queue into a busy thread)'));
      return;
    }
    execFile(
      bin,
      ['queue', '--thread', threadId, '--message', text],
      { env: codexChildEnv(env, home), timeout: 20000 },
      (e, stdout, stderr) => {
        if (e) reject(new Error((stderr || e.message).trim()));
        else resolve(String(stdout).trim());
      },
    );
  });

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

/** Every loaded thread of one home, read from its daemon. */
export const listHomeThreads = async (
  rpc: CodexRpc,
  home: CodexHome,
  /** Told the id of a loaded thread whose details could not be read. */
  onUnread?: (id: string) => void,
): Promise<CodexThread[]> => {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const page = asRecord(
      await rpc.request('thread/loaded/list', cursor ? { cursor } : {}),
    );
    for (const id of Array.isArray(page.data) ? page.data : []) {
      if (typeof id === 'string') ids.push(id);
    }
    cursor = typeof page.nextCursor === 'string' ? page.nextCursor : null;
  } while (cursor);
  const out: CodexThread[] = [];
  for (const id of ids) {
    try {
      const t = asRecord(asRecord(await rpc.request('thread/read', { threadId: id })).thread);
      const st = asRecord(t.status);
      out.push({
        home,
        id,
        name: typeof t.name === 'string' && t.name ? t.name : null,
        cwd: typeof t.cwd === 'string' ? t.cwd : '',
        status: typeof st.type === 'string' ? st.type : 'unknown',
        activeFlags: Array.isArray(st.activeFlags) ? st.activeFlags.map(String) : [],
        preview: typeof t.preview === 'string' ? t.preview : '',
        updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : 0,
        ephemeral: t.ephemeral === true,
        threadSource: typeof t.threadSource === 'string' ? t.threadSource : null,
        originator: typeof t.originator === 'string' ? t.originator : null,
      });
    } catch {
      // Unloaded between the two calls, or the daemon was too slow: no telling which.
      onUnread?.(id);
    }
  }
  return out;
};

/** The id of the thread's in-progress turn, or null. */
export const inProgressTurn = async (rpc: CodexRpc, threadId: string): Promise<string | null> => {
  const r = asRecord(
    await rpc.request('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc' }),
  );
  const turns = Array.isArray(r.data) ? r.data : Array.isArray(r.turns) ? r.turns : [];
  const first = asRecord(turns[0]);
  return first.status === 'inProgress' && typeof first.id === 'string' ? first.id : null;
};

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/** A Claude session as `codev session show` resolved it. */
export interface ClaudeMatch {
  sessionId: string;
  title: string;
  account: string;
  sendTo: string | null;
  /** It went on in this background job, which does not run now. */
  goesOnIn?: string;
}

/** Why a message for a session that `←` moved to the background was not sent. Pure. */
const parkedNote = (name: string, job: string): string =>
  `send: "${name}" went on in the background (← was pressed in its tab) as ${job}, which does not run now; nothing was sent`;

export interface SendDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  env: Record<string, string | undefined>;
  cwd: () => string;
  /** `codev session show <query>`'s matches (the one resolver). */
  resolveClaude: (query: string) => ClaudeMatch[];
  /** Running Claude registrations, every account. */
  liveRegistrations: () => Registration[];
  /** Codex homes to look in: the registry's, plus ~/.codex. */
  codexHomes: () => CodexHome[];
  /** The home `codev account codex which` picks for the caller in `dir`; null for none. */
  preferredHome: (dir: string) => CodexHome | null;
  socketOf: (home: string) => string | null;
  connect: (socketPath: string) => Promise<CodexRpc>;
  writePeer: (socketPath: string, line: string) => Promise<void>;
  queue: (home: string, threadId: string, text: string) => Promise<string>;
  isSocket: (p: string) => boolean;
  newId: () => string;
  readStdin: () => Promise<string>;
  /** CODEX_HOME when the caller's environment has none; default ~/.codex. */
  defaultCodexHome?: string;
  /** The reply command for a Codex receiver (selfSendCommand); absent: `codev session send`. */
  codexReplyCommand?: string | null;
  /** True when that Codex home's config.toml starts the codev MCP server (codex-mcp-config.ts). */
  codexHasMcp?: (home: string) => boolean;
  /**
   * Why the last process listing failed (`ps` denied, as in Codex's
   * sandbox), or null when it ran. Absent: never failed.
   */
  listingFailure?: () => string | null;
  /** `--at`: the scheduled-send store (scheduled-send.ts); absent: the default for this environment. */
  scheduleDir?: string;
  /** The clock `--at` reads; absent: the system clock. */
  now?: () => Date;
  /** `--at`: the caller's Claude account label, stored so the app resolves `codex:<folder>` the same way. */
  callerAccount?: () => string | undefined;
  /**
   * The app's scheduled-send runner only: deliver to a running Claude
   * session as a real next turn when it is a background session with no
   * viewer (a hidden `claude --resume`, background-reply.ts). Null → not
   * such a session (or not now): the peer socket is used.
   */
  viaBackground?: (sessionId: string, content: string) => Promise<{ route: string; note: string; ok: boolean } | null>;
  /**
   * The app only: whether the session's transcript shows the message
   * (reply-arrival.ts). Absent: "written to its inbox" is all that is said.
   */
  arrived?: (sessionId: string, messageId: string, sentAt: number) => Promise<{ kind: string; why?: string }>;
}

/** How the app's runner calls runSendCli for a scheduled message. */
export interface SendOverrides {
  /** The sender recorded when it was scheduled (not this process's environment). */
  sender?: Sender;
  /** The scheduled message's id, so the envelope shows the id `scheduled` listed. */
  messageId?: string;
  /** A session may schedule a message to itself (a reminder, a resume). */
  allowSelf?: boolean;
}

export const SEND_USAGE = `codev session send <target> <text…> [--steer] [--no-reply] [--from-name <name>] [--pretty]
codev session send <target> - …           read the text from stdin
codev session send --at <time> [--key <k>] <target> <text…>
                                          store it; CodeV sends it at <time>
codev session scheduled [--all] | --cancel <id> | --now <id>
codev session threads [--codex <label>] [--home <dir>] [--all] [--pretty]

<target>:
  <title | id> | claude:<title | id>   a running Claude Code session (any account)
  uds:<socket path>                    a Claude session's peer address (a reply-to)
  codex:<label>/<thread>               a running thread in that Codex account's home
  codex:<thread>                       id, id prefix or thread name, any home
  codex:<folder>                       the one running thread in that folder, in the
                                       Codex account the account rule picks for it
                                       (as codev account codex which does, but for the
                                       Claude account this command runs under)
  codex:home=<CODEX_HOME>:<thread>     a home CodeV's registry does not list

Claude: written to the session's peer socket; it arrives as a message from
another agent (never as the user, never as an answer to a permission prompt).
A session in a bypass permission mode holds it until its user accepts.
Codex: queued as the thread's next turn (an idle thread starts it at once);
--steer → added to the running turn (refused while it waits on an approval or a
question).
Each message starts with a header naming the sender and a reply-to address.

--at <time>: HH:MM (today, or tomorrow once passed), +<n>m / +<n>h, or an ISO
date-time (2026-12-22T11:33, Z or +08:00 allowed). The message is stored, not
sent; the running CodeV app sends it when due (to a background Claude session
with no viewer, as a real next turn), or at its next start when it was not
running — more than 24 h late, it is not sent and is listed as expired. If its
Claude session is closed at that time, it waits, and is sent soon after that
session runs again, up to the same 24 h; no session is started.
--key <k>: replaces the pending scheduled send with the same key. The key
resume:<session id> says that the message will continue that session.
The target is resolved when it is due, not when it is scheduled.`;

const isFlag = (a: string) => a.startsWith('--');

/** Parse argv after `send`. Pure. */
export const parseSendArgs = (
  args: string[],
):
  | {
      target: string;
      text: string[];
      steer: boolean;
      noReply: boolean;
      pretty: boolean;
      fromName?: string;
      stdin: boolean;
      at?: string;
      key?: string;
    }
  | { help: true }
  | { error: string; pretty: boolean } => {
  let steer = false;
  let noReply = false;
  let pretty = false;
  let fromName: string | undefined;
  let at: string | undefined;
  let key: string | undefined;
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (a === '--steer') steer = true;
    else if (a === '--no-reply') noReply = true;
    else if (a === '--pretty') pretty = true;
    else if (a === '--from-name' || a.startsWith('--from-name=')) {
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : args[++i];
      if (!v) return { error: '--from-name needs a value', pretty };
      fromName = v;
    } else if (pos.length === 0 && (a === '--at' || a.startsWith('--at=') || a === '--key' || a.startsWith('--key='))) {
      // Only before the target, like the other options: after it, words are text.
      const name = a.startsWith('--at') ? '--at' : '--key';
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : args[++i];
      if (!v) return { error: `${name} needs a value`, pretty };
      if (name === '--at') at = v;
      else key = v;
    } else if (pos.length === 0 && (a === '--help' || a === '-h')) {
      // Only before the target: `send bob fix it with -h` is text, not help.
      return { help: true };
    } else if (pos.length === 0 && (isFlag(a) || (a.startsWith('-') && a !== '-'))) {
      return { error: `unknown option ${a}`, pretty };
    } else {
      // After the target, an unknown option-like word is part of the text.
      pos.push(a);
    }
  }
  const [target, ...text] = pos;
  if (!target) return { error: 'give a target and the text', pretty };
  const stdin = text.length === 1 && text[0] === '-';
  if (!stdin && text.join(' ').trim() === '') {
    return { error: 'give the text to send (or - to read stdin)', pretty };
  }
  if (key !== undefined && at === undefined) return { error: '--key goes with --at', pretty };
  if (at !== undefined && steer) return { error: '--steer cannot be scheduled (the turn it would steer is gone by then)', pretty };
  return {
    target,
    text: stdin ? [] : text,
    steer,
    noReply,
    pretty,
    fromName,
    stdin,
    ...(at !== undefined ? { at } : {}),
    ...(key !== undefined ? { key } : {}),
  };
};

const threadRow = (t: CodexThread) => ({
  address: codexAddress(t.home, t.id),
  codexAccount: t.home.label,
  codexHome: t.home.home,
  threadId: t.id,
  name: t.name,
  cwd: t.cwd,
  status: t.status,
  activeFlags: t.activeFlags,
  preview: t.preview.slice(0, 120),
  updatedAt: t.updatedAt ? new Date(t.updatedAt * 1000).toISOString() : null,
  originator: t.originator ?? null,
  threadSource: t.threadSource ?? null,
  ...(t.ephemeral ? { ephemeral: true } : {}),
});

/** Running threads of every reachable home (or the ones asked for). */
const collectThreads = async (
  deps: SendDeps,
  homes: CodexHome[],
  warn: (m: string) => void,
  includeEphemeral = false,
): Promise<CodexThread[]> => {
  const all: CodexThread[] = [];
  for (const h of homes) {
    const sock = deps.socketOf(h.home);
    if (!sock) continue; // no daemon: nothing of this home is running through it
    let rpc: CodexRpc | null = null;
    try {
      rpc = await deps.connect(sock);
      const listed = await listHomeThreads(rpc, h);
      all.push(...(includeEphemeral ? listed : listed.filter((t) => !t.ephemeral)));
    } catch (e) {
      warn(`Codex account "${h.label}": ${(e as Error).message}`);
    } finally {
      rpc?.close();
    }
  }
  return all;
};

/** `codev session threads …` */
export const runThreadsCli = async (args: string[], deps: SendDeps): Promise<number> => {
  const pretty = args.includes('--pretty');
  let label: string | undefined;
  let home: string | undefined;
  let all = false;
  const usage = SEND_USAGE.split('\n').find((l) => l.startsWith('codev session threads')) ?? SEND_USAGE;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--pretty') continue;
    if (a === '--all') {
      all = true;
      continue;
    }
    if (a === '--help' || a === '-h') {
      deps.out(SEND_USAGE);
      return 0;
    }
    if (a === '--codex' || a === '--home') {
      const v = args[++i];
      if (!v) {
        deps.err(`threads: ${a} needs a value\n\nUsage: ${usage}`);
        return 2;
      }
      if (a === '--codex') label = v;
      else home = v;
    } else {
      deps.err(`threads: unexpected argument "${a}"\n\nUsage: ${usage}`);
      return 2;
    }
  }
  let homes = deps.codexHomes();
  if (label) {
    homes = homes.filter((h) => h.label === label);
    if (!homes.length) {
      deps.err(`threads: no Codex account "${label}" (have: ${deps.codexHomes().map((h) => h.label).join(', ')})`);
      return 2;
    }
  }
  if (home) homes = [{ label: 'home', home: realOrSelf(expandTilde(home)), unregistered: true }];
  const warnings: string[] = [];
  const threads = await collectThreads(deps, homes, (m) => warnings.push(m), all);
  const noDaemon = homes.filter((h) => !deps.socketOf(h.home)).map((h) => h.label);
  if (!pretty) {
    deps.out(JSON.stringify({ threads: threads.map(threadRow), homesWithoutDaemon: noDaemon, warnings }));
    return 0;
  }
  for (const w of warnings) deps.err(w);
  if (!threads.length) deps.out('No running Codex threads found.');
  for (const t of threads) {
    const st = t.status === 'active' && t.activeFlags.length ? `active (${t.activeFlags.join(', ')})` : t.status;
    deps.out(
      `${codexAddress(t.home, t.id)}  ${st}  ${t.cwd}${t.name ? `  “${t.name}”` : ''}` +
        `${t.originator ? `  (${t.originator})` : ''}${t.ephemeral ? '  [ephemeral]' : ''}`,
    );
  }
  if (noDaemon.length) deps.out(`No daemon running (nothing reachable) in: ${noDaemon.join(', ')}`);
  return 0;
};

/** `codev session send …` */
export const runSendCli = async (args: string[], deps: SendDeps, over: SendOverrides = {}): Promise<number> => {
  const p = parseSendArgs(args);
  if ('help' in p) {
    deps.out(SEND_USAGE);
    return 0;
  }
  // The parsed flag: a `--pretty` after `--` is message text.
  const pretty = p.pretty;
  const fail = (code: number, message: string, extra: Record<string, unknown> = {}): number => {
    deps.err(pretty ? message : JSON.stringify({ error: message, ...extra }));
    return code;
  };
  if ('error' in p) return fail(2, `send: ${p.error}\n\n${SEND_USAGE}`);
  const target = parseTarget(p.target);
  if ('error' in target) return fail(2, `send: ${target.error}`);
  let text = p.text.join(' ');
  if (p.stdin) {
    text = (await deps.readStdin()).replace(/\s+$/, '');
    if (!text) return fail(2, 'send: stdin was empty');
  }

  const homes = deps.codexHomes();
  const sender = over.sender ?? senderFrom(deps.env, {
    isSocket: deps.isSocket,
    claudeName: (sid) => {
      if (!sid) return null;
      const reg = deps.liveRegistrations().find((r) => r.sessionId === sid);
      return reg?.name || null;
    },
    codexHomeOf: (h) =>
      homes.find((x) => x.home === h) ?? { label: 'home', home: h, unregistered: true },
    defaultCodexHome: deps.defaultCodexHome ?? path.join(os.homedir(), '.codex'),
    nameOverride: p.fromName,
  });
  const messageId = over.messageId ?? deps.newId();

  // --- --at: store it; the app sends it when due ----------------------------
  if (p.at !== undefined) {
    const now = deps.now ? deps.now() : new Date();
    const when = parseAt(p.at, now);
    if ('error' in when) return fail(2, `send: ${when.error}`);
    const dir = deps.scheduleDir ?? defaultScheduleDir();
    const account = deps.callerAccount?.();
    const entry = {
      v: 1 as const,
      id: messageId,
      target: p.target,
      text,
      dueAt: when.at.toISOString(),
      createdAt: now.toISOString(),
      creator: sender.name,
      sender,
      noReply: p.noReply,
      cwd: deps.cwd(),
      ...(p.key ? { key: p.key } : {}),
      ...(account ? { account } : {}),
    };
    try {
      addScheduled(dir, entry);
    } catch (e) {
      return fail(1, `send: could not store the scheduled send in ${dir}: ${(e as Error).message}`);
    }
    const keyed = p.key ? replaceKeyed(dir, p.key, messageId) : { cancelled: [], kept: messageId };
    const replaced = keyed.cancelled.filter((id) => id !== messageId);
    const runner = runnerStatus(dir, now, pidAlive);
    const note =
      (keyed.kept !== messageId ? `a newer send with the same key (${keyed.kept.slice(0, 8)}) replaced this one; ` : '') +
      (runner.running
        ? 'CodeV is running and will send it when due'
        : 'no CodeV is firing scheduled sends right now: it is sent when CodeV next runs (not at all if that is more than 24 h late)');
    const local = when.at.toLocaleString('sv-SE', { hour12: false }).slice(0, 16);
    deps.out(pretty
      ? `✓ scheduled ${messageId.slice(0, 8)} for ${local} → ${p.target}${replaced.length ? ` (replaced ${replaced.map((r) => r.slice(0, 8)).join(', ')})` : ''}; ${note}`
      : JSON.stringify({
          scheduled: true,
          id: messageId,
          dueAt: entry.dueAt,
          dueLocal: local,
          target: p.target,
          replaced,
          ...(keyed.kept !== messageId ? { supersededBy: keyed.kept } : {}),
          runner,
          note,
        }));
    return 0;
  }

  // A Claude receiver's Bash tool has the `codev` shell function; a Codex
  // shell does not, so a Codex receiver gets this CLI's absolute command.
  const content = renderEnvelope(text, sender, messageId, !p.noReply);
  const codexContentFor = (home: string): string =>
    renderEnvelope(
      text,
      sender,
      messageId,
      !p.noReply,
      deps.codexReplyCommand || undefined,
      deps.codexHasMcp?.(home) ?? false,
    );
  const done = (route: string, to: Record<string, unknown>, note: string): number => {
    // `sent`, not "delivered": for Claude it means the line reached the
    // session's socket (a session may still hold or refuse it); for Codex,
    // that the daemon or `codex queue` accepted it.
    const result = { sent: true, route, to, messageId, from: sender, note };
    deps.out(pretty ? `✓ ${note}` : JSON.stringify(result));
    return 0;
  };

  // --- Claude ---------------------------------------------------------------
  if (target.kind === 'claude' || target.kind === 'claude-uds') {
    if (p.steer) return fail(2, 'send: --steer is for Codex threads only');
    let socketPath: string;
    let label: string;
    let unverified = false;
    let sessionId: string;
    if (target.kind === 'claude-uds') {
      const running = deps.liveRegistrations();
      const listens = running.find((r) => r.messagingSocketPath === target.socketPath);
      const reg = listens && goesOnAs(listens, running);
      if (listens && !reg) return fail(1, parkedNote(listens.name || listens.sessionId, listens.parkedJobId as string));
      const blind = reg ? null : deps.listingFailure?.() ?? null;
      if (!reg && !(blind && deps.isSocket(target.socketPath))) {
        return fail(1, `send: no running Claude session listens on ${target.socketPath}` +
          (blind ? ` (and it is not a socket; ${blind})` : ''));
      }
      // `ps` denied (Codex's sandbox): whether the session runs is unknown,
      // not "no" — try the socket (only an existing socket) and let the
      // write say.
      socketPath = reg?.messagingSocketPath ?? target.socketPath;
      label = reg ? reg.name || reg.sessionId : target.socketPath;
      unverified = !reg;
      // No registration (unverified): no session id, so no background route.
      sessionId = reg ? reg.sessionId : '';
    } else {
      const matches = deps.resolveClaude(target.query);
      if (!matches.length) {
        // A closed session that was never prompted by hand (`claude --bg "…"`)
        // is in no history: a full id is a session all the same.
        return fail(1, `send: no Claude session matches "${target.query}"`,
          isFullSessionId(target.query) ? { notRunning: target.query.trim().toLowerCase() } : {});
      }
      const live = matches.filter((m) => m.sendTo);
      if (!live.length) {
        if (matches.length === 1 && matches[0].goesOnIn) return fail(1, parkedNote(target.query, matches[0].goesOnIn));
        if (matches.length > 1) {
          return fail(1, `send: none of the ${matches.length} sessions that match "${target.query}" is running; use one's id`, { matches });
        }
        return fail(1, `send: "${target.query}" is not running (no peer socket); ` +
          'codev session show gives its oneTurnCommand instead', { notRunning: matches[0].sessionId });
      }
      if (live.length > 1) {
        return fail(2, `send: ${live.length} running sessions match "${target.query}"; use one's id`, {
          matches: live,
        });
      }
      socketPath = (live[0].sendTo as string).slice(4);
      label = live[0].title || live[0].sessionId;
      sessionId = live[0].sessionId;
    }
    if (!over.allowSelf && socketPath === deps.env.CLAUDE_CODE_MESSAGING_SOCKET) {
      return fail(2, 'send: that is this session itself');
    }
    const toClaude = { kind: 'claude', name: label, sendTo: `uds:${socketPath}` };
    if (deps.viaBackground && sessionId) {
      let bg: Awaited<ReturnType<NonNullable<SendDeps['viaBackground']>>>;
      try {
        bg = await deps.viaBackground(sessionId, content);
      } catch (e) {
        return fail(1, `send: ${(e as Error).message}`);
      }
      if (bg) {
        if (!bg.ok) return fail(1, `send: ${bg.note}`, { route: bg.route, unsure: true });
        return done(bg.route, toClaude, bg.note);
      }
    }
    const sentAt = Date.now();
    try {
      await deps.writePeer(socketPath, claudePeerLine(content, sender, messageId));
    } catch (e) {
      // Nobody listened: it closed after the lookup, and nothing was written.
      const gone = ['ENOENT', 'ECONNREFUSED'].includes((e as NodeJS.ErrnoException).code ?? '');
      return fail(1, `send: could not write to ${socketPath}: ${(e as Error).message}${sandboxHint(e, deps.env)}`,
        gone && target.kind === 'claude' ? { notRunning: sessionId } : {});
    }
    const came = sessionId ? await deps.arrived?.(sessionId, messageId, sentAt) : undefined;
    if (came && came.kind !== 'arrived') {
      return fail(1, `send: written to the inbox of Claude session "${label}", but ` +
        (came.kind === 'not-seen'
          ? 'its transcript does not show the message (a session in a bypass mode holds it for its user)'
          : `whether it arrived cannot be told: ${came.why}`) + '; not sent again', { unsure: true });
    }
    return done('claude-peer', toClaude,
      came ? `Claude session "${label}" has it: its transcript shows the message` :
      unverified
        ? `written to the socket ${socketPath}; which session listens there was not checked (the process list could not be read)`
        : `written to the inbox of Claude session "${label}" (a session in a bypass mode holds it for its user; this does not mean it was read)`);
  }

  // --- Codex ----------------------------------------------------------------
  const searchHomes =
    target.home !== undefined
      ? [{ label: 'home', home: realOrSelf(expandTilde(target.home)), unregistered: true }]
      : target.label !== undefined
        ? homes.filter((h) => h.label === target.label)
        : homes;
  if (target.label !== undefined && !searchHomes.length) {
    return fail(2, `send: no Codex account "${target.label}" (have: ${homes.map((h) => h.label).join(', ')})`);
  }
  const warnings: string[] = [];
  const threads = await collectThreads(deps, searchHomes, (m) => warnings.push(m));
  const preferred =
    target.dir !== undefined
      ? deps.preferredHome(path.resolve(deps.cwd(), expandTilde(target.dir)))
      : target.label === undefined && target.home === undefined
        ? deps.preferredHome(deps.cwd())
        : null;
  const picked = pickThread(target, threads, preferred, deps.cwd());
  if (picked.ok === false) {
    for (const w of warnings) deps.err(pretty ? w : JSON.stringify({ warning: w }));
    return fail(picked.reason === 'ambiguous' ? 2 : 1, `send: ${picked.message}`, {
      ...(picked.matches ? { matches: picked.matches.map(threadRow) } : {}),
    });
  }
  const t = picked.thread;
  // Same id AND same home: ids are per home (codexAddress keeps the home).
  if (!over.allowSelf && sender.kind === 'codex' && sender.replyTo === codexAddress(t.home, t.id)) {
    return fail(2, 'send: that is this thread itself');
  }
  const sock = deps.socketOf(t.home.home);
  if (!sock) return fail(1, `send: the daemon of Codex account "${t.home.label}" stopped`);
  const to = { kind: 'codex', address: codexAddress(t.home, t.id), codexAccount: t.home.label, cwd: t.cwd };
  let rpc: CodexRpc | null = null;
  try {
    rpc = await deps.connect(sock);
    // Re-read now: the listing may be a few hundred ms old.
    const fresh = asRecord(asRecord(await rpc.request('thread/read', { threadId: t.id })).thread);
    const st = asRecord(fresh.status);
    const status = typeof st.type === 'string' ? st.type : t.status;
    const flags = Array.isArray(st.activeFlags) ? st.activeFlags.map(String) : [];
    const turnId = p.steer && status === 'active' ? await inProgressTurn(rpc, t.id) : null;
    const act = decideCodexAction(status, flags, p.steer, turnId);
    const codexContent = codexContentFor(t.home.home);
    const input = [{ type: 'text', text: codexContent }];
    switch (act.action) {
      case 'refuse':
        return fail(1, `send: ${act.why}`);
      case 'start':
        // Through `codex queue`, not `turn/start`: on a thread that became
        // busy since the status read, `turn/start` joins the running turn
        // (Codex treats it as a steer), while a queued message always waits
        // for the next turn — and on an idle thread the daemon starts that
        // turn at once (measured live: within ~2 s).
        rpc.close();
        rpc = null;
        await deps.queue(t.home.home, t.id, codexContent);
        return done('codex-queue-idle', to,
          `queued for Codex thread ${t.id.slice(0, 8)} (${t.home.label}), which was idle: it starts the turn now, or after the current one if it has just become busy`);
      case 'steer':
        await rpc.request('turn/steer', {
          threadId: t.id,
          expectedTurnId: act.turnId,
          input,
          clientUserMessageId: messageId,
        });
        return done('codex-steer', to, `added to the running turn of Codex thread ${t.id.slice(0, 8)} (${t.home.label})`);
      case 'queue': {
        rpc.close();
        rpc = null;
        await deps.queue(t.home.home, t.id, codexContent);
        return done('codex-queue', to,
          `queued as the next turn of busy Codex thread ${t.id.slice(0, 8)} (${t.home.label})`);
      }
    }
  } catch (e) {
    return fail(1, `send: ${(e as Error).message}${sandboxHint(e, deps.env)}`);
  } finally {
    rpc?.close();
  }
  return 1;
};

/**
 * What to add to an error that Codex's command sandbox caused: it denies
 * Unix-socket connects with EPERM (measured, codex 0.178). '' for any other
 * error. Pure.
 */
export const sandboxHint = (e: unknown, env: Record<string, string | undefined>): string => {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  if (code !== 'EPERM' && code !== 'EACCES') return '';
  // Codex sets CODEX_SANDBOX for the commands it sandboxes; CODEX_THREAD_ID
  // alone is not proof (the codev MCP server sets it and is not sandboxed).
  if (env.CODEX_SANDBOX) {
    return ' — the Codex sandbox blocked the socket. Answer with the codev MCP tool `send` ' +
      '(codev account codex mcp install <label> adds it), or run this command outside the sandbox';
  }
  return env.CODEX_THREAD_ID
    ? ' — permission denied on the socket (if this ran in a Codex sandbox, answer with the codev MCP tool `send`)'
    : ' — permission denied on the socket (a sandbox?)';
};

/** Real dependencies, minus the Claude resolver and account rule (codev-session supplies them). */
export const realSendDeps = (
  base: Pick<SendDeps, 'resolveClaude' | 'liveRegistrations' | 'codexHomes' | 'preferredHome'>,
): SendDeps => ({
  out: (l) => process.stdout.write(l + '\n'),
  err: (l) => process.stderr.write(l + '\n'),
  env: process.env,
  cwd: () => process.cwd(),
  ...base,
  socketOf: resolveControlSocket,
  connect: (s) => connectCodexRpc(s, { clientName: 'codev-session-send' }),
  writePeer: (s, line) => writeSocketLine(s, line),
  queue: (home, id, text) => runCodexQueue(home, id, text),
  isSocket: (p) => {
    try {
      return fs.statSync(p).isSocket();
    } catch {
      return false;
    }
  },
  newId: () => crypto.randomUUID(),
  codexReplyCommand: selfSendCommand(process.argv, process.execPath, Boolean(process.versions.electron)),
  readStdin: () =>
    new Promise((resolve) => {
      let data = '';
      process.stdin.setEncoding('utf-8');
      process.stdin.on('data', (c) => (data += c));
      process.stdin.on('end', () => resolve(data));
    }),
});
