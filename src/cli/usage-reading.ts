/**
 * How much of an account's usage limits is used, from files anything may
 * write: CodeV asks no server and no private file of Claude Code.
 *
 * Claude Code hands these numbers to a status-line command (`rate_limits`,
 * https://code.claude.com/docs/en/statusline) and to mods, and keeps them in
 * no file it documents. So the interface is a folder, `usage` in CodeV's store
 * directory (`CODEV_USAGE_DIR` names another), with any number of `*.json`
 * files in one of two shapes:
 *
 *   {"version":1,"at":"2026-12-25T00:10:00Z","windows":[
 *     {"kind":"five_hour","percent":42,"resetsAt":"2026-12-25T03:00:00Z"}]}
 *       The account is the file's name (`main.json`), or a field `account`
 *       or `configDir`. Times: ISO 8601 or epoch, in seconds or milliseconds.
 *
 *   what Claude Code gives a status-line command, saved as it is: one line of
 *       shell is then enough. The account comes from `transcript_path`.
 *
 * README, "Usage limits", shows how to write one.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { readLastActivity } from './session-transcript';

export interface UsageAccount {
  label: string;
  dir: string;
}

export interface UsageReading {
  account: string;
  /** `five_hour`, `seven_day`; another one is passed on as it is called. */
  kind: string;
  /** 0 to 100. */
  percent: number;
  /** Epoch ms; null when the reading does not say. */
  resetsAt: number | null;
  /** When it was read, epoch ms. */
  at: number;
  ageMs: number;
  /** Over 30 minutes old: other sessions may have used much since. */
  stale: boolean;
}

export interface UsageAnswer {
  /** Null: no usable reading anywhere. That says nothing about any account. */
  readings: UsageReading[] | null;
  warnings: string[];
}

export const STALE_MS = 30 * 60 * 1000;
/** The longest window there is lasts a week: an older file holds nothing that is still true. */
const KEEP_MS = 8 * 24 * 60 * 60 * 1000;
/** A clock that is a little ahead is no reason to drop a reading. */
const AHEAD_MS = 5 * 60 * 1000;

/** The same rule as instance.ts `instanceName`, as scheduled-send.ts has it. */
const INSTANCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The folder for this environment. Throws on an unusable CODEV_INSTANCE, never the real store instead. Pure. */
export const usageDir = (env: Record<string, string | undefined>, home: string): string => {
  const set = env.CODEV_USAGE_DIR;
  if (set && set.trim()) return path.resolve(set.trim());
  const name = (env.CODEV_INSTANCE ?? '').trim();
  if (name && !INSTANCE_NAME_RE.test(name)) {
    throw new Error(`CODEV_INSTANCE=${JSON.stringify(env.CODEV_INSTANCE)} is not a valid instance name`);
  }
  return path.join(home, '.config', name ? `codev-${name}` : 'codev', 'usage');
};

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

/** ISO 8601, or epoch in seconds or milliseconds; null when it is none of them. Pure. */
const timeOf = (v: unknown): number | null => {
  const ms = typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
};

type RawReading = Pick<UsageReading, 'kind' | 'percent' | 'resetsAt'>;

const windowsOf = (list: [unknown, unknown, unknown][]): RawReading[] =>
  list
    .filter(([kind, percent]) => typeof kind === 'string' && kind !== '' && typeof percent === 'number' && Number.isFinite(percent) && percent >= 0)
    .map(([kind, percent, reset]) => ({ kind: kind as string, percent: percent as number, resetsAt: timeOf(reset) }));

/** What one file says, before its time and account are judged; null when it is neither shape. Pure. */
export const parseUsageFile = (
  value: unknown,
): { at: number | null; account?: string; configDir?: string; transcript?: string; windows: RawReading[] } | null => {
  const o = value as Json;
  if (!o || typeof o !== 'object') return null;
  if (Array.isArray(o.windows)) {
    return {
      at: timeOf(o.at),
      account: typeof o.account === 'string' ? o.account : undefined,
      configDir: typeof o.configDir === 'string' ? o.configDir : undefined,
      windows: windowsOf(o.windows.map((w: Json) => [w?.kind, w?.percent, w?.resetsAt])),
    };
  }
  if (typeof o.transcript_path !== 'string') return null;
  // `<config dir>/projects/<folder>/<session>.jsonl`. `rate_limits` is absent before the first answer.
  const cut = o.transcript_path.lastIndexOf('/projects/');
  const limits = o.rate_limits && typeof o.rate_limits === 'object' ? o.rate_limits : {};
  return {
    at: null,
    configDir: cut > 0 ? o.transcript_path.slice(0, cut) : undefined,
    transcript: o.transcript_path,
    windows: windowsOf(Object.entries<Json>(limits).map(([kind, w]) => [kind, w?.used_percentage, w?.resets_at])),
  };
};

const real = (p: string): string => {
  const full = p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
  try {
    return fs.realpathSync(full);
  } catch {
    return path.resolve(full);
  }
};

/**
 * The newest reading of each account and window. A window past its reset is
 * dropped: it is empty again, nobody has measured by how much. Reads only.
 */
export const readUsage = (
  accounts: readonly UsageAccount[],
  opts: { dir?: string; now?: number } = {},
): UsageAnswer => {
  const now = opts.now ?? Date.now();
  const warnings: string[] = [];
  const none = (): UsageAnswer => ({ readings: null, warnings });
  let dir: string;
  let names: string[];
  try {
    dir = opts.dir ?? usageDir(process.env, os.homedir());
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('.'));
  } catch (e) {
    // Nobody writes readings here: no fault, there is just nothing to say.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') warnings.push(`usage readings: ${(e as Error).message}`);
    return none();
  }
  const newest = new Map<string, UsageReading>();
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const stat = fs.statSync(file);
      // Reading a named pipe would wait for ever.
      if (!stat.isFile()) continue;
      const mtime = stat.mtimeMs;
      if (now - mtime > KEEP_MS) continue;
      const said = parseUsageFile(JSON.parse(fs.readFileSync(file, 'utf-8')));
      if (!said) {
        warnings.push(`usage readings: ${name} has neither form that CodeV reads`);
        continue;
      }
      const label = said.account ?? (said.configDir ? undefined : path.basename(name, '.json'));
      const home = said.configDir && real(said.configDir);
      const account = accounts.find((a) => (label !== undefined ? a.label === label : real(a.dir) === home));
      if (!account) {
        warnings.push(`usage readings: ${name} is of an account CodeV does not know${label === undefined ? '' : ` ("${label}")`}`);
        continue;
      }
      if (said.windows.length === 0) {
        // A status line has none before the first answer; a file written for CodeV should.
        if (!said.transcript) warnings.push(`usage readings: ${name} has no window with a kind and a percent that is a number`);
        continue;
      }
      // An idle session draws its status line again with the numbers of its
      // last answer: those are as old as the last thing its transcript has.
      const spoke = said.transcript ? readLastActivity(said.transcript) : 0;
      const at = said.at ?? (spoke ? Math.min(mtime, spoke) : mtime);
      if (at > now + AHEAD_MS || now - at > KEEP_MS) continue;
      for (const w of said.windows) {
        if (w.resetsAt !== null && w.resetsAt <= now) continue;
        const key = `${account.label}\0${w.kind}`;
        const have = newest.get(key);
        // Of two readings of one time the higher: use only grows within a window.
        if (have && (have.at > at || (have.at === at && have.percent >= w.percent))) continue;
        const ageMs = Math.max(0, now - at);
        newest.set(key, { account: account.label, ...w, at, ageMs, stale: ageMs > STALE_MS });
      }
    } catch (e) {
      warnings.push(`usage readings: ${name} could not be read (${(e as Error).message.split('\n')[0]})`);
    }
  }
  if (newest.size === 0) return none();
  const order = (r: UsageReading) => accounts.findIndex((a) => a.label === r.account);
  return { readings: [...newest.values()].sort((a, b) => order(a) - order(b) || a.kind.localeCompare(b.kind)), warnings };
};
