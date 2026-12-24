/**
 * What is actually running, and what it costs (issue #94; the LIVE half of
 * the saved-lists screen, issue #145).
 *
 * Two sources that do not agree, joined:
 *
 * - `ps` — every `claude` process the OS knows about, with memory, tty and
 *   uptime. Ground truth for "is it running", knows nothing about sessions.
 * - `~/.claude/sessions/<pid>.json` — Claude Code's own pid → sessionId
 *   registration. Knows the session, but is written at start and cleaned up
 *   on a best-effort basis, so it can be stale (pid dead) or missing (pid
 *   alive, no file). Measured 2026-09-05 on 33 real sessions: one of each.
 *
 * Saving "what is open" straight from the registration would therefore omit
 * one session and store one ghost — which is why this join exists rather
 * than a filter over the registrations. The pure pieces (`parsePsOutput`,
 * `isSessionProcess`, `joinLiveSessions`) are unit-tested against captured
 * output; `collectLiveSessions` wires them to the OS.
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { getScannableAccounts } from './accounts';
import { attachIdOf, branchedJobOriginalId, isBackgroundKind } from './background-session';
import {
  isInteractiveRegistration,
  isLive,
  readAllRegistrations,
  readProcessesAsync,
} from './cli/session-self';

export interface ClaudeProcess {
  pid: number;
  /** Resident set size in KB, as `ps` reports it on macOS. */
  rssKb: number;
  /** `null` when `ps` prints `??` — no controlling terminal. */
  tty: string | null;
  uptimeSec: number;
  /**
   * Start time as `ps -o lstart=` prints it under TZ=UTC LC_ALL=C, runs of
   * spaces squashed — the form of a registration's `procStart`. '' when the
   * listing had no start column.
   */
  startUtc: string;
  args: string;
}

export interface SessionRegistration {
  pid: number;
  sessionId: string;
  cwd: string;
  entrypoint: string;
  /** `ps -o lstart=` of the process that wrote the file, UTC; '' when absent. */
  procStart: string;
  accountLabel: string;
  accountDir: string;
  /** The anchor (~/.claude) account shows no account badge. */
  accountIsAnchor?: boolean;
  /** `interactive`, `bg` (a `claude --bg` session), …; absent when the file has none. */
  kind?: string;
  /** A background session's short id for `claude attach`; absent otherwise. */
  jobId?: string;
  /**
   * The session's name as Claude Code holds it. `claude attach` accepts part
   * of it, but a viewer is never tied by it (`backgroundForAttachTarget`).
   */
  name?: string;
}

export interface LiveSession {
  pid: number;
  /** Null for a running process no registration or argument identifies. */
  sessionId: string | null;
  cwd: string | null;
  rssKb: number;
  tty: string | null;
  uptimeSec: number;
  /** False when found only by `ps` — invisible to every registration-based view. */
  registered: boolean;
  entrypoint?: string;
  accountLabel?: string;
  accountIsAnchor?: boolean;
  /**
   * A terminal session whose terminal is gone (#94): registered as started
   * from a terminal (`entrypoint` `cli`), yet the process has no controlling
   * terminal any more. Measured on macOS: a process that outlives its
   * terminal keeps its tty while the shell that owns the tty is alive, and
   * shows `??` (and parent 1) once that shell is gone — so nothing can type
   * into it, although its status dot still says idle. Never set for VS Code
   * or Claude Desktop sessions, which never had a tty.
   */
  terminalGone?: boolean;
  /**
   * A background session (`claude --bg`, background-session.ts): its tty is
   * the daemon's pty, not a terminal tab, so nothing may match a tab to it.
   */
  background?: boolean;
  /** With `background`: the id `claude attach` takes. */
  attachId?: string;
  /**
   * With `background`: the job now runs a /branch copy, and this is the
   * short id of the session it was started as (`branchedJobOriginalId`).
   */
  branchedFrom?: string;
  /**
   * With `background`: a `claude attach` viewer of this session running in
   * a terminal tab — its process and tty. That tab is where the session can
   * be seen and typed into; absent when no viewer is attached.
   */
  viewer?: {
    pid: number;
    tty: string;
    /**
     * The terminal app the viewer runs in (`ghostty`, `iterm2`, …), filled
     * in by the app for the row badge; absent until detected.
     */
    terminal?: string;
  };
}

/**
 * What the machine as a whole is doing about memory, so the live view can
 * warn before the cursor starts to stutter. Measured the night this was
 * added: 42 `claude` processes at 5.1GB pushed a 32GB machine to 18GB of
 * swap and the compositor to 40–80% CPU; the number that said so first was
 * swap, not any process's RSS.
 */
export interface MemoryPressure {
  swapUsedMb: number;
  swapTotalMb: number;
  /**
   * `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical.
   * Never a placeholder: when either figure is unreadable the whole object
   * is absent (`parseMemoryPressure` returns null).
   */
  level: number;
}

export interface LiveSessionsReport {
  live: LiveSession[];
  /** Registered pids whose process is gone — a stale file, shown as a ghost by anything that trusts it. */
  staleRegistrations: { pid: number; sessionId: string; cwd: string }[];
  totalRssKb: number;
  measuredAt: number;
  /** Absent when `sysctl` could not be read; never guessed. */
  memory?: MemoryPressure;
}

/**
 * Parse the two lines `sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level`
 * prints, e.g. `total = 14336.00M  used = 13066.94M  free = 1221.06M  (encrypted)`
 * and `1`. Null when either is missing — a missing figure is not zero.
 */
export const parseMemoryPressure = (out: string): MemoryPressure | null => {
  const lines = out.split('\n').map((l) => l.trim());
  const swap = lines.find((l) => l.includes('used ='));
  const levelLine = lines.find((l) => /^\d+$/.test(l));
  if (!swap || !levelLine) return null;
  const num = (label: string): number | null => {
    const m = new RegExp(`${label} = ([0-9.]+)([KMG])`).exec(swap);
    if (!m) return null;
    const v = Number(m[1]);
    return m[2] === 'G' ? v * 1024 : m[2] === 'K' ? v / 1024 : v;
  };
  const used = num('used');
  const total = num('total');
  if (used === null || total === null) return null;
  return { swapUsedMb: used, swapTotalMb: total, level: Number(levelLine) };
};

/** `[[dd-]hh:]mm:ss` as `ps -o etime` prints it. */
export const parseEtime = (s: string): number => {
  const m = s.trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return 0;
  const [, d, h, min, sec] = m;
  return (
    (d ? Number(d) * 86400 : 0) +
    (h ? Number(h) * 3600 : 0) +
    Number(min) * 60 +
    Number(sec)
  );
};

/**
 * Output of `ps -Ao pid=,rss=,tdev=,etime=,lstart=,args=` (or `tty=`), one process per
 * line. `lstart` is five fields (`Tue Nov  3 07:06:18 2026`); a line without
 * them (the listing this replaced) still parses, with no start time — and a
 * registration can then never be tied to that process.
 */
export const parsePsOutput = (out: string): ClaudeProcess[] => {
  const procs: ClaudeProcess[] = [];
  for (const line of out.split('\n')) {
    const m = line.match(
      /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(?:([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+)?(.*)$/,
    );
    if (!m) continue;
    procs.push({
      pid: Number(m[1]),
      rssKb: Number(m[2]),
      tty: m[3] === '??' ? null : m[3],
      uptimeSec: parseEtime(m[4]),
      startUtc: m[5] ? m[5].replace(/\s+/g, ' ') : '',
      args: m[6].trim(),
    });
  }
  return procs;
};

/**
 * Subcommands that run under the `claude` binary but are not a session:
 * the background daemon and its pty hosts / spares, MCP serving, installers.
 * Measured 2026-09-05: four of the five "unregistered claude processes" were
 * these, which is how a count of orphans came out as 5 instead of 1.
 */
const NON_SESSION_SUBCOMMANDS = new Set([
  // A viewer of a background session (`claude attach <id|name>`): it has a
  // tty and runs the claude binary, but the session lives in the daemon.
  // Listed as its own process it was an unregistered "orphan" row; it is
  // tied to its session instead (`viewer`, see attachTargetOf).
  'attach',
  'daemon',
  'bg-pty-host',
  'bg-spare',
  'mcp',
  'update',
  'doctor',
  'install',
  'plugin',
  'plugins',
  'auth',
  'login',
  'logout',
  'config',
  'setup-token',
  'migrate-installer',
  'agents',
]);

/**
 * Flag-style invocations that run the `claude` binary without opening a
 * session: version / help / updater / MCP serving / the app helper. They
 * run in a terminal (so they have a tty) and exit within seconds, but a
 * `ps` taken in that window would otherwise count them as live.
 */
const NON_SESSION_FLAGS = new Set([
  // Print mode: a non-interactive one-shot, not something to list or save.
  '--print',
  '-p',
  '--version',
  '-v',
  '--help',
  '-h',
  '--update',
  '--install',
  '--mcp-serve',
  '--helper',
]);

const isClaudeBinary = (token: string): boolean =>
  path.basename(token) === 'claude' ||
  /\/share\/claude\/versions\/[^/]+$/.test(token) ||
  /ClaudeCode\.app\/Contents\/MacOS\/claude$/.test(token);

/**
 * A `claude` process that is (or could be) an interactive session.
 *
 * A one-shot flag ANYWHERE on the command line makes it a one-shot. An
 * earlier version walked only the leading options and stopped at the first
 * positional, which needed a list of every value-taking flag to stay right
 * and still broke on `ps` output, which drops shell quoting — `--add-dir
 * "/tmp/my dir" -p query` tokenises with the path split in two, and the
 * walk stopped before ever seeing `-p`. Scanning every token has one known
 * cost instead: an interactive session launched with an inline prompt that
 * contains a token exactly equal to a flag (`claude "explain -p"`) is
 * hidden from the live scope while it runs. That is rare, temporary, and
 * visible; a one-shot leaking into a saved list is a stale member forever.
 */
export const isSessionProcess = (p: ClaudeProcess): boolean =>
  isSessionArgs(p.args);

/** The same rule on a bare command line (`ps` COMMAND column). */
export const isSessionArgs = (args: string): boolean => {
  const tokens = args.split(/\s+/);
  if (!tokens[0] || !isClaudeBinary(tokens[0])) return false;
  const first = tokens[1];
  if (first && !first.startsWith('-') && NON_SESSION_SUBCOMMANDS.has(first)) {
    return false;
  }
  return !tokens.slice(1).some((t) => NON_SESSION_FLAGS.has(t));
};

/** `--resume <id>` / `-r <id>` / `--session-id <id>` on the command line. */
export const sessionIdFromArgs = (args: string): string | null => {
  const m = args.match(
    /(?:--resume|-r|--session-id)\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
  );
  return m ? m[1] : null;
};

/**
 * What a `claude attach <id|name>` command line attaches to, or null when
 * the line is not that. `ps` prints the arguments without their quoting, so
 * a name with spaces comes back as the words joined by one space. `attach`
 * must be the first argument, as Claude Code parses it (the accounts.sh
 * dispatcher runs `command claude attach …`, so no account word is left).
 */
export const attachTargetOf = (args: string): string | null => {
  const tokens = args.trim().split(/\s+/);
  if (!tokens[0] || !isClaudeBinary(tokens[0])) return null;
  if (tokens[1] !== 'attach') return null;
  const target = tokens.slice(2).join(' ');
  return target && !target.startsWith('-') ? target : null;
};

/**
 * Which background session a viewer's target names: the short id (or the
 * full session id) exactly, and nothing else. Only an answer with exactly
 * one candidate counts. A name is not matched: `claude attach <name>`
 * resolves within its own account while this sees every account's sessions,
 * and a name changes with /rename — and the viewer's tab is where a switch
 * goes and where a reply is typed, so a wrong tie is worse than none. A
 * viewer attached by name is simply not tied (the row's ↩ opens another).
 */
export const backgroundForAttachTarget = <T extends { sessionId: string; attachId?: string }>(
  target: string,
  candidates: readonly T[],
): T | null => {
  const byId = candidates.filter((c) => c.attachId === target || c.sessionId === target);
  return byId.length === 1 ? byId[0] : null;
};

/**
 * The open viewer of a background session: `none` only when the report holds
 * the session and no viewer of it; `unknown` when the session itself is not
 * in the report (its registration was unreadable at that moment), since then
 * a viewer could not have been tied to it either.
 */
export const viewerOf = (
  live: readonly LiveSession[],
  sessionId: string,
): NonNullable<LiveSession['viewer']> | 'none' | 'unknown' => {
  const rows = live.filter((s) => s.sessionId === sessionId && s.background);
  if (rows.length === 0) return 'unknown';
  return rows.find((s) => s.viewer)?.viewer ?? 'none';
};

/**
 * Tie each `claude attach` viewer (a process with a tty) to the background
 * session it shows. The first viewer found wins when a session has several:
 * each of them shows that same session, so any is a right tab.
 */
const attachViewers = (procs: readonly ClaudeProcess[], live: LiveSession[]): void => {
  const candidates = live
    .filter((s) => s.background && s.sessionId)
    .map((s) => ({
      session: s,
      sessionId: s.sessionId as string,
      attachId: s.attachId,
    }));
  if (candidates.length === 0) return;
  for (const p of procs) {
    if (p.tty === null) continue;
    const target = attachTargetOf(p.args);
    if (!target) continue;
    const hit = backgroundForAttachTarget(target, candidates);
    if (hit && !hit.session.viewer) hit.session.viewer = { pid: p.pid, tty: p.tty };
  }
};

/**
 * Join `ps` against the registrations.
 *
 * A registration describes a process only when the shared rule says so
 * (`isLive` in `cli/session-self.ts`, the one the `codev session` CLI uses):
 * the pid is in the listing AND started when the file says. A leftover file
 * whose pid a later process now holds is therefore stale, and that process
 * is listed on its own facts (#175).
 *
 * A process counts as live when a live registration names it, or when it is
 * a session process attached to a terminal. The tty requirement is what keeps
 * the daemon's helpers out: they are `claude` binaries too, but nothing a
 * person is typing into. VS Code sessions have no tty but are always
 * registered; a background session claimed from the daemon's spare runs with
 * the spare's arguments but is registered too.
 */
export const joinLiveSessions = (
  procs: ClaudeProcess[],
  regs: SessionRegistration[],
  now = Date.now(),
): LiveSessionsReport => {
  const byPid = new Map<number, ClaudeProcess>();
  for (const p of procs) byPid.set(p.pid, p);
  // One pid can have a file under two accounts (a leftover in one); only
  // the one that describes the running process counts. A one-shot's file
  // (`claude -p`, the Agent SDK) is neither live nor stale: it names no
  // session to list, as the CLI decides too.
  const sessionRegs = regs.filter(isInteractiveRegistration);
  const regByPid = new Map<number, SessionRegistration>();
  const liveRegs = new Set<SessionRegistration>();
  for (const r of sessionRegs) {
    const p = byPid.get(r.pid);
    if (!p || !isLive(r, { pid: p.pid, startUtc: p.startUtc })) continue;
    liveRegs.add(r);
    if (!regByPid.has(r.pid)) regByPid.set(r.pid, r);
  }

  const live: LiveSession[] = [];
  for (const p of procs) {
    const reg = regByPid.get(p.pid);
    // A live registration names a session whatever the command line says: a
    // background session started from the daemon's pre-warmed spare keeps
    // the spare's arguments (`claude bg-spare --bg-spare …`, measured
    // 2026-12-15) yet registers as `kind: bg`. Dropped by the argument rule,
    // it read as "not running", and a reply offered to resume a second copy.
    if (!reg && !isSessionProcess(p)) continue;
    if (!reg && p.tty === null) continue;
    const session: LiveSession = {
      pid: p.pid,
      sessionId: reg?.sessionId ?? sessionIdFromArgs(p.args),
      cwd: reg?.cwd ?? null,
      rssKb: p.rssKb,
      tty: p.tty,
      uptimeSec: p.uptimeSec,
      registered: !!reg,
      entrypoint: reg?.entrypoint,
      accountLabel: reg?.accountLabel,
      accountIsAnchor: reg?.accountIsAnchor,
    };
    if (reg && isBackgroundKind(reg.kind)) {
      session.background = true;
      const id = attachIdOf({ jobId: reg.jobId, sessionId: reg.sessionId });
      if (id) session.attachId = id;
      const original = branchedJobOriginalId({ jobId: reg.jobId, sessionId: reg.sessionId });
      if (original) session.branchedFrom = original;
    }
    if (isTerminalGone(session)) session.terminalGone = true;
    live.push(session);
  }
  attachViewers(procs, live);
  live.sort((a, b) => b.rssKb - a.rssKb);

  const staleRegistrations = sessionRegs
    .filter((r) => !liveRegs.has(r))
    .map((r) => ({ pid: r.pid, sessionId: r.sessionId, cwd: r.cwd }));

  return {
    live,
    staleRegistrations,
    totalRssKb: live.reduce((sum, s) => sum + s.rssKb, 0),
    measuredAt: now,
  };
};

/**
 * A live session whose terminal is gone (see `LiveSession.terminalGone`).
 * Pure; the rule the live report, the row badge and the kill guard share.
 */
export const isTerminalGone = (s: {
  registered: boolean;
  entrypoint?: string;
  tty: string | null;
  background?: boolean;
}): boolean =>
  // A background session (`claude --bg`) never had a terminal of its own to
  // lose: its process lives under the daemon by design, so a missing tty
  // there is not #94's orphan, and "Stop process (terminal closed)" must
  // not be offered for it.
  s.registered && s.entrypoint === 'cli' && s.tty === null && !s.background;

/**
 * Every account's `sessions/<pid>.json`, as written by Claude Code — read by
 * the same reader as the `codev session` CLI (`readAllRegistrations`), so a
 * file one side accepts the other cannot skip (#175). A file without an
 * `entrypoint` is a terminal session, as Claude Code itself treats it.
 */
export const readSessionRegistrations = (): SessionRegistration[] => {
  const accounts = getScannableAccounts();
  const anchorOf = new Map(accounts.map((a) => [a.dir, a.isAnchor]));
  return readAllRegistrations(accounts).map((r) => ({
    pid: r.pid,
    sessionId: r.sessionId,
    cwd: r.cwd,
    entrypoint: r.entrypoint || 'cli',
    procStart: r.procStart,
    accountLabel: r.accountLabel,
    accountDir: r.accountDir,
    accountIsAnchor: anchorOf.get(r.accountDir),
    kind: r.kind || undefined,
    jobId: r.jobId || undefined,
    name: r.name || undefined,
  }));
};

/**
 * The shared running rule (`isLive`) for registrations read elsewhere, with
 * ONE non-blocking `ps` for all the given pids. Returns the predicate to ask
 * per registration, or null when `ps` could not answer — then nobody knows
 * which run, and the caller must not take that for "none is running".
 */
export const runningCheck = async (
  pids: number[],
  readProcesses: typeof readProcessesAsync = readProcessesAsync,
): Promise<((reg: { pid: number; procStart: string }) => boolean) | null> => {
  const { processes, failed } = await readProcesses([...new Set(pids)]);
  if (failed) return null;
  return (reg) => isLive(reg, processes.get(reg.pid));
};

const execFileP = (
  file: string,
  args: string[],
  timeout: number,
  env?: NodeJS.ProcessEnv,
): Promise<string> =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { encoding: 'utf-8', timeout, maxBuffer: 4 * 1024 * 1024, env },
      (err: unknown, stdout: string) => resolve(err ? '' : stdout || ''),
    );
  });

/**
 * `ps -A` on a machine deep in swap took 250–500ms in measurement and can
 * exceed a short timeout right after the app returns from the background —
 * and a timed-out `ps` looks exactly like "no processes at all", which the
 * join would then report as every session dead and every registration stale
 * (seen live as "● 0 live ⚠33"). Generous timeout, and an empty result is
 * treated as a failure, never as an answer.
 */
const PS_TIMEOUT_MS = 15000;

/** Working directory of one process, for the unregistered ones only. */
const lsofCwd = async (pid: number): Promise<string | null> => {
  const out = await execFileP(
    'lsof',
    ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'],
    2000,
  );
  const m = out.match(/^n(.+)$/m);
  return m ? m[1] : null;
};

export interface CollectDeps {
  /** The listing, with `tdev` (a device number) in the terminal column. */
  ps?: () => Promise<string>;
  /** The same listing with `tty` (the name) there: used only when a number names nothing. */
  psNamed?: () => Promise<string>;
  /** `ttyNameOf`. */
  ttyName?: (token: string) => string | null;
  readRegistrations?: () => SessionRegistration[];
  cwdOf?: (pid: number) => Promise<string | null>;
  /** `sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level`; empty on failure. */
  sysctl?: () => Promise<string>;
}

/**
 * `ps -Ao …,tty=,…` spends most of its time naming each process's terminal
 * (measured 2026-12-10, ~1,080 processes at load 14: 196 ms median with
 * `tty`, 71 ms with `tdev`). `tdev` prints the device number instead
 * (`16/45`, `??` for none); the few that belong to a live session are named
 * here, each checked against the device file's own number.
 */
const LISTING_COLUMNS = (terminal: 'tdev' | 'tty') =>
  `pid=,rss=,${terminal}=,etime=,lstart=,args=`;

/** `tdev` as `ps` prints it: the major and minor number, in decimal. */
const TDEV_RE = /^(\d+)\/(\d+)$/;

export interface TtyLookup {
  /** `rdev` of a device file; null when it cannot be read. */
  rdev(file: string): number | null;
  /** The names in /dev. */
  devNames(): string[];
}

const fsTtyLookup: TtyLookup = {
  rdev: (file) => {
    try {
      return fs.statSync(file).rdev;
    } catch {
      return null;
    }
  },
  devNames: () => {
    try {
      return fs.readdirSync('/dev');
    } catch {
      return [];
    }
  },
};

/** A device number never changes its name; kept for the app's lifetime. */
const ttyNameCache = new Map<string, string>();

/**
 * The terminal name `ps -o tty=` would print (`ttys045`) for a `tdev` token
 * (`16/45`); any other token is already a name and comes back as it is.
 * Null when no device file has that number. On macOS a `dev_t` holds the
 * major number in its top 8 bits and the minor in the low 24, and a pty's
 * name is `ttys` + the minor in three digits — the guess tried first; the
 * device file's own number decides, so a wrong guess costs a scan of /dev,
 * never a wrong name.
 */
export const ttyNameOf = (
  token: string,
  lookup: TtyLookup = fsTtyLookup,
  cache: Map<string, string> = ttyNameCache,
): string | null => {
  const m = TDEV_RE.exec(token);
  if (!m) return token;
  const known = cache.get(token);
  if (known) return known;
  const want = Number(m[1]) * 2 ** 24 + Number(m[2]);
  const guess = `ttys${m[2].padStart(3, '0')}`;
  const matches = (name: string) => lookup.rdev(`/dev/${name}`) === want;
  const name = matches(guess)
    ? guess
    : lookup.devNames().find((n) => n.startsWith('tty') && n !== guess && matches(n));
  if (!name) return null;
  cache.set(token, name);
  return name;
};

export const collectLiveSessions = async (
  deps: CollectDeps = {},
): Promise<LiveSessionsReport> => {
  const listing = (terminal: 'tdev' | 'tty') =>
    execFileP(
      'ps',
      ['-Ao', LISTING_COLUMNS(terminal)],
      PS_TIMEOUT_MS,
      // `lstart` in the form a registration's `procStart` has: UTC, C locale.
      { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
    );
  const ps = deps.ps ?? (() => listing('tdev'));
  // When a live session's device number names no terminal, the listing
  // that names them itself (`tty`), as before.
  const psNamed = deps.psNamed ?? (() => listing('tty'));
  const ttyOf = deps.ttyName ?? ((token: string) => ttyNameOf(token));
  const readRegs = deps.readRegistrations ?? readSessionRegistrations;
  const cwdOf = deps.cwdOf ?? lsofCwd;
  const sysctl =
    deps.sysctl ??
    (() =>
      execFileP(
        'sysctl',
        ['-n', 'vm.swapusage', 'kern.memorystatus_vm_pressure_level'],
        2000,
      ));

  const [psOut, sysctlOut] = await Promise.all([ps(), sysctl()]);
  let procs = parsePsOutput(psOut);
  // A process table is never empty — `ps` lists at least itself — so an empty
  // parse means the call failed or timed out. Report that rather than a
  // fabricated "nothing is running".
  if (procs.length === 0) throw new Error('ps returned no processes');
  let report = joinLiveSessions(procs, readRegs());
  const unnamed = (t: string | null | undefined) => !!t && ttyOf(t) === null;
  if (report.live.some((s) => unnamed(s.tty) || unnamed(s.viewer?.tty))) {
    procs = parsePsOutput(await psNamed());
    if (procs.length === 0) throw new Error('ps returned no processes');
    report = joinLiveSessions(procs, readRegs());
  }
  for (const s of report.live) {
    if (s.tty !== null) s.tty = ttyOf(s.tty) ?? s.tty;
    if (s.viewer) s.viewer.tty = ttyOf(s.viewer.tty) ?? s.viewer.tty;
  }
  // `lsof` costs a spawn per process, so only the unregistered ones pay it —
  // a handful at most, and without a cwd their row would name nothing.
  await Promise.all(
    report.live
      .filter((s) => !s.registered && !s.cwd)
      .map(async (s) => {
        s.cwd = await cwdOf(s.pid);
      }),
  );
  const memory = parseMemoryPressure(sysctlOut);
  if (memory) report.memory = memory;
  return report;
};
