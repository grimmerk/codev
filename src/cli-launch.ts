/**
 * The app binary started with one of our CLI scripts, but without
 * `ELECTRON_RUN_AS_NODE`.
 *
 * The CLI runs as `ELECTRON_RUN_AS_NODE=1 <CodeV binary> <script>.js …`. A
 * program that starts it from a config file may drop the variable: the
 * ChatGPT desktop app does so with the `env` table of `[mcp_servers.codev]`
 * in Codex's config.toml. The same command line then starts the whole app,
 * which found the running CodeV and brought it forward, in the middle of
 * whatever the user was typing somewhere else. Two rules, both here:
 *
 * - such a process is not a launch of the app: it exits before the instance
 *   lock, any store and any window (src/cli-launch-guard.ts);
 * - a running CodeV ignores a second launch of that kind, since the other
 *   process may be an older build without the first rule.
 *
 * It exits; it does not turn itself into the CLI. `process.execve` with the
 * variable set does work (same pid, same stdio, measured on Electron 41),
 * but macOS keeps the pid registered as a running CodeV, and while it lives
 * `open CodeV.app` fails with error -600: an MCP server that runs for hours
 * would keep the user from opening the app. A child process would keep the
 * whole app's processes beside it and have the same registration.
 *
 * Pure: no Electron import.
 */

/** The scripts that are started with the app binary (Resources/cli, or the standalone package). */
export const CLI_SCRIPT_NAMES = ['codev-session.js', 'codev-account.js', 'codev.js'] as const;

/** The CLI script a command line names, or null for a launch of the app. Pure. */
export const cliScriptInArgv = (argv: readonly string[]): string | null => {
  // argv[0] is the binary. Chromium may put switches of its own before the
  // script in the argv a second launch reports, so every word is looked at.
  for (const word of argv.slice(1)) {
    const base = word.slice(word.lastIndexOf('/') + 1);
    if ((CLI_SCRIPT_NAMES as readonly string[]).includes(base)) return base;
  }
  return null;
};

/** The exit status of a CLI launch that arrived as the app (EX_USAGE). */
export const CLI_LAUNCH_EXIT = 64;

/** The one line such a launch leaves on stderr. Pure. */
export const cliLaunchMessage = (script: string, argv: readonly string[]): string =>
  `[codev] ${script} was started without ELECTRON_RUN_AS_NODE=1, so this would have opened the CodeV app instead of the command line tool; nothing was started.` +
  (argv.includes('mcp')
    ? ' The [mcp_servers.codev] table in Codex\'s config.toml is an old one: renew it with  codev account codex mcp install <label>'
    : ' Set the variable, or use the codev shell command.');

export type SecondLaunch =
  | { show: true; reason: 'second-launch' }
  | { show: false; reason: 'second-launch-ignored'; script: string }
  | { show: false; reason: 'second-launch-early' };

/**
 * What a running CodeV does about a second launch: show itself, except for a
 * CLI launch (above), and except before its own startup is done (`ready`).
 * Pure.
 */
export const onSecondLaunch = (argv: readonly string[], ready: boolean): SecondLaunch => {
  const script = cliScriptInArgv(argv);
  if (script) return { show: false, reason: 'second-launch-ignored', script };
  return ready ? { show: true, reason: 'second-launch' } : { show: false, reason: 'second-launch-early' };
};
