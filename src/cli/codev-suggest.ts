#!/usr/bin/env node
/**
 * The process behind `codev session suggest`, and its own entry point: Claude
 * Code starts it at every pause in typing after an `@`, and this file loads a
 * fraction of what codev-session.ts does. Only `--refresh` needs the rest; it
 * is a process of its own (`codev-session … suggest --refresh`).
 */
import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isatty } from 'tty';

import { shellQuote } from './shell-quote';
import { parseInput, suggest, suggestDirs } from './suggest';

export const SUGGEST_USAGE = `codev session suggest — files and sessions for an @ in the Claude Code prompt

Claude Code runs it: put what  codev session suggest --setting  prints into
~/.claude/settings.json, or into .claude/settings.local.json of one project to
try it there. Then type @ and part of a file name or of a session's title.

  @login             files and sessions that match "login"
  @"fix login"       the same, with a space
  @s:login           sessions only; @s: alone lists the latest

Choosing a session attaches a small file with its title, id, account, folder,
state, last prompt and last reply. These files are yours alone (mode 0600, in
~/.config/codev/session-refs). While you use this, one that was not offered for
two weeks is removed; after turning it off, delete that folder yourself.

  codev session suggest --setting         the setting, as JSON
  codev session suggest --query <text>    try it here: prints the paths
  codev session suggest --refresh         rebuild the lists it reads`;

/** How this process was started, without its arguments. */
export interface Self {
  execPath: string;
  /** `codev-suggest.js`, or the file that has every command. */
  script: string;
}

/**
 * The full command line of `suggest`: `codev` itself is a shell function,
 * which the plain shell Claude Code uses does not have.
 */
export const suggestCommand = (self: Self, electronAsNode: boolean): string => {
  // The app ships this file beside codev-session.js; the npm package is one file.
  const own = path.join(path.dirname(self.script), 'codev-suggest.js');
  const args = fs.existsSync(own) ? [own] : [self.script, 'session', 'suggest'];
  return `${electronAsNode ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}${[self.execPath, ...args].map(shellQuote).join(' ')}`;
};

/** The arguments that refresh the lists, for `self.execPath`. */
export const refreshArgs = (self: Self, cwd: string): string[] => {
  const dir = path.dirname(self.script);
  const all =
    path.basename(self.script) === 'codev-suggest.js' ? path.join(dir, 'codev-session.js') : self.script;
  return [all, 'session', 'suggest', '--refresh', '--cwd', cwd];
};

export const runSuggestMain = (argv: string[], self: Self = { execPath: process.execPath, script: process.argv[1] }): number => {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${SUGGEST_USAGE}\n`);
    return 0;
  }
  if (argv[0] === '--setting' && argv.length === 1) {
    const command = suggestCommand(self, !!process.env.ELECTRON_RUN_AS_NODE);
    process.stdout.write(`${JSON.stringify({ fileSuggestion: { type: 'command', command } }, null, 2)}\n`);
    return 0;
  }
  let input: ReturnType<typeof parseInput>;
  if (argv.length === 2 && argv[0] === '--query') {
    input = { query: argv[1], cwd: process.cwd(), sessionId: process.env.CLAUDE_CODE_SESSION_ID ?? '' };
  } else if (argv.length > 0 || isatty(0)) {
    process.stderr.write(`${SUGGEST_USAGE}\n`);
    return 2;
  } else {
    // Not `process.stdin.isTTY` above: touching that stream makes the pipe
    // non-blocking, and this read then fails when the text is a moment late.
    input = parseInput(fs.readFileSync(0, 'utf-8'), () => process.cwd());
    if (!input) {
      process.stderr.write('suggest: expected {"query": "…"} on stdin\n');
      return 2;
    }
  }
  const rows = suggest(input, {
    dirs: suggestDirs(),
    now: Date.now,
    home: os.homedir(),
    startRefresh: (cwd) => {
      // Its own session, no pipes: Claude Code waits for neither.
      const child = spawn(self.execPath, refreshArgs(self, cwd), { detached: true, stdio: 'ignore' });
      child.on('error', () => undefined);
      child.unref();
    },
    // Claude Code gives up after 5 s.
    refreshNow: (cwd) => {
      spawnSync(self.execPath, refreshArgs(self, cwd), { stdio: 'ignore', timeout: 4000 });
    },
  });
  if (rows.length > 0) process.stdout.write(`${rows.join('\n')}\n`);
  return 0;
};

if (require.main === module) {
  process.stdout.on('error', () => process.exit(0));
  process.exitCode = runSuggestMain(process.argv.slice(2));
}
