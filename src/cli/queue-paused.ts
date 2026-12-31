/**
 * A job of `codev queue` that CodeV has paused (session-pause-run.ts): it
 * keeps its turn, so all others wait until somebody continues it. Whoever
 * waits, and whoever pauses, is told so. Reads the file of the paused
 * programs; a waiting job starts no process for it.
 */
import * as fs from 'fs';
import * as os from 'os';

import type { Ticket } from './queue';
import { PausedRecord, parsePaused } from './session-pause';
import { pausedFile } from './session-pause-run';

/** What is paused by CodeV's file; [] when it cannot be read, since the queue goes on without it. */
export const readPaused = (
  env: Record<string, string | undefined> = process.env,
): PausedRecord[] => {
  try {
    const file = pausedFile(env, env.HOME || os.homedir());
    return parsePaused(JSON.parse(fs.readFileSync(file, 'utf-8'))) ?? [];
  } catch {
    return [];
  }
};

export interface PauseOfJob {
  sessionId: string;
  /** Epoch ms. */
  since: number;
}

/** The pause that holds this job, if one does. Pure. */
export const pauseOf = (
  t: Pick<Ticket, 'pid' | 'commandPid' | 'waitsSince'>,
  records: readonly PausedRecord[],
): PauseOfJob | undefined => {
  for (const r of records)
    for (const p of r.processes)
      // Told to stop since the job is there: an older note means another process that had the number.
      if ((p.pid === t.pid || p.pid === t.commandPid) && p.at >= t.waitsSince)
        return { sessionId: r.sessionId, since: p.at };
  return undefined;
};

export const continueWith = (p: Pick<PauseOfJob, 'sessionId'>): string =>
  `codev session unpause ${p.sessionId.slice(0, 8)}`;
