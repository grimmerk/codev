/**
 * Telling the user that a terminal script was cut short. The Ghostty and
 * Terminal.app switch scripts, and the scripts that launch a session in
 * iTerm2, Ghostty or Terminal.app, run with a timeout (`scriptTimeoutS`:
 * 10 s for the Ghostty switch, 5 s for the rest, which includes each CLI
 * call of the cmux switch); when it fires,
 * the command is killed and, until now, CodeV gave no feedback. (The iTerm2
 * switch runs without a timeout, so it never reports here.) This module
 * carries that one fact from the `osascript` callback to whoever shows it
 * (main.ts sends it to the switcher window's banner).
 *
 * A killed script did not finish, which is not the same as having done
 * nothing: AppleScript runs step by step, so the terminal may already have
 * been activated, or a launch command already submitted, when the kill
 * lands. The messages therefore say what is known and no more.
 *
 * There is no automatic retry: one that lands 5–10 s later would take the
 * focus away from whatever the user has moved on to.
 *
 * No Electron imports, and nothing here throws into the switch path.
 */
import * as os from 'os';

/** The `timeout` of the terminal scripts' `exec` calls, in seconds. */
export const SWITCH_SCRIPT_TIMEOUT_S = 5;

/**
 * The Ghostty switch script's timeout, in seconds. Measured over 85 Ghostty
 * switches (switch-timing.jsonl, 2026-12-10 to 12-18): the `osascript` run
 * took 3.0 s at the median and 5.0 s at p90; 16 were killed at 5 s, all
 * while the load average was 36–104 on 10 cores, and switches that finished
 * under that load took up to 4.4 s. Ghostty answers AppleScript slowly when
 * the machine is saturated, so 5 s cut off switches that were about to
 * land. The script runs in a child process: a longer wait blocks nothing.
 */
export const GHOSTTY_SWITCH_TIMEOUT_S = 10;

/** The timeout, in seconds, of the script that `kind` runs in `terminal`. */
export const scriptTimeoutS = (terminal: string | undefined, kind: SwitchNoticeKind = 'switch'): number =>
  kind === 'switch' && terminal?.toLowerCase() === 'ghostty' ? GHOSTTY_SWITCH_TIMEOUT_S : SWITCH_SCRIPT_TIMEOUT_S;

/** The 1-minute load average and the core count, when they are known. */
export interface LoadFacts {
  load1: number;
  ncpu: number;
}

/** Above this many runnable processes per core, the machine is called busy. */
export const BUSY_LOAD_PER_CPU = 1.5;

/** ` — the system is busy (load 44 on 10 cores)`, or '' when it is not busy or unknown. */
export const busyNote = (load?: LoadFacts | null): string => {
  if (!load || !(load.ncpu > 0) || !Number.isFinite(load.load1)) return '';
  if (load.load1 / load.ncpu < BUSY_LOAD_PER_CPU) return '';
  return ` — the system is busy (load ${Math.round(load.load1)} on ${load.ncpu} cores)`;
};

const currentLoad = (): LoadFacts | null => {
  try {
    return { load1: os.loadavg()[0], ncpu: os.cpus().length };
  } catch {
    return null;
  }
};

const DISPLAY_NAMES: Record<string, string> = {
  ghostty: 'Ghostty',
  iterm2: 'iTerm2',
  'terminal.app': 'Terminal.app',
};

/**
 * What the killed script was doing: `switch` — focusing the tab of a
 * running session; `launch` — opening a tab or window and typing a command
 * into it (a resume, a new session, a saved list's members).
 */
export type SwitchNoticeKind = 'switch' | 'launch';

/**
 * The banner text. `terminal` is a fixed label from the code, never user text.
 *
 * A launch gets its own wording because several launch scripts submit the
 * command BEFORE their last step (`new window with configuration` or
 * `do script`, then `activate`): the session may be starting although the
 * script was killed, and "try again" would open it twice.
 */
export const switchKilledMessage = (
  terminal?: string,
  kind: SwitchNoticeKind = 'switch',
  load?: LoadFacts | null,
): string => {
  const name = terminal ? DISPLAY_NAMES[terminal.toLowerCase()] ?? terminal : 'The terminal';
  const s = scriptTimeoutS(terminal, kind);
  const busy = busyNote(load);
  return kind === 'launch'
    ? `${name} took more than ${s} s to answer${busy}. The session may still be opening — check before trying again.`
    : busy
      ? `${name} did not answer within ${s} s${busy}; the switch may not have completed.`
      : `${name} did not answer within ${s} s; the switch may not have completed. The machine may be busy.`;
};

export interface SwitchNoticeOptions {
  /**
   * The notice arrives seconds after the row was chosen (a script
   * killed by its timeout), when a Menu Bar mode window has long been hidden
   * — main shows it as a system notification then, so it is not missed.
   */
  late?: boolean;
  /** Only what is going on now: shown in a window on screen, never kept for later. */
  progress?: boolean;
}
export type SwitchNoticeListener = (message: string, opts?: SwitchNoticeOptions) => void;

let listener: SwitchNoticeListener | null = null;

/** main.ts registers the one place a notice goes to. */
export const setSwitchKilledListener = (fn: SwitchNoticeListener | null): void => {
  listener = fn;
};

/**
 * Call from an `exec` callback with its error. Does something only when the
 * command was stopped by its timeout (`error.killed`); any other failure is
 * the caller's to handle, as before.
 */
export const noteSwitchKilled = (
  error: unknown,
  terminal?: string,
  kind: SwitchNoticeKind = 'switch',
  /** The load to report; read from the OS when not given (tests pass it). */
  load?: LoadFacts | null,
): void => {
  try {
    if (!error || (error as { killed?: unknown }).killed !== true) return;
    listener?.(switchKilledMessage(terminal, kind, load === undefined ? currentLoad() : load), { late: true });
  } catch {
    // A notice that cannot be shown must not disturb the switch path.
  }
};

/** A notice not shown within this long is dropped: it would describe old news. */
export const SWITCH_NOTICE_TTL_MS = 2 * 60 * 1000;

export interface PendingNotice {
  /** Keep a message for a window that is hidden now. The latest one wins. */
  hold(message: string): void;
  /** The held message, once, if it is still fresh; else null. */
  take(): string | null;
}

/**
 * In Menu Bar mode the window hides as a row is chosen, so there is no
 * banner to show the notice in when the kill arrives 5 s later. It is held
 * here and shown the next time the window opens.
 */
export const createPendingNotice = (
  now: () => number = Date.now,
  ttlMs: number = SWITCH_NOTICE_TTL_MS,
): PendingNotice => {
  let held: { message: string; at: number } | null = null;
  return {
    hold: (message) => {
      held = { message, at: now() };
    },
    take: () => {
      const h = held;
      held = null;
      return h && now() - h.at <= ttlMs ? h.message : null;
    },
  };
};

/** The part of each app's executable path that `ps`'s `comm` column prints. */
const APP_EXECUTABLES: Record<string, string> = {
  ghostty: '/Ghostty.app/Contents/MacOS/',
  iterm2: '/iTerm.app/Contents/MacOS/',
  'terminal.app': '/Terminal.app/Contents/MacOS/',
};

/**
 * How many processes of `terminal` a process listing holds (any listing whose
 * lines end in `comm`, such as the shared `pid= ppid= lstart= comm=` one);
 * null for an app it does not know.
 */
export const countAppProcesses = (psComm: string, terminal: string): number | null => {
  const marker = APP_EXECUTABLES[terminal.toLowerCase()];
  if (!marker) return null;
  return psComm.split('\n').filter((l) => l.includes(marker)).length;
};

/**
 * The banner when a switch script found no tab for a running session. The
 * script raises nothing in that case (only a match activates), so without
 * this line a miss looks like nothing happened. With more than one copy of
 * the app running, the likely reason is that the session lives in a copy
 * AppleScript does not reach — say so, since only the user can fix it.
 *
 * It offers no resume command: the session was running when CodeV last
 * looked (the row can lag a tab that just closed), and while it runs a
 * second `claude --resume` of it would be another process writing the same
 * transcript (the rule `refusesTerminalResume` keeps).
 */
export const switchMissedMessage = (terminal: string, processes: number | null): string => {
  const name = DISPLAY_NAMES[terminal.toLowerCase()] ?? terminal;
  const why =
    processes !== null && processes > 1
      ? ` ${processes} ${name} processes are running, and macOS scripting reaches only one of them; quit the ones you do not use.`
      : '';
  return `Could not find this session's tab in ${name}, so nothing was switched. CodeV last saw this session running, in a tab it could not reach.${why}`;
};

/** Call when a switch script printed `not found`. Never throws. */
export const noteSwitchMissed = (terminal: string, processes: number | null): void => {
  try {
    listener?.(switchMissedMessage(terminal, processes));
  } catch {
    // A notice that cannot be shown must not disturb the switch path.
  }
};

/**
 * The banner for a terminal session whose terminal is gone (#94: registered
 * from a terminal, its process now has no tty). No tab holds it, so every
 * key a switch script tries could only find another session's tab.
 */
export const TERMINAL_GONE_SWITCH_MESSAGE =
  "This session's terminal is closed, so there is no tab to switch to; nothing was switched. Right-click the row to stop the process, then resume it.";

/**
 * The banner when cmux gives CodeV no tree to search (`cmux tree --all`
 * printed nothing): its socket refused CodeV, or cmux is not running. Only
 * the user can fix either, so say what to check; nothing is copied.
 */
export const CMUX_NO_ANSWER_MESSAGE =
  "cmux did not answer, so nothing was switched. Check that cmux is running and that its socket mode (cmux Settings) allows automation: 'automation' or 'allowAll'.";

/**
 * The banner when cmux knows the tab, but one of the steps to it failed. It
 * does not say that nothing was switched: the tab's workspace may be selected.
 */
export const CMUX_NOT_SHOWN_MESSAGE =
  "CodeV found this session's tab in cmux, but could not bring it to the front. The tab may just have been closed.";

/**
 * The banner when CodeV cannot say which IDE a running session is in: `ps`
 * did not answer in time, its process has just ended, or it runs in neither
 * VS Code nor Cursor.
 */
export const IDE_NOT_KNOWN_MESSAGE =
  'CodeV could not find out which app this session runs in, so nothing was opened: in the wrong one it would start a second time. The machine may be busy, or the session has just ended. Try again in a moment.';

/**
 * The banner when a session starts, and git did not say whose repository
 * its folder is: a rule that ties an owner to a Codex account could not be
 * looked up (docs/codex-accounts-design.md §5).
 */
export const codexUnsureMessage = (folder: string): string =>
  `Git did not say whose repository “${folder}” is, so your rule for its owner was not applied: Codex in this session may use the wrong account. Before you use Codex there, close the session and open it again.`;

/**
 * Any other one-line notice from the switch path, already worded (a
 * background session's, background-session.ts). Never throws.
 */
export const noteSwitchNotice = (message: string, opts?: SwitchNoticeOptions): void => {
  try {
    if (opts) listener?.(message, opts);
    else listener?.(message);
  } catch {
    // A notice that cannot be shown must not disturb the switch path.
  }
};
