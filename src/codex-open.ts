/**
 * `↩` on a Codex row of the Sessions tab: go to the tab of a running thread,
 * or resume a stopped one under its own Codex account. No Electron imports.
 *
 * A running thread is never resumed: Codex allows one writer per thread. Its
 * tab is a guess in general, because the process in the tab (`codex`, the
 * TUI) is only a client of Codex's daemon and holds nothing that names the
 * thread (looked at with `lsof`, codex-cli 0.179). `pickCodexTui` names a
 * process only when nothing else is possible.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { ViewerNotShown } from './background-session';
import { CodexRowData, dotStatusOf } from './codex-rows';
import { codexResumeCommand, CodexSession, readCodexSessions, RunningThreads, runningStateOf } from './cli/codex-sessions';
import { answerOf, patience } from './cli/patience';
import type { CodexHome } from './cli/session-send';

/** A Codex TUI in some terminal. */
export interface CodexTui {
  pid: number;
  tty: string;
  /** Its command line, without the environment. */
  command: string;
  /** Realpath of its CODEX_HOME. */
  home: string;
  /** Realpath of its working folder; '' when unknown. */
  cwd: string;
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
/** The thread id a `codex resume <id>` was started with. */
const resumedId = (command: string): string | null =>
  /\sresume\s/.test(command) ? UUID.exec(command)?.[0].toLowerCase() ?? null : null;

/**
 * The TUI that shows this thread, or null when that cannot be told. All of
 * this must hold, for the home of the thread:
 *
 * 1. the daemon described every thread it has loaded (`unread` is empty), and
 *    has as many TUI threads as there are TUIs: no thread left over from a TUI
 *    that has gone or moved on to another thread, no TUI without its thread;
 * 2. this is the only TUI thread in its folder;
 * 3. one TUI runs in that folder, and was not started as `codex resume` of
 *    another thread; or one was started as `codex resume <this id>`.
 *
 * Pure. Rule 1 is strict because a TUI can change its thread (`/resume`,
 * `/new`) while the old one stays loaded for a minute.
 */
export const pickCodexTui = (
  thread: { sessionId: string; home: string; project: string },
  tuis: readonly CodexTui[],
  /** What the daemon of that home has loaded. */
  loaded: {
    threads: readonly { id: string; cwd: string; originator?: string | null; ephemeral?: boolean }[];
    unread: readonly string[];
  },
): CodexTui | null => {
  const id = thread.sessionId.toLowerCase();
  const mine = tuis.filter((t) => t.home === thread.home);
  const open = loaded.threads.filter((t) => !t.ephemeral && t.originator === 'codex-tui');
  if (loaded.unread.length || open.length !== mine.length) return null;
  const here = open.filter((t) => t.cwd === thread.project);
  if (here.length !== 1 || here[0].id.toLowerCase() !== id) return null;
  const named = mine.filter((t) => resumedId(t.command) === id);
  if (named.length) return named.length === 1 ? named[0] : null;
  const inFolder = mine.filter((t) => t.cwd === thread.project);
  return inFolder.length === 1 && resumedId(inFolder[0].command) === null ? inFolder[0] : null;
};

/** A TUI that may show this thread: started with it, or in its folder with a thread of its own choice. Pure. */
const couldShow = (t: CodexTui, id: string, home: string, project: string): boolean =>
  t.home === home && (resumedId(t.command) === id.toLowerCase() || t.cwd === project || t.cwd === '');

/** `ps eww -o pid=,tty=,command=` lines of `codex` processes. The environment follows the command line. Pure. */
export const parseTuis = (out: string, defaultHome: string): Omit<CodexTui, 'cwd'>[] =>
  out.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(ttys\d+)\s+(.*)$/.exec(line);
    if (!m) return [];
    // The environment starts at the first ` NAME=`; a value may hold spaces, up to the next one.
    const at = m[3].search(/\s[A-Za-z_][A-Za-z0-9_]*=/);
    const command = at < 0 ? m[3] : m[3].slice(0, at);
    const homes = [...m[3].slice(command.length).matchAll(/\sCODEX_HOME=(.*?)(?=\s[A-Za-z_][A-Za-z0-9_]*=|$)/g)];
    return [{ pid: Number(m[1]), tty: m[2], command, home: homes.pop()?.[1] || defaultHome }];
  });

const real = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

const run = (file: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf-8', timeout: patience(5000), maxBuffer: 16 * 1024 * 1024 }, (e, stdout) =>
      // lsof exits 1 when it could not see one of the processes: take what it printed.
      resolve(answerOf(e, stdout) === null ? null : stdout || ''),
    );
  });

/** Null when the process list did not answer. */
export const readCodexTuis = async (): Promise<CodexTui[] | null> => {
  const listing = await run('ps', ['-axo', 'pid=,tty=,comm=']);
  if (listing === null) return null;
  const pids = listing
    .split('\n')
    .flatMap((l) => {
      const m = /^\s*(\d+)\s+ttys\d+\s+(.*?)\s*$/.exec(l);
      return m && path.basename(m[2]) === 'codex' ? [m[1]] : [];
    });
  if (!pids.length) return [];
  const list = pids.join(',');
  const [envs, cwds] = await Promise.all([
    run('ps', ['eww', '-o', 'pid=,tty=,command=', '-p', list]),
    run('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', list]),
  ]);
  if (envs === null) return null;
  const cwdOf = new Map<number, string>();
  let pid = 0;
  for (const l of (cwds ?? '').split('\n')) {
    if (l[0] === 'p') pid = Number(l.slice(1));
    else if (l[0] === 'n') cwdOf.set(pid, l.slice(1));
  }
  return parseTuis(envs, path.join(os.homedir(), '.codex')).map((t) => ({
    ...t,
    home: real(t.home),
    cwd: real(cwdOf.get(t.pid) ?? ''),
  }));
};

export interface CodexTabDeps {
  homes: () => CodexHome[];
  read: (homes: CodexHome[]) => ReturnType<typeof readCodexSessions>;
  running: (homes: CodexHome[]) => Promise<Map<string, RunningThreads>>;
  tuis: () => Promise<CodexTui[] | null>;
  /** Bring the terminal tab of this process forward; `message`: not now, and what to do about it. */
  switchTo: (pid: number, project: string) => Promise<'switched' | 'unreachable' | ViewerNotShown>;
  /** Asked right before a launch: false when one of this thread began a moment ago. */
  mayLaunch: (sessionId: string) => boolean;
  /** Run the command in a new tab of the launch terminal. Rejects when it could not. */
  launch: (command: string, cwd: string) => Promise<void>;
  safePath: (p: string) => boolean;
  isFolder: (p: string) => boolean;
}

/** The rows the Sessions tab shows: threads of a Codex window or app, newest first. */
export const listCodexRows = async (
  deps: Pick<CodexTabDeps, 'homes' | 'read' | 'running'>,
): Promise<{ rows: CodexRowData[]; warnings: string[] }> => {
  const homes = deps.homes();
  const [listing, running] = await Promise.all([deps.read(homes), deps.running(homes)]);
  return {
    warnings: listing.warnings,
    rows: listing.sessions
      .filter((s) => s.kind === 'interactive' && !s.archived)
      .map((s) => {
        const r = runningStateOf(s, running);
        return {
          sessionId: s.sessionId,
          title: s.title,
          project: s.project,
          account: s.home.label,
          home: s.home.home,
          firstPrompt: s.firstPrompt.slice(0, 2000),
          lastActivityMs: s.lastActivityMs,
          branch: s.branch,
          running: r.state === 'running' ? 'yes' : r.state === 'stopped' ? 'no' : 'unknown',
          status: r.state === 'running' ? dotStatusOf(r.status, r.activeFlags) : undefined,
        };
      }),
  };
};

const UNKNOWN_STATE = 'Could not find out whether that Codex session is running, so nothing was opened. Try again.';

/** To the tab of a thread that is open, or why not. */
const goToOpen = async (
  s: CodexSession,
  h: CodexHome,
  reachable: boolean,
  running: Map<string, RunningThreads>,
  deps: Pick<CodexTabDeps, 'tuis' | 'switchTo'>,
): Promise<'switched' | string> => {
  const tuis = await deps.tuis();
  if (!tuis) return 'That Codex session is open, but the list of processes did not answer, so CodeV cannot tell in which tab. Try again.';
  const tui = pickCodexTui(
    { sessionId: s.sessionId, home: real(h.home), project: real(s.project) },
    tuis,
    {
      threads: (running.get(h.home)?.threads ?? []).map((t) => ({ ...t, cwd: real(t.cwd) })),
      unread: running.get(h.home)?.unread ?? [],
    },
  );
  const switched = tui && (await deps.switchTo(tui.pid, s.project));
  if (switched === 'switched') return 'switched';
  if (typeof switched === 'object' && switched) return switched.message;
  if (!tui && reachable && !tuis.some((t) => couldShow(t, s.sessionId, real(h.home), real(s.project)))) {
    return 'CodeV finds no Codex tab that shows that session. If you have just closed it: Codex keeps it open for about a minute, so try again then.';
  }
  return `That Codex session is open ${tui ? `on ${tui.tty}, but its tab could not be reached` : 'somewhere, and CodeV cannot tell in which tab'}; nothing was opened, because Codex allows it only once.`;
};

/**
 * Opens one thread: `switched` to its tab; `opened` in a new one; `maybe`,
 * when the terminal answered too late and has said so itself (a tab may be
 * opening); or a sentence that says why neither.
 */
export const openCodexThread = async (
  sessionId: unknown,
  home: unknown,
  deps: CodexTabDeps,
): Promise<'switched' | 'opened' | 'maybe' | string> => {
  const h = deps.homes().find((x) => x.home === home);
  if (!h) return 'That Codex account is not registered in CodeV any more.';
  const [listing, running] = await Promise.all([deps.read([h]), deps.running([h])]);
  const s: CodexSession | undefined = listing.sessions.find((x) => x.sessionId === sessionId);
  if (!s) return listing.warnings[0] ? `${listing.warnings[0]}; nothing was opened.` : 'Codex does not list that session any more.';
  const state = runningStateOf(s, running);
  if (state.state === 'unknown') return UNKNOWN_STATE;
  if (state.state === 'running') {
    return goToOpen(s, h, state.reachable, running, deps);
  }
  if (!s.rolloutPath) return "That Codex session's transcript is gone, so it cannot be resumed.";
  const command = codexResumeCommand({ ...s, project: '' });
  // The home is inside single quotes in a string some launchers do not escape.
  if (!command || !deps.safePath(h.home) || h.home.includes("'")) return 'That Codex account has a folder name CodeV cannot put on a command line.';
  if (!s.project || !deps.safePath(s.project) || !deps.isFolder(s.project)) {
    return `The folder of that Codex session no longer exists (${s.project || 'unknown'}).`;
  }
  if (!deps.mayLaunch(s.sessionId)) return 'That Codex session was opened a moment ago; its tab may still be starting.';
  // What was read above may be old by now: asked again, with the claim in hand.
  const now = await deps.running([h]);
  const latest = runningStateOf(s, now);
  if (latest.state === 'running') return goToOpen(s, h, latest.reachable, now, deps);
  if (latest.state === 'unknown') return UNKNOWN_STATE;
  try {
    await deps.launch(command, s.project);
    return 'opened';
  } catch (err) {
    if ((err as { killed?: unknown } | null)?.killed === true) return 'maybe';
    return `Could not open a tab: ${(err as Error)?.message ?? String(err)}`;
  }
};
