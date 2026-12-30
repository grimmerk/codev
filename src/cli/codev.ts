#!/usr/bin/env node
/**
 * `codev` — the single entry of the standalone CLI package (`yarn build:cli`,
 * docs/standalone-cli.md). It runs the same modules the CodeV app ships in
 * Resources/cli, and dispatches the way the `codev()` shell function in the
 * app-generated accounts.sh does:
 *
 *   codev session <cmd> …  → codev-session (the word `session` stripped)
 *   codev queue <cmd> …    → codev-queue (the word `queue` stripped)
 *   codev <anything else>  → codev-account (argv as given; it accepts a
 *                            leading `account`)
 *
 * Two differences, both because a binary is not a shell function:
 * - `codev`, `codev help`, `-h`, `--help` print an overview of both command
 *   groups (the shell function hands them to codev-account), and
 *   `codev --version` prints the package version.
 * - `codev session resume` cannot change the calling shell, so it does what
 *   the app's CLI does underneath — prints the command on stdout — and, when
 *   stdout is a terminal (nobody is capturing it), says on stderr how to run
 *   it: `eval "$(codev session resume …)"`.
 */

import { runAccountCli } from './codev-account';
import { runSessionMain } from './codev-session';
import { isCodexCommand } from './codex-session-cli';
import { runQueueMain } from './queue-cli';

declare const CODEV_CLI_VERSION: string | undefined;

export const OVERVIEW = `codev — find, read and resume Claude Code sessions; manage accounts

Usage:
  codev session <command> …   list · show · view · self · resume · start ·
                              finish · now · load · pause · unpause · send · scheduled ·
                              threads · mcp · suggest · help
                              (codev session help for the details)
  codev account <command> …   list · add · default · remove · rename · share ·
                              unshare · share-memory · sync-settings ·
                              regenerate · show · install · uninstall ·
                              codex (list · add · remove · rename · default ·
                              org · which · mcp)
                              (codev account help for the details)
  codev queue [<command>] …   run · hold · release · install · help: one heavy
                              command at a time, for everything on this machine
                              (codev queue help for the details)
  codev --version             Print the version

codev session resume prints the command that resumes the session. To run it
in this shell:  eval "$(codev session resume <title | id>)"`;

export const RESUME_HINT =
  'codev: the line above is the command — to run it in this shell, use\n' +
  '  eval "$(codev session resume <title | id>)"';

export interface CodevDeps {
  /** `done`: the status of a command that goes on after this returns (codex: targets). */
  session: (argv: string[], done?: (code: number) => void) => number;
  account: (argv: string[]) => number;
  /** `queue run` ends the process itself, like its command. */
  queue: (argv: string[]) => number;
  out: (line: string) => void;
  err: (line: string) => void;
  stdoutIsTTY: boolean;
  version: string;
}

/** Route one `codev …` invocation; returns the exit status. */
export const runCodev = (argv: string[], deps: CodevDeps): number => {
  const [first, ...rest] = argv;
  if (
    first === undefined ||
    first === 'help' ||
    first === '-h' ||
    first === '--help'
  ) {
    deps.out(OVERVIEW);
    return 0;
  }
  if (first === '--version' || first === '-v') {
    deps.out(deps.version);
    return 0;
  }
  if (first === 'session') {
    // `resume --help` prints usage, not a command: no hint about "the line above".
    // After `--` the session parser reads `--help` as a name, so only look before it.
    const end = rest.indexOf('--');
    const options = end === -1 ? rest : rest.slice(0, end);
    const help = options.includes('--help') || options.includes('-h');
    // A codex: resume prints its command later: the hint waits for it.
    if (rest[0] === 'resume' && isCodexCommand(rest)) {
      return deps.session(rest, (c) => {
        if (c === 0 && deps.stdoutIsTTY && !help) deps.err(RESUME_HINT);
      });
    }
    const code = deps.session(rest);
    if (rest[0] === 'resume' && code === 0 && deps.stdoutIsTTY && !help) {
      deps.err(RESUME_HINT);
    }
    return code;
  }
  if (first === 'queue') return deps.queue(rest);
  return deps.account(argv);
};

if (require.main === module) {
  const code = runCodev(process.argv.slice(2), {
    session: runSessionMain,
    queue: runQueueMain,
    // What codev-account's own entry does with a thrown error.
    account: (args) => {
      try {
        return runAccountCli(args);
      } catch (e) {
        process.stderr.write(`✗ ${(e as Error).message}\n`);
        return 1;
      }
    },
    out: (l) => process.stdout.write(l + '\n'),
    err: (l) => process.stderr.write(l + '\n'),
    stdoutIsTTY: process.stdout.isTTY === true,
    version: typeof CODEV_CLI_VERSION === 'string' ? CODEV_CLI_VERSION : 'dev',
  });
  process.exitCode = code;
}
