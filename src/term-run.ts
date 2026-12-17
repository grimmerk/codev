/**
 * "Run in Term tab" (the command palette): type one line into CodeV's Term
 * tab and press Return — but only when the tab is at a shell prompt. With a
 * program in front (Claude Code, vim, a running build), the same bytes would
 * become that program's input, and Return would send it: a stray prompt to a
 * Claude session. So main asks node-pty for the foreground process first and
 * refuses unless it is a shell.
 */

const SHELLS = new Set([
  'zsh',
  'bash',
  'sh',
  'fish',
  'dash',
  'ksh',
  'tcsh',
  'csh',
  'nu',
  'elvish',
  'xonsh',
]);

/**
 * Is node-pty's `process` (the foreground process name) a shell? A login
 * shell can report `-zsh`, and some builds give a path.
 */
export const isShellProgram = (name: unknown): boolean => {
  if (typeof name !== 'string') return false;
  const base = name.trim().split('/').pop() ?? '';
  return SHELLS.has(base.replace(/^-/, ''));
};

export type TermRunResult =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'not-started' }
  | { ok: false; reason: 'busy'; program: string };

/**
 * The bytes to write for one command line, or null for text that is not one
 * line. ⌃U first clears whatever was half-typed at the prompt (zsh keeps it
 * for ⌃Y), so the command is not appended to it.
 */
export const termRunBytes = (text: unknown): string | null => {
  if (typeof text !== 'string') return null;
  // Checked before trimming: trim() would quietly drop a trailing newline.
  // eslint-disable-next-line no-control-regex -- control bytes are the point
  if (/[\r\n\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) return null;
  const line = text.trim();
  if (!line) return null;
  return `\u0015${line}\r`;
};

/** How long the shell must have been quiet after printing to count as ready. */
export const SHELL_QUIET_MS = 400;

/**
 * Has a freshly spawned shell finished starting? It has printed something
 * (its prompt) and then been quiet for SHELL_QUIET_MS. Bytes written while
 * a login shell is still starting are lost — measured on the first run after
 * the Term tab was first shown.
 */
export const shellSettled = (lastOutputAt: number, now: number): boolean =>
  lastOutputAt > 0 && now - lastOutputAt >= SHELL_QUIET_MS;

/** Decide, given the pty's state, what to write (pure; main does the I/O). */
export const planTermRun = (
  text: unknown,
  pty: { spawned: boolean; program: unknown; ready?: boolean },
):
  | { write: string; result: TermRunResult }
  | { write: null; result: TermRunResult } => {
  const bytes = termRunBytes(text);
  if (bytes === null)
    return { write: null, result: { ok: false, reason: 'invalid' } };
  // Not started, or still starting: the caller waits and asks again.
  if (!pty.spawned || pty.ready === false)
    return { write: null, result: { ok: false, reason: 'not-started' } };
  if (!isShellProgram(pty.program)) {
    return {
      write: null,
      result: {
        ok: false,
        reason: 'busy',
        program: typeof pty.program === 'string' ? pty.program : '',
      },
    };
  }
  return { write: bytes, result: { ok: true } };
};
