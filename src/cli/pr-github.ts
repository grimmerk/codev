/**
 * Asks GitHub for the user's pull requests (pr-state.ts), through the `gh`
 * command and its login. CodeV keeps no token and writes nothing there.
 */
import { execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';

import { DONE_QUERY, OPEN_QUERY, parsePulls, PullAnswer, pullSearches } from './pr-state';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

/** `gh` as this process can find it: an app started from the Dock has almost no PATH. */
export const runGh = (args: string[], timeoutMs = 20_000): Promise<string> =>
  new Promise((resolve, reject) => {
    const PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')].filter(Boolean).join(path.delimiter);
    execFile(
      'gh',
      args,
      { env: { ...process.env, PATH, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }, encoding: 'utf-8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
      (error: Json, stdout, stderr) => {
        // A partial answer exits 1 and still has data.
        if (!error || /^\s*\{"data":\{"/.test(stdout)) return resolve(stdout);
        if (error.code === 'ENOENT') return reject(new Error('the gh command is not installed (https://cli.github.com)'));
        if (error.killed) return reject(new Error(`GitHub did not answer within ${Math.round(timeoutMs / 1000)} s`));
        return reject(new Error(String(stderr || error.message).trim().split('\n')[0]));
      },
    );
  });

/**
 * The user's pull requests, newest change first; null and a warning when they
 * could not be read, never an empty or a half list. Two calls at once: about
 * 5 s for 15 open ones, against 8 s for one call with both.
 */
export const readPulls = async (since: number, now: number, run: (args: string[]) => Promise<string> = runGh): Promise<PullAnswer> => {
  try {
    const { open, done } = pullSearches(since, now);
    const ask = async (fields: string, q: string, what: string) => parsePulls(await run(['api', 'graphql', '-f', `query=${fields}`, '-f', `q=${q}`]), what);
    const both = await Promise.all([ask(OPEN_QUERY, open, 'open ones'), ask(DONE_QUERY, done, 'merged or closed ones')]);
    // One merged between the two calls is in both: as merged.
    const byUrl = new Map(both.flatMap((b) => b.prs).map((p) => [p.url, p]));
    return {
      prs: [...byUrl.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      all: both.every((b) => b.all),
      warnings: [...new Set(both.flatMap((b) => b.warnings))],
    };
  } catch (e) {
    return { prs: null, all: false, warnings: [`pull requests: ${(e as Error).message}`] };
  }
};
