/**
 * Background sessions (`claude --bg`): what CodeV can and cannot do with them.
 *
 * A background session runs under Claude Code's daemon, not in a terminal
 * tab. Its registration (`sessions/<pid>.json`) says `"kind": "bg"` and
 * carries a short `jobId`, the id `claude attach <id>` takes. Its process
 * does have a tty, but that pty belongs to the daemon's `bg-pty-host`
 * helper, so no terminal app has a tab with it and terminal detection
 * answers `unknown` for it.
 *
 * Before this module, choosing such a row ran the switch script of the
 * configured terminal anyway: tty found nothing, and the script went on to
 * title and then cwd, so it brought forward whichever tab sat in the same
 * directory (measured 2026-12-15: two background rows in one project jumped
 * to two unrelated interactive sessions there). A background session is
 * never in a tab, so every one of those keys can only pick a wrong one. The
 * rule here: a background session never reaches a switch script, a reply
 * script, or the foreground-tab title/cwd guess. CodeV goes to its `claude
 * attach` viewer instead, or opens one in a new tab; where it cannot, it
 * copies the attach command and says so.
 *
 * Pure: no fs, no Electron, so every caller shares one answer.
 */
import { shellQuote } from './cli/shell-quote';
import { matchesSessionId } from './cli/session-identity-fields';
import { isLaunchTerminal } from './launch-terminals';

/** The registration `kind` of a `claude --bg` session. */
export const BACKGROUND_KIND = 'bg';

export const isBackgroundKind = (kind: unknown): boolean => kind === BACKGROUND_KIND;

/**
 * Characters an attach id may hold: it is put into a shell command and into
 * an AppleScript string literal unescaped (the Ghostty launch script), so
 * nothing that could end either is accepted.
 */
const SAFE_ATTACH_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The id `claude attach` takes: the registration's `jobId`. Every background
 * registration measured carried one equal to the session id's first eight
 * characters (7 of 7 on 2026-12-15), so that prefix stands in when a file
 * has none. Null when neither is usable.
 */
export const attachIdOf = (reg: { jobId?: string; sessionId: string }): string | null => {
  if (reg.jobId && SAFE_ATTACH_ID.test(reg.jobId)) return reg.jobId;
  const prefix = reg.sessionId.slice(0, 8);
  return SAFE_ATTACH_ID.test(prefix) ? prefix : null;
};

/**
 * The job's own short id, when the background job now runs a DIFFERENT
 * session than the one that id was made from; null otherwise.
 *
 * Claude Code bug (anthropics/claude-code#116534): after `/branch` inside a
 * background session, the job keeps the original session's short id (its
 * `jobId`, what `claude attach` takes) but runs the branch, so the
 * registration's `sessionId` is the branch's and no longer starts with the
 * `jobId`. Titles leak between the two as well. The row then looks like the
 * original session while it is the branch. Measured 2026-12-18: 1 of 17
 * background registrations on this machine had a `jobId` that is not its
 * `sessionId`'s prefix.
 *
 * Only a `jobId` that looks like a session id's short form counts as
 * evidence: four or more hex characters (hyphens allowed), compared as a
 * prefix in any letter case — the same rule a typed id follows in search
 * and in `codev session <id>` (`matchesSessionId`). Anything else (none,
 * empty, a name, not shell-safe) says nothing about which session the job
 * runs, so it gives no warning.
 */
export const branchedJobOriginalId = (reg: { jobId?: string; sessionId: string }): string | null => {
  if (!reg.jobId || !SAFE_ATTACH_ID.test(reg.jobId)) return null;
  const id = reg.jobId.toLowerCase();
  if (!/^[0-9a-f-]{4,}$/.test(id)) return null;
  return matchesSessionId(reg.sessionId, id) ? null : reg.jobId;
};

/** The tooltip line for such a job's row (see `branchedJobOriginalId`). */
export const branchedJobHint = (originalShortId: string): string =>
  `This background job now runs a /branch copy, not the session it was started as; the original is ${originalShortId}. ` +
  'Claude Code keeps the original\'s id and may show its title here (anthropics/claude-code#116534).';

/**
 * `claude attach <id>` under the session's own account, spelled like the
 * resume command (`formatResumeCommand`): the anchor with
 * `CLAUDE_CONFIG_DIR` unset, any other account with it set explicitly. Both
 * bypass the accounts.sh `claude` dispatcher. The daemon is per config dir,
 * so the wrong account would not find the session.
 */
export const formatAttachCommand = (
  attachId: string,
  configDirEnv: string | null | undefined,
): string =>
  configDirEnv
    ? `CLAUDE_CONFIG_DIR=${shellQuote(configDirEnv)} command claude attach ${attachId}`
    : `env -u CLAUDE_CONFIG_DIR claude attach ${attachId}`;

/** The launch terminals a new tab with a command can be opened in: all but VS Code and CodeV's own Term tab. */
export const takesAttachCommand = (terminalApp: string): boolean =>
  isLaunchTerminal(terminalApp) && terminalApp !== 'vscode' && terminalApp !== 'codev';

/**
 * Looking for a background session's viewer: its tab was brought forward,
 * none runs, or one runs (or may) but its tab was not reached.
 */
export type ViewerSwitch = 'switched' | 'none' | 'unreachable' | ViewerNotShown;

/** One runs in a tab the terminal knows, but could not show just now; `message` says what to do. */
export interface ViewerNotShown {
  message: string;
}

/**
 * How long after opening a viewer another one is refused. A tab's shell has
 * to start before `claude attach` runs and the live report can see it: about
 * a second on a quiet machine, over ten on one short of memory.
 */
export const VIEWER_OPEN_MS = 30_000;
/**
 * Longer than a look at the running processes may take (`readProcessesAsync`:
 * 10 s): one that began before the launch must still find the claim.
 */
export const SEEN_MS = 12_000;

/**
 * Never two viewers from a double click: the first open of a session claims
 * it. A second one is refused while that launch runs, however long it takes,
 * and for VIEWER_OPEN_MS after it (by then the viewer is found and switched to).
 */
export class ViewerOpenGuard {
  /** When its launch ended; null while it runs. */
  private readonly at = new Map<string, number | null>();
  /** Seen running while their launch had not answered yet. */
  private readonly early = new Set<string>();

  constructor(
    private readonly now: () => number,
    private readonly holdMs = VIEWER_OPEN_MS,
  ) {}

  opening(sessionId: string): boolean {
    const t = this.at.get(sessionId);
    return t === null || (t !== undefined && this.now() - t < this.holdMs);
  }

  /** True: go ahead, and say `launched` or `release` at the end. False: one is being opened, or was just now. */
  claim(sessionId: string): boolean {
    if (this.opening(sessionId)) return false;
    this.at.set(sessionId, null);
    this.early.delete(sessionId);
    return true;
  }

  /** The launch ended and its tab is there, or may be: the wait for its viewer begins. */
  launched(sessionId: string): void {
    if (this.at.get(sessionId) !== null) return;
    this.at.set(sessionId, this.now());
    if (this.early.delete(sessionId)) this.seen(sessionId);
  }

  /**
   * Its process was seen: a claim is needed only by a caller that looked
   * before that, so it ends soon and not at once. Never before its launch does;
   * and later sightings do not make it longer, or a session that is quit and
   * opened again at once would be refused.
   */
  seen(sessionId: string): void {
    if (this.at.get(sessionId) === null) this.early.add(sessionId);
    else if (this.at.has(sessionId)) {
      this.at.set(sessionId, Math.min(this.at.get(sessionId) as number, this.now() - this.holdMs + SEEN_MS));
    }
  }

  release(sessionId: string): void {
    this.at.delete(sessionId);
    this.early.delete(sessionId);
  }
}

/** The banner for a second click while the first one's tab is still starting. */
export const VIEWER_OPENING_MESSAGE =
  'A tab for this background session was opened a moment ago and is still starting; no second one was opened.';

/** The banner when a background session was chosen and no viewer could be shown. */
export const backgroundSwitchMessage = (copied: boolean): string =>
  'This is a background session (claude --bg), and CodeV could not show or open a terminal tab for it, so nothing was switched. ' +
  (copied
    ? 'Its attach command is on the clipboard — paste it into a terminal, or press ⌘↩ on the row to attach in a new tab.'
    : 'Press ⌘↩ on the row to attach it in a new tab.');

/** The reply's answer for a background session waiting for an answer (maybe a permission prompt). */
export const BACKGROUND_WAITING_MESSAGE =
  'This background session is waiting for an answer, maybe at a permission prompt — answer the prompt first (attach it in a new tab), then send. Nothing was sent.';

/** The reply view's answer for a background session. */
export const BACKGROUND_REPLY_MESSAGE =
  'This is a background session (claude --bg): it has no terminal tab to type into, so nothing was sent. Attach it in a new tab and type there.';
