/** One command, run to its end: never throws, never waits for input. */
import { spawn } from 'child_process';

export interface RunResult {
  /** The exit status; -1 when it could not be started, was killed or took too long. */
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export type Run = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

/** Enough for any answer that is read; an install may print more than that. */
const KEEP = 32 * 1024 * 1024;

export const runCommand: Run = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let late = false;
    let failed = '';
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          late = true;
          child.kill('SIGKILL');
        }, opts.timeoutMs)
      : null;
    const keep = (to: Buffer[]) => (b: Buffer) => {
      size += b.length;
      if (size <= KEEP) to.push(b);
    };
    child.stdout.on('data', keep(out));
    child.stderr.on('data', keep(err));
    let done = false;
    const end = (code: number | null): void => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      const text = Buffer.concat(err).toString('utf-8');
      const why = late ? `took longer than ${Math.round((opts.timeoutMs ?? 0) / 1000)} s` : failed;
      resolve({
        code: late || failed ? -1 : (code ?? -1),
        stdout: Buffer.concat(out).toString('utf-8'),
        stderr: why ? `${cmd}: ${why}\n${text}` : text,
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
