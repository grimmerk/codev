/**
 * Command lines that need a shell run in bash by its own name, not in
 * `/bin/sh`, which Node's `exec` uses unless told otherwise.
 *
 * On macOS both are the same bash. But on a Mac where every program started
 * slowly (a security agent looks at each one), `/bin/sh -c :` took 2 to 9 s
 * and up to 22 s, and `/bin/bash -c :` 0.3 s, measured in turn at a load of 12
 * to 31. What CodeV asked that way got no answer within its limit: rows
 * without text, switches of many seconds.
 *
 * Better still is no shell: `execFile` with the program and its arguments.
 */
import type { ChildProcess, ExecException, ExecOptions } from 'child_process';
import * as fs from 'fs';

export const SHELL = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';

/** The environment for it: bash reads the file BASH_ENV names first, and what that prints would stand before the answer. `sh` does not. */
export const shellEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
  const rest = { ...env };
  delete rest.BASH_ENV;
  return rest;
};

type Done = (error: ExecException | null, stdout: string, stderr: string) => void;

/** `child_process.exec`, in `SHELL`. */
export const execLine = (line: string, options?: (ExecOptions & { encoding?: 'utf-8' }) | Done, done?: Done): ChildProcess => {
  const [given, callback] = typeof options === 'function' ? [{}, options] : [options ?? {}, done];
  // Looked up at the call, as its callers did: tests put their own `exec` there.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('child_process').exec(line, { shell: SHELL, ...given, env: shellEnv(given.env) }, callback);
};
