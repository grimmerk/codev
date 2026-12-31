/** One command, run to its end: never throws, never waits for input. */
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { childEnv } from './child-env';

export interface RunResult {
  /** The exit status; -1 when it could not be started, was killed or took too long. */
  code: number;
  stdout: string;
  stderr: string;
  /** It was ended by us: what it had begun may be done all the same. */
  timedOut?: true;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Only its end matters: more output than can be kept is no error. */
  cutOutput?: true;
}

export type Run = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

/** Enough for any answer that is read. A longer one is an error, never half an answer. */
const KEEP = 32 * 1024 * 1024;

/**
 * On macOS /usr/bin/git is a small program that looks up the developer folder
 * and starts the git in there: two programs per call. On a busy Mac, where
 * every start takes a quarter of a second or more, that doubles the time of
 * everything here, so the second one is started at once. Anything unusual (a
 * git of the user's own first in the PATH, no such folder): just `git`.
 */
export const gitProgram = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  link = '/var/db/xcode_select_link',
): string => {
  if (platform !== 'darwin') return 'git';
  const first = (env.PATH ?? '').split(path.delimiter).find((d) => d && fs.existsSync(path.join(d, 'git')));
  if (first !== '/usr/bin') return 'git';
  try {
    const real = path.join(env.DEVELOPER_DIR || fs.readlinkSync(link), 'usr/bin/git');
    return fs.existsSync(real) ? real : 'git';
  } catch {
    return 'git';
  }
};

export const runCommand: Run = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const out: string[] = [];
    const err: string[] = [];
    let size = 0;
    let late = false;
    let failed = '';
    const env = childEnv(opts.env);
    const child = spawn(cmd === 'git' ? gitProgram(env) : cmd, args, {
      cwd: opts.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          late = true;
          child.kill('SIGKILL');
        }, opts.timeoutMs)
      : null;
    const keep = (to: string[]) => (text: string) => {
      size += text.length;
      if (size <= KEEP) to.push(text);
    };
    // Decoded by the stream: a character can lie across two pieces.
    child.stdout.setEncoding('utf-8');
    child.stderr.setEncoding('utf-8');
    child.stdout.on('data', keep(out));
    child.stderr.on('data', keep(err));
    let done = false;
    const end = (code: number | null): void => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      const text = err.join('');
      if (size > KEEP && !opts.cutOutput && !failed) failed = 'printed more than can be read';
      const why = late ? `took longer than ${Math.round((opts.timeoutMs ?? 0) / 1000)} s` : failed;
      resolve({
        code: late || failed ? -1 : (code ?? -1),
        stdout: out.join(''),
        stderr: why ? `${cmd}: ${why}\n${text}` : text,
        ...(late ? { timedOut: true as const } : {}),
      });
    };
    child.on('error', (e: NodeJS.ErrnoException) => {
      failed = e.code === 'ENOENT' ? 'not found' : e.message;
      end(null);
    });
    child.on('close', end);
    // A grandchild may hold the pipes open for as long as it runs.
    child.on('exit', (code) => setTimeout(() => end(code), 2000).unref());
  });
