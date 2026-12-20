/**
 * How the embedded terminal (Term tab) starts its shell.
 *
 * CodeV opened from Finder, the Dock or as a login item is started by
 * launchd, whose environment has `PATH=/usr/bin:/bin:/usr/sbin:/sbin` and no
 * `LANG`. The Term tab used to start `$SHELL` with no arguments, so zsh ran as
 * an interactive NON-login shell: it read `.zshenv` and `.zshrc` but not
 * `/etc/zprofile` (which runs `path_helper` and adds `/usr/local/bin`, where
 * VS Code's `code` command lives) nor `~/.zprofile` (where Homebrew's
 * `brew shellenv` usually goes). Commands that work in Terminal.app or iTerm2
 * were "command not found" in the Term tab. Under `yarn start` the bug hid,
 * because the app inherits the full environment of the shell it was started
 * from.
 *
 * Terminal.app, iTerm2 and VS Code's integrated terminal on macOS all start a
 * LOGIN shell, so the user's login files build the environment the same way
 * in every terminal. The Term tab now does the same.
 *
 * Considered and not done: resolving the login shell's environment once at
 * startup (`$SHELL -ilc env`, as the `shell-env` / `fix-path` packages do) and
 * passing it to the pty. The login shell builds that environment itself, so
 * passing it in as well would source the same files twice and duplicate PATH
 * entries; it costs a full shell start (rc files included) at every app
 * start; and a hung rc file would need a timeout in the main process, where a
 * login shell in the pty can only hang its own tab. When this was decided no
 * other child process CodeV starts looked a command up on PATH (they were
 * `open`, `osascript`, `ps`, `lsof`, `pgrep`, `tail` and `pbcopy`, all in the
 * launchd PATH, or an absolute path). Since then the restore of a background
 * session from a saved list runs `claude` with no terminal: it takes the
 * same per-command approach (a login shell for that one line, plus fallback
 * directories), see `buildHeadlessCommandSpawn`, not a resolved environment.
 */

import * as path from 'path';

/**
 * Shells known to accept `-l` as "run as a login shell". Anything else is
 * started without arguments, as before, rather than risk a shell that reads
 * `-l` as something else.
 */
const LOGIN_FLAG_SHELLS = new Set([
  'zsh',
  'bash',
  'sh',
  'dash',
  'ksh',
  'mksh',
  'fish',
  'tcsh',
  'csh',
]);

export interface TerminalSpawnPlan {
  file: string;
  args: string[];
  env: Record<string, string>;
}

export interface TerminalSpawnInput {
  /** The app's own environment (`process.env`). Never mutated. */
  processEnv: NodeJS.ProcessEnv;
  /** The user's login shell from the account record (`os.userInfo().shell`). */
  accountShell?: string | null;
}

/**
 * Which shell to start: `$SHELL` when it is an absolute path (launchd sets it
 * from the account record), else the account record itself, else zsh, the
 * macOS default.
 */
export const pickShell = (
  processEnv: NodeJS.ProcessEnv,
  accountShell?: string | null,
): string => {
  const fromEnv = processEnv.SHELL;
  if (fromEnv && path.isAbsolute(fromEnv)) return fromEnv;
  if (accountShell && path.isAbsolute(accountShell)) return accountShell;
  return '/bin/zsh';
};

/** `['-l']` for a shell known to take it, else no arguments. */
export const loginShellArgs = (shell: string): string[] =>
  LOGIN_FLAG_SHELLS.has(path.basename(shell)) ? ['-l'] : [];

/**
 * The pty's environment: the app's own, plus what a terminal emulator sets.
 *
 * - `TERM=xterm-256color` (unchanged) and `COLORTERM=truecolor`: xterm.js
 *   draws 24-bit colour, and tools only use it when `COLORTERM` says so.
 * - `LANG=en_US.UTF-8` only when no locale variable is set at all — the case
 *   under launchd. Without one, shells and tools fall back to the "C" locale
 *   and treat non-ASCII input (CJK, accents) as raw bytes. A locale the user
 *   set is left alone; `.zprofile` / `.zshrc` can still override this one.
 */
export const buildTerminalEnv = (
  processEnv: NodeJS.ProcessEnv,
): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(processEnv)) {
    if (typeof value === 'string') env[key] = value;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  const hasLocale = Object.keys(env).some(
    (key) => (key === 'LANG' || key.startsWith('LC_')) && env[key] !== '',
  );
  if (!hasLocale) env.LANG = 'en_US.UTF-8';
  return env;
};

export const buildTerminalSpawn = ({
  processEnv,
  accountShell,
}: TerminalSpawnInput): TerminalSpawnPlan => {
  const file = pickShell(processEnv, accountShell);
  return {
    file,
    args: loginShellArgs(file),
    env: buildTerminalEnv(processEnv),
  };
};

/**
 * Directories where `claude` is usually installed, appended to PATH for a
 * command run with no terminal: a Finder or login-item launch gets launchd's
 * short PATH, and a non-interactive login shell reads `.zprofile` but not
 * `.zshrc`, where an installer may have put its PATH line. Appended, so the
 * person's own order still wins.
 */
export const claudeFallbackPathDirs = (home: string): string[] => [
  path.join(home, '.local', 'bin'),
  path.join(home, '.claude', 'local'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
];

/** Shells that parse a POSIX line (`VAR='x' command claude …`, `&&`). */
const POSIX_LINE_SHELLS = new Set(['zsh', 'bash', 'sh', 'dash', 'ksh', 'mksh']);

/**
 * How to run one POSIX shell line with no terminal (a background resume).
 *
 * The person's shell when it parses POSIX syntax, else zsh (the macOS
 * default; fish and tcsh do not parse `VAR='x' command …`), always with `-l`.
 * That is a NON-interactive login shell: it reads `/etc/zprofile`
 * (`path_helper`) and `~/.zprofile` (`brew shellenv`), but not `~/.zshrc`, so
 * a `claude` that only a `.zshrc` line puts on PATH (nvm, a custom PATH line)
 * is not found that way — hence the fallback directories appended to PATH,
 * where the usual installs put it. Not a promise of a terminal tab's PATH.
 */
export const buildHeadlessCommandSpawn = (
  line: string,
  processEnv: NodeJS.ProcessEnv,
  accountShell?: string | null,
): TerminalSpawnPlan => {
  const shell = pickShell(processEnv, accountShell);
  const file = POSIX_LINE_SHELLS.has(path.basename(shell)) ? shell : '/bin/zsh';
  const env = buildTerminalEnv(processEnv);
  const have = (env.PATH || '').split(':').filter(Boolean);
  const extra = claudeFallbackPathDirs(env.HOME || '').filter(
    (d) => path.isAbsolute(d) && !have.includes(d),
  );
  env.PATH = [...have, ...extra].join(':');
  return { file, args: [...loginShellArgs(file), '-c', line], env };
};
