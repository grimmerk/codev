/**
 * What `codev session start` made, one small file per name, until
 * `codev session finish` has taken it away: which worktree belongs to which
 * session, and which files were copied into it. The file also keeps two
 * calls with one name from starting twins: it is created first, and only one
 * call can create it.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { scheduleDir } from './scheduled-send';

export interface StartRecord {
  v: 1;
  name: string;
  /** `starting` until the session was handed over to Claude Code. */
  state: 'starting' | 'started';
  /** The process that is starting it. */
  pid: number;
  startedAt: string;
  account: string;
  /** Its config folder: a label can be renamed, or mean another account in another shell. */
  accountDir: string;
  /** The background session's short id and full id; '' while unknown. */
  id: string;
  sessionId: string;
  cwd: string;
  /** The main checkout of its repository; '' outside one. */
  repo: string;
  /** What all its worktrees share (`Repo.shared`): without a main checkout, `repo` is just the one it was started from. */
  shared: string;
  /** Null when the session was started in a folder that was there before. */
  worktree: { path: string; branch: string; commit: string } | null;
  /** Files copied by `.worktreeinclude` → their hash. */
  copied: Record<string, string>;
}

/** Beside the scheduled messages, by the same rule for a second CodeV (CODEV_INSTANCE). */
export const startsDir = (env: Record<string, string | undefined>, home: string): string =>
  path.join(path.dirname(scheduleDir({ CODEV_INSTANCE: env.CODEV_INSTANCE }, home)), 'session-starts');

/** Names are compared without regard to case, as titles are everywhere else. */
export const sameName = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

const fileOf = (dir: string, name: string): string => {
  const key = name.trim().toLowerCase();
  const plain = key.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
  return path.join(dir, `${plain ? `${plain}-` : ''}${hash}.json`);
};

const parse = (text: string): StartRecord | null => {
  try {
    const r = JSON.parse(text) as StartRecord;
    const ok =
      r && r.v === 1 && typeof r.name === 'string' && typeof r.cwd === 'string' &&
      (r.worktree === null || typeof r.worktree?.path === 'string');
    return ok ? { ...r, copied: r.copied ?? {} } : null;
  } catch {
    return null;
  }
};

export const readStart = (dir: string, name: string): StartRecord | null => {
  try {
    return parse(fs.readFileSync(fileOf(dir, name), 'utf-8'));
  } catch {
    return null;
  }
};

export const listStarts = (dir: string): StartRecord[] => {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .map((n) => {
      try {
        return parse(fs.readFileSync(path.join(dir, n), 'utf-8'));
      } catch {
        return null;
      }
    })
    .filter((r): r is StartRecord => r !== null);
};

/** Take the name. False when somebody else has it. */
export const claimStart = (dir: string, record: StartRecord): boolean => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(fileOf(dir, record.name), JSON.stringify(record, null, 2), {
      mode: 0o600,
      flag: 'wx',
    });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
};

export const updateStart = (dir: string, record: StartRecord): void => {
  const file = fileOf(dir, record.name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
};

export const dropStart = (dir: string, name: string): void =>
  fs.rmSync(fileOf(dir, name), { force: true });
