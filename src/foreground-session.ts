/**
 * Copy the identity of the session in the FOREGROUND terminal tab — the
 * global shortcut (default ⌃⌘I) that shows no window.
 *
 * The case it serves: you are typing in session A's terminal tab and want
 * A's reference (`title (full id)`) to paste into session B. Before this the
 * name had to be selected with the mouse, or the CodeV window opened, A's row
 * found, and ⌘⇧C pressed.
 *
 * ```
 *  ① frontmost app ──► iTerm2 / Terminal.app / Ghostty   (CodeV itself: its
 *                         │                                Term tab's shell)
 *  ② focused tab ──────► tty, title, cwd   (one AppleScript, read only)
 *  ③ live sessions ────► the claude process on that tty        (by tty;
 *                         a `claude attach` viewer's tty names its
 *                         background session)
 *                         no tty (Ghostty before tty support):
 *                         tab title contains one session title  (by title)
 *                         else one live session in the tab's cwd (by cwd)
 *     same app? ───────► that session runs under the app process in
 *                         front, not another copy of the same app
 *  ④ identity ─────────► reference → clipboard → notification
 * ```
 *
 * It never guesses: two sessions on one tty, a title two sessions share, or
 * two sessions in one directory end in a notification that says so, and the
 * clipboard is left alone. A tab with a tty but no Claude Code process on it
 * is "not a session" — the title and cwd fallbacks run only when the
 * terminal could not give a tty, since a tty is exact and they are not.
 *
 * The pure parts (scripts, output parsing, the tty / title / cwd choice,
 * the notification text) are unit-tested; `copyForegroundSession` takes
 * every OS call as a dependency.
 */

import { execFile } from 'child_process';

import { pickSessionByTabTitle } from './cross-ref-title';
import type { LiveSession } from './live-sessions';
import { escapeAppleScript } from './terminal-switch';

export type ForegroundTerminal = 'iterm2' | 'terminal' | 'ghostty' | 'codev';
/** The terminals asked over AppleScript; CodeV reads its own pty. */
export type ScriptedTerminal = Exclude<ForegroundTerminal, 'codev'>;

/** Bundle id → terminal, for the terminals whose focused tab can be read. */
export const TERMINAL_BUNDLE_IDS: Readonly<Record<string, ScriptedTerminal>> = {
  'com.googlecode.iterm2': 'iterm2',
  'com.apple.Terminal': 'terminal',
  'com.mitchellh.ghostty': 'ghostty',
};

export const TERMINAL_NAMES: Readonly<Record<ForegroundTerminal, string>> = {
  iterm2: 'iTerm2',
  terminal: 'Terminal',
  ghostty: 'Ghostty',
  codev: 'CodeV',
};

/** The frontmost app's bundle id. Standard Additions: no Automation prompt. */
export const FRONTMOST_APP_SCRIPT = 'id of application (path to frontmost application as text)';

/**
 * The frontmost app's pid, from AppKit (`NSWorkspace`) through JXA's ObjC
 * bridge: no Apple event, so no Automation prompt, and unlike the bundle id
 * it tells two copies of one app apart.
 */
export const FRONTMOST_PID_JXA =
  'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier';

/** What the focused tab says about itself. Empty fields come back as null. */
export interface FocusedTab {
  tty: string | null;
  title: string | null;
  cwd: string | null;
}

/** ASCII unit separator: cannot occur in a tty, and a title would have to try. */
const SEP = '\u001f';

/**
 * One value read into a variable, `""` when the app has none. Each read is in
 * its own `try`, so a property one version lacks costs that field only, and
 * `missing value` is never concatenated (AppleScript would turn the result
 * into a list).
 */
const read = (variable: string, expr: string): string => `set ${variable} to ""
try
  set cvV to ${expr}
  if cvV is not missing value then set ${variable} to cvV as text
end try`;

const script = (app: string, target: string, tty: string, title: string, cwd: string): string =>
  [
    `tell application "${escapeAppleScript(app)}"`,
    `set cvSep to character id 31`,
    target,
    read('cvTty', tty),
    read('cvTitle', title),
    read('cvCwd', cwd),
    'return cvTty & cvSep & cvTitle & cvSep & cvCwd',
    'end tell',
  ].join('\n');

/**
 * The AppleScript that reads the focused tab of `terminal`. Read only: it
 * never activates, selects or focuses anything.
 *
 * - **iTerm2**: `current session of current window` — tty, name, and the
 *   cwd from the `session.path` variable (empty when iTerm2 does not know it).
 * - **Terminal.app**: `selected tab of front window` — tty and `custom title`
 *   (the property the switch matches titles against); no cwd.
 * - **Ghostty**: `focused terminal of selected tab of front window` — tty,
 *   name, working directory. `tty` exists only on tip builds after
 *   ghostty#11922, so it is read as the raw code `«class Gtty»` inside a
 *   `try` (as the switch script does): the script still compiles on a stable
 *   Ghostty and the tty is simply empty there.
 */
export const buildFocusedTabScript = (terminal: ScriptedTerminal): string => {
  switch (terminal) {
    case 'iterm2':
      return script(
        'iTerm2',
        'set cvItem to current session of current window',
        'tty of cvItem',
        'name of cvItem',
        'variable cvItem named "session.path"',
      );
    case 'terminal':
      return script(
        'Terminal',
        'set cvItem to selected tab of front window',
        'tty of cvItem',
        'custom title of cvItem',
        'missing value',
      );
    case 'ghostty':
      return script(
        'Ghostty',
        'set cvItem to focused terminal of selected tab of front window',
        '«class Gtty» of cvItem',
        'name of cvItem',
        'working directory of cvItem',
      );
  }
};

/** `/dev/ttys016`, `ttys016` → `ttys016` (the form `ps` prints); empty → null. */
export const normalizeTty = (raw: string | null | undefined): string | null => {
  const t = (raw || '').trim().replace(/^\/dev\//, '');
  return t && t !== '??' && t !== 'missing value' ? t : null;
};

/** The script's `tty<US>title<US>cwd`, or null when it is not that shape. */
export const parseFocusedTabOutput = (stdout: string | null | undefined): FocusedTab | null => {
  // osascript ends its output with one newline; a title may end in spaces.
  const out = (stdout || '').replace(/\n$/, '');
  const parts = out.split(SEP);
  if (parts.length !== 3) return null;
  const [tty, title, cwd] = parts;
  return {
    tty: normalizeTty(tty),
    title: title.trim() ? title : null,
    cwd: cwd.trim() ? cwd.trim() : null,
  };
};

export type Resolution =
  | { kind: 'found'; session: LiveSession & { sessionId: string }; by: 'tty' | 'title' | 'cwd' }
  /** Claude Code runs on the tty, but nothing names its session. */
  | { kind: 'unidentified'; pid: number }
  | { kind: 'ambiguous'; by: 'tty' | 'title' | 'cwd'; count: number }
  | { kind: 'none'; tty: string | null };

const withId = (s: LiveSession): s is LiveSession & { sessionId: string } => !!s.sessionId;

/**
 * Which live session the focused tab is.
 *
 * - **tty known**: the session processes on it. One → that session; none →
 *   not a session; more than one (a suspended `claude` and another one in
 *   the same tab) → ambiguous. Title and cwd are NOT tried: the tty is exact,
 *   and a tab that has one but runs no Claude Code is not a session.
 * - **no tty**: the session whose title the tab title contains — the longest
 *   such title (`pickSessionByTabTitle`) — but only if no
 *   other session has a title that long that also matches; then the one live
 *   session whose cwd is the tab's cwd. Several candidates at either step
 *   end there, ambiguous, rather than fall through to a weaker key.
 *   Background sessions (`claude --bg`) are never candidates here: they
 *   have no tab.
 */
export const resolveForegroundSession = (
  tab: FocusedTab,
  live: readonly LiveSession[],
  titles: ReadonlyMap<string, string>,
): Resolution => {
  if (tab.tty) {
    // A `claude attach` viewer's tab shows its background session: the
    // viewer's tty stands for the session's (whose own tty is the daemon's).
    const onTty = live.filter((s) => s.tty === tab.tty || s.viewer?.tty === tab.tty);
    if (onTty.length === 0) return { kind: 'none', tty: tab.tty };
    if (onTty.length > 1) return { kind: 'ambiguous', by: 'tty', count: onTty.length };
    const [s] = onTty;
    if (!s.sessionId) return { kind: 'unidentified', pid: s.pid };
    return { kind: 'found', session: s as LiveSession & { sessionId: string }, by: 'tty' };
  }

  // A background session (`claude --bg`) is in no tab, so it can never be
  // the one this tab shows: kept out of the title and cwd guesses, where it
  // would otherwise be picked for a plain shell in its directory or make a
  // real match look ambiguous.
  const identified = live.filter(withId).filter((s) => !s.background);
  if (tab.title) {
    const ids = identified.map((s) => s.sessionId);
    const best = pickSessionByTabTitle(tab.title, ids, titles, () => false);
    if (best) {
      const bestLength = titles.get(best)!.length;
      // A second session whose title is as long and also matches is a tie
      // the longest-title rule cannot break: two /branch siblings, or one
      // session opened twice.
      const tied = new Set(
        identified
          .filter((s) => {
            const t = titles.get(s.sessionId);
            return !!t && t.length === bestLength && tab.title!.includes(t);
          })
          .map((s) => s.sessionId),
      );
      const holders = identified.filter((s) => tied.has(s.sessionId));
      if (holders.length > 1) return { kind: 'ambiguous', by: 'title', count: holders.length };
      return { kind: 'found', session: holders[0], by: 'title' };
    }
  }
  if (tab.cwd) {
    const inCwd = identified.filter((s) => s.cwd === tab.cwd);
    if (inCwd.length === 1) return { kind: 'found', session: inCwd[0], by: 'cwd' };
    if (inCwd.length > 1) return { kind: 'ambiguous', by: 'cwd', count: inCwd.length };
  }
  return { kind: 'none', tty: null };
};

export interface Notice {
  title: string;
  body: string;
}

export type Outcome =
  | { kind: 'copied'; reference: string; by: 'tty' | 'title' | 'cwd'; terminal: ForegroundTerminal }
  | { kind: 'not-a-terminal'; app: string | null }
  | { kind: 'codev-not-term' }
  | { kind: 'no-tab'; terminal: ForegroundTerminal; error?: string }
  | { kind: 'no-live'; terminal: ForegroundTerminal; error?: string }
  /**
   * The tab AppleScript described belongs to a copy of the terminal app
   * that is not the one in front (see `ForegroundDeps.appPidOf`).
   */
  | { kind: 'other-instance'; terminal: ScriptedTerminal; frontPid: number; tabAppPid: number }
  | { kind: 'unresolved'; terminal: ForegroundTerminal; resolution: Exclude<Resolution, { kind: 'found' }> };

const KEY_WORDS: Record<'tty' | 'title' | 'cwd', string> = {
  tty: 'tty',
  title: 'tab title',
  cwd: 'directory',
};

/** The notification for each outcome: plain words, and what to do instead. */
export const noticeFor = (outcome: Outcome): Notice => {
  switch (outcome.kind) {
    case 'copied':
      return {
        title: 'Copied session reference',
        body:
          outcome.by === 'tty'
            ? outcome.reference
            : `${outcome.reference}\nMatched by ${KEY_WORDS[outcome.by]} — ${TERMINAL_NAMES[outcome.terminal]} did not give the tab's tty.`,
      };
    case 'not-a-terminal':
      return {
        title: 'No session copied',
        body: `The app in front${outcome.app ? ` (${outcome.app})` : ''} is not iTerm2, Terminal, Ghostty or CodeV's Term tab.`,
      };
    case 'codev-not-term':
      return {
        title: 'No session copied',
        body: "CodeV is in front but not on its Term tab. In the Sessions tab, ⌘⇧C copies the selected row's reference.",
      };
    case 'no-tab':
      return {
        title: 'No session copied',
        body: `Could not read the focused tab from ${TERMINAL_NAMES[outcome.terminal]}${outcome.error ? ` (${outcome.error})` : ''}.`,
      };
    case 'other-instance': {
      const name = TERMINAL_NAMES[outcome.terminal];
      return {
        title: 'No session copied',
        body: `More than one ${name} process is running, and macOS scripting answered from one that is not in front (pid ${outcome.tabAppPid}, the front one is ${outcome.frontPid}), so it described another tab. Quit the ${name} processes you do not use.`,
      };
    }
    case 'no-live':
      return {
        title: 'No session copied',
        body: `Could not list the running sessions${outcome.error ? ` (${outcome.error})` : ''}. Try again.`,
      };
    case 'unresolved': {
      const r = outcome.resolution;
      const where = `the focused ${TERMINAL_NAMES[outcome.terminal]} tab`;
      if (r.kind === 'none' && r.tty) {
        return { title: 'Not a Claude Code session', body: `No Claude Code session is running in ${where}.` };
      }
      if (r.kind === 'none') {
        // No tty: nothing proves the tab runs no session. The terminal may
        // also have given no title or directory, so nothing was compared.
        return {
          title: 'No session copied',
          body: `${TERMINAL_NAMES[outcome.terminal]} did not give the tab's tty, and no running session could be matched to the tab by its title or directory.`,
        };
      }
      if (r.kind === 'unidentified') {
        return {
          title: 'No session copied',
          body: `Claude Code is running in ${where} (pid ${r.pid}), but it has not registered its session id.`,
        };
      }
      return {
        title: 'No session copied',
        body:
          r.by === 'tty'
            ? `${r.count} Claude Code sessions share ${where}; CodeV will not guess which one.`
            : `${r.count} running sessions match ${where} by ${KEY_WORDS[r.by]}; CodeV will not guess which one.`,
      };
    }
  }
};

export interface ForegroundDeps {
  /** True when one of CodeV's own windows has the keyboard focus. */
  codevFocused: () => boolean;
  /** CodeV's Term tab is the visible tab of its window. */
  codevOnTermTab: () => boolean;
  /** The pid of the Term tab's shell, or null when none is running. */
  codevShellPid: () => number | null;
  /** `ps -o tty= -p <pid>`. */
  ttyOfPid: (pid: number) => Promise<string | null>;
  /** The frontmost app's bundle id. */
  frontmostBundleId: () => Promise<string | null>;
  /** Runs `buildFocusedTabScript(terminal)`; its stdout. Throws on failure. */
  runScript: (source: string) => Promise<string>;
  /** The live-sessions report's sessions. Throws when `ps` fails. */
  liveSessions: () => Promise<LiveSession[]>;
  /** Title of one session (only asked when the tab has no tty). */
  titleOf: (s: LiveSession & { sessionId: string }) => Promise<string>;
  /** The reference (`title (full id)`) of the chosen session. */
  referenceOf: (s: LiveSession & { sessionId: string }) => Promise<string>;
  /**
   * The pid of the frontmost app; null when unknown. With `appPidOf`, the
   * check that the tab read is in the app in front: AppleScript addressed by
   * name reaches ONE process of an app, and when several copies run (two
   * Ghostty processes from `open -n`) it may be another copy than the one
   * you are typing in — whose front tab is some other session. Measured
   * 2026-12-15 with three Ghostty processes: the script read the tab of a
   * copy that was not in front, and ⌃⌘I copied that session.
   */
  frontmostPid?: () => Promise<number | null>;
  /** The app-bundle process `pid` runs under (`appAncestorPid`); null when unknown. */
  appPidOf?: (pid: number) => Promise<number | null>;
}

const errText = (e: unknown): string =>
  e instanceof Error ? e.message.split('\n')[0] : String(e);

/** The tty of the front tab, or null: no terminal in front, or it gives none. */
export const readFrontTty = async (deps: Omit<ForegroundDeps, 'referenceOf'>): Promise<string | null> => {
  if (deps.codevFocused()) {
    const pid = deps.codevOnTermTab() ? deps.codevShellPid() : null;
    return pid ? normalizeTty(await deps.ttyOfPid(pid)) : null;
  }
  const known = TERMINAL_BUNDLE_IDS[(await deps.frontmostBundleId()) ?? ''];
  return known ? (parseFocusedTabOutput(await deps.runScript(buildFocusedTabScript(known)))?.tty ?? null) : null;
};

/** The session in front, or why there is none: every `Outcome` but the copy. */
export type FrontSession =
  | {
      kind: 'front';
      session: LiveSession & { sessionId: string };
      by: 'tty' | 'title' | 'cwd';
      terminal: ForegroundTerminal;
    }
  | Exclude<Outcome, { kind: 'copied' }>;

/** Steps ①–③ above: which session the front tab shows. */
export const resolveFrontSession = async (
  deps: Omit<ForegroundDeps, 'referenceOf'>,
): Promise<FrontSession> => {
  let terminal: ForegroundTerminal;
  let tab: FocusedTab | null;
  // The app in front when the key was pressed: asked now, beside the bundle
  // id, not after the tab read and the process scan — a focus change in
  // between would make a right tab look like another copy's.
  let frontAtPress: Promise<number | null> | null = null;
  if (deps.codevFocused()) {
    if (!deps.codevOnTermTab()) return { kind: 'codev-not-term' };
    terminal = 'codev';
    const pid = deps.codevShellPid();
    const noShell = { kind: 'no-tab', terminal, error: 'the Term tab has no shell running' } as const;
    if (!pid) return noShell;
    let rawTty: string | null;
    try {
      rawTty = await deps.ttyOfPid(pid);
    } catch {
      // `ps` failed or timed out: the shell may still run, so say only what
      // failed, and not in Node's `Command failed: ps …` words.
      return { kind: 'no-tab', terminal, error: "ps failed on the Term tab's shell" };
    }
    const tty = normalizeTty(rawTty);
    // The Term tab always has a tty; without one there is no shell to ask.
    if (!tty) return noShell;
    tab = { tty, title: null, cwd: null };
  } else {
    if (deps.frontmostPid && deps.appPidOf) frontAtPress = deps.frontmostPid().catch(() => null);
    const bundleId = await deps.frontmostBundleId().catch(() => null);
    const known = bundleId ? TERMINAL_BUNDLE_IDS[bundleId] : undefined;
    if (!known) return { kind: 'not-a-terminal', app: bundleId };
    terminal = known;
    try {
      tab = parseFocusedTabOutput(await deps.runScript(buildFocusedTabScript(known)));
    } catch (e) {
      return { kind: 'no-tab', terminal, error: errText(e) };
    }
    if (!tab) return { kind: 'no-tab', terminal };
  }

  let live: LiveSession[];
  try {
    live = await deps.liveSessions();
  } catch (e) {
    return { kind: 'no-live', terminal, error: errText(e) };
  }

  const titles = new Map<string, string>();
  if (!tab.tty && tab.title) {
    for (const s of live) {
      if (!s.sessionId) continue;
      const t = await deps.titleOf(s as LiveSession & { sessionId: string }).catch(() => '');
      if (t) titles.set(s.sessionId, t);
    }
  }
  const resolution = resolveForegroundSession(tab, live, titles);
  if (resolution.kind !== 'found') return { kind: 'unresolved', terminal, resolution };
  if (terminal !== 'codev' && frontAtPress && deps.appPidOf) {
    // Unknown on either side → no verdict, and the copy goes ahead as before.
    const [frontPid, tabAppPid] = await Promise.all([
      frontAtPress,
      // A background session's process is under the daemon; the process in
      // the tab is its viewer.
      deps
        .appPidOf(resolution.session.viewer?.pid ?? resolution.session.pid)
        .catch(() => null),
    ]);
    if (frontPid && tabAppPid && frontPid !== tabAppPid) {
      return { kind: 'other-instance', terminal, frontPid, tabAppPid };
    }
  }
  return { kind: 'front', session: resolution.session, by: resolution.by, terminal };
};

/** Steps ①–④ above, minus the clipboard and the notification. */
export const resolveForegroundOutcome = async (deps: ForegroundDeps): Promise<Outcome> => {
  const front = await resolveFrontSession(deps);
  if (front.kind !== 'front') return front;
  const { session, by, terminal } = front;
  return { kind: 'copied', reference: await deps.referenceOf(session), by, terminal };
};

/**
 * `execFile` as a promise of stdout. Rejects on a non-zero exit or the
 * timeout, with the program's own error line (osascript's `execution error:
 * …`) rather than Node's "Command failed: <the whole script>".
 */
export const execFileText = (file: string, args: string[], timeout: number): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf-8', timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout || '');
      const said = (stderr || '').trim().replace(/^.*?execution error: /, '');
      reject(new Error(err.killed ? `no answer within ${timeout / 1000} s` : said || err.message));
    });
  });
