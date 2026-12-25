/**
 * The app's side of "Waiting for you": the answer of `codev session waiting`
 * and which of its items the user put away.
 *
 * The command runs as a process of its own (the CLI this app ships): it reads
 * the ends of dozens of transcripts in one go, up to a second of processor
 * time, which would stop the app's main process. Its JSON is the interface,
 * the same one anybody else reads. No Electron imports.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { writeStoreFile } from './atomic-json-store';
import { askOf, itemKey, WaitingAnswer, WaitingItem, WaitingRaw } from './waiting-view/waiting-view';

/** What was put away: by account and session, the `since` of what it asked then. */
export type AwayStore = Record<string, { since: string; kind: string; at: string }>;

/** Only so that the file does not grow for ever: a question a year old is not asked any more. */
const KEEP_MS = 365 * 24 * 60 * 60 * 1000;

export const readAway = (file: string): AwayStore => {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {}; // none yet, or damaged: then nothing is away, which loses no question
  }
};

/**
 * Away until the session says something new: another question, prompt or
 * error has another time. One without a time cannot be put away: nothing
 * would tell the next one from it.
 */
export const isAway = (item: Pick<WaitingRaw, 'kind' | 'text' | 'detail' | 'since' | 'session'>, away: AwayStore): boolean => {
  const a = away[itemKey(item)];
  return !!a && !!item.since && a.kind === askOf(item) && a.since === item.since;
};

/** Put one item away, or take it back; entries nobody needs any more are dropped. */
export const setAway = (
  file: string,
  item: { key: string; kind: string; since: string },
  on: boolean,
  now = Date.now(),
): void => {
  const store = Object.fromEntries(
    Object.entries(readAway(file)).filter(([, a]) => now - Date.parse(a?.at) < KEEP_MS),
  );
  if (on) store[item.key] = { since: item.since, kind: item.kind, at: new Date(now).toISOString() };
  else delete store[item.key];
  writeStoreFile(file, store);
};

export interface WaitingDeps {
  /** Runs `codev session waiting`; its stdout. Rejects with a sentence. */
  run: () => Promise<string>;
  awayFile: string;
}

/** The items as the view shows them. Items this version does not understand are left out, not guessed at. */
export const readWaiting = async (deps: WaitingDeps): Promise<WaitingAnswer> => {
  try {
    const parsed = JSON.parse(await deps.run());
    if (!Array.isArray(parsed?.items)) throw new Error('an answer CodeV cannot read');
    const away = readAway(deps.awayFile);
    return {
      ok: true,
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(String) : [],
      items: (parsed.items as WaitingRaw[])
        .filter((i) => typeof i?.session?.sessionId === 'string' && typeof i.kind === 'string')
        .map((i): WaitingItem => ({ ...i, putAway: isAway(i, away) })),
    };
  } catch (err) {
    return { ok: false, message: (err as Error).message.split('\n')[0] };
  }
};

/** A `codev session` command of the shipped CLI through this app's own binary, as Node; its stdout. */
export const runShippedCli = (execPath: string, script: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    if (!fs.existsSync(script)) {
      reject(new Error('this build has no codev command beside it'));
      return;
    }
    execFile(
      execPath,
      [script, ...args],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        encoding: 'utf-8',
        timeout: 60_000,
        maxBuffer: 32 * 1024 * 1024,
      },
      (error, stdout) => {
        // A warning (an account that did not answer) goes to stderr; the answer still counts.
        if (!error) resolve(stdout);
        else reject(new Error(error.killed ? 'it took more than a minute' : `codev session ${args[0]} failed (${path.basename(script)})`));
      },
    );
  });

export const runWaitingCli = (execPath: string, script: string): Promise<string> => runShippedCli(execPath, script, ['waiting']);
