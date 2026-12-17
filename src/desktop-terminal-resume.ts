/**
 * Resume a Claude Desktop session in a terminal instead (issue #167).
 *
 * A Claude Desktop Code-tab session opens in Desktop when its row is chosen,
 * running or not (see openSession in claude-session-utility.ts): that keeps
 * one row going to one place. `⌘↩` / `⌘`-click on the row, and the palette's
 * "Resume in a terminal", are the explicit way out: `claude --resume <id>` in
 * the terminal set in Settings, the same command a closed CLI session gets.
 *
 * Only while Desktop does not have the session running. Desktop keeps a
 * `claude` process per session it has open, and that process appends to the
 * same transcript; a terminal resume beside it would make two writers of one
 * transcript. The issue left "warn" or "refuse" open; this refuses, the
 * choice that cannot lose a turn. Pure, so the palette, the key, the click
 * and main share one answer.
 */

export const DESKTOP_ENTRYPOINT = 'claude-desktop';

export interface DesktopResumeRow {
  entrypoint?: string;
  /** A running process holds the session (the green dot). */
  isActive?: boolean;
  /** Claude Code deleted its transcript and no archive copy exists. */
  expired?: boolean;
}

export const isDesktopSession = (row: { entrypoint?: string } | null | undefined): boolean =>
  row?.entrypoint === DESKTOP_ENTRYPOINT;

export const NOT_DESKTOP_REASON =
  'Only for a Claude Desktop session — ↩ already resumes this one in a terminal';
export const DESKTOP_RUNNING_REASON =
  'Claude Desktop is running this session — a terminal beside it would write to the same transcript. ↩ opens it in Desktop; quit Desktop first to resume it here';
export const DESKTOP_EXPIRED_REASON =
  'Its transcript is gone (expired) — it cannot be resumed';

/**
 * Why a row cannot be resumed in a terminal through the Desktop modifier, or
 * null when it can.
 */
export const desktopTerminalResumeRefusal = (row: DesktopResumeRow): string | null => {
  if (!isDesktopSession(row)) return NOT_DESKTOP_REASON;
  if (row.expired) return DESKTOP_EXPIRED_REASON;
  if (row.isActive) return DESKTOP_RUNNING_REASON;
  return null;
};

/**
 * What `⌘↩` / `⌘`-click does to a row: a Desktop row resumes in a terminal
 * (or says why not); any other row opens as plain `↩` would — a CLI session
 * already resumes in a terminal, so the modifier has nothing to change.
 */
export type ModifiedOpen =
  | { kind: 'open' }
  | { kind: 'terminal' }
  | { kind: 'refuse'; reason: string };

export const modifiedOpenFor = (row: DesktopResumeRow): ModifiedOpen => {
  if (!isDesktopSession(row)) return { kind: 'open' };
  const reason = desktopTerminalResumeRefusal(row);
  return reason ? { kind: 'refuse', reason } : { kind: 'terminal' };
};

/**
 * Main's two decisions in openSession, kept here so they are tested: a
 * terminal resume is refused for a running session whatever the renderer
 * thought, and a Desktop session opens in Desktop unless asked otherwise.
 */
export const refusesTerminalResume = (isActive: boolean, inTerminal: boolean): boolean =>
  inTerminal && !!isActive;

export const opensInDesktop = (entrypoint: string | undefined, inTerminal: boolean): boolean =>
  entrypoint === DESKTOP_ENTRYPOINT && !inTerminal;
