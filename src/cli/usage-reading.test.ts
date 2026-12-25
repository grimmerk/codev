import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readUsage, usageDir } from './usage-reading';

const NOW = Date.parse('2026-12-25T08:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

describe('readUsage', () => {
  let root: string;
  let dir: string;
  let accounts: { label: string; dir: string }[];

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-usage-'));
    dir = path.join(root, 'usage');
    fs.mkdirSync(dir);
    accounts = ['home', 'office'].map((label) => ({ label, dir: path.join(root, `.claude-${label}`) }));
    for (const a of accounts) fs.mkdirSync(path.join(a.dir, 'projects', 'p'), { recursive: true });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const put = (name: string, value: unknown, at = NOW): string => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    fs.utimesSync(file, at / 1000, at / 1000);
    return file;
  };
  const own = (percent: number, at: unknown, over: object = {}) => ({
    version: 1,
    at,
    windows: [{ kind: 'five_hour', percent, resetsAt: new Date(NOW + 2 * HOUR).toISOString() }],
    ...over,
  });
  /** What Claude Code gives a status line, from a session whose last record is of `spoke`. */
  const statusLine = (account: number, session: string, percent: number, spoke: number) => {
    const file = path.join(accounts[account].dir, 'projects', 'p', `${session}.jsonl`);
    fs.writeFileSync(file, `${JSON.stringify({ type: 'assistant', timestamp: new Date(spoke).toISOString() })}\n`);
    return {
      session_id: session,
      transcript_path: file,
      rate_limits: { five_hour: { used_percentage: percent, resets_at: (NOW + 2 * HOUR) / 1000 } },
    };
  };
  const read = () => readUsage(accounts, { dir, now: NOW });

  it('reads the neutral form, the account from the file name or a field', () => {
    put('home.json', own(42, NOW - MIN));
    put('from-a-script.json', own(7, new Date(NOW - 2 * MIN).toISOString(), { configDir: accounts[1].dir }));
    expect(read()).toEqual({
      readings: [
        { account: 'home', kind: 'five_hour', percent: 42, resetsAt: NOW + 2 * HOUR, at: NOW - MIN, ageMs: MIN, stale: false },
        { account: 'office', kind: 'five_hour', percent: 7, resetsAt: NOW + 2 * HOUR, at: NOW - 2 * MIN, ageMs: 2 * MIN, stale: false },
      ],
      warnings: [],
    });
  });

  it('dates a saved status line by its session, not by the file: an idle one draws old numbers again', () => {
    put('busy.json', statusLine(0, 'busy', 60, NOW - 3 * MIN), NOW - 3 * MIN);
    put('idle.json', statusLine(0, 'idle', 20, NOW - 5 * HOUR), NOW - MIN);
    expect(read().readings).toMatchObject([{ account: 'home', percent: 60, ageMs: 3 * MIN }]);
  });

  it('says that nothing is known with null, never with an empty list', () => {
    expect(read()).toEqual({ readings: null, warnings: [] });
    expect(readUsage(accounts, { dir: path.join(root, 'none'), now: NOW })).toEqual({ readings: null, warnings: [] });
    const quiet = statusLine(0, 'new', 0, NOW);
    put('new.json', { ...quiet, rate_limits: undefined }); // before the first answer
    expect(read()).toEqual({ readings: null, warnings: [] });
  });

  it('drops a window past its reset and marks a reading over 30 minutes old', () => {
    const windows = [
      { kind: 'five_hour', percent: 99, resetsAt: (NOW - MIN) / 1000 },
      { kind: 'seven_day', percent: 30, resetsAt: (NOW + 50 * HOUR) / 1000 },
    ];
    put('home.json', { at: NOW - 31 * MIN, windows });
    expect(read().readings).toMatchObject([{ kind: 'seven_day', percent: 30, stale: true, resetsAt: NOW + 50 * HOUR }]);
  });

  it('warns about a file it cannot read and keeps the others', () => {
    put('home.json', own(42, NOW));
    put('half.json', '{"version":1,"at"');
    put('other.json', { hello: 1 });
    // No regular file is opened: a named pipe would never end.
    fs.mkdirSync(path.join(dir, 'folder.json'));
    const { readings, warnings } = read();
    expect(readings).toHaveLength(1);
    expect(warnings.sort()).toEqual([
      expect.stringContaining('half.json could not be read'),
      expect.stringContaining('other.json has neither form'),
    ]);
  });

  it('does not use an unknown account, a time in the future or a number that is none, and says what is wrong', () => {
    put('stranger.json', own(50, NOW));
    put('home.json', own(50, NOW + HOUR));
    put('office.json', { at: NOW, windows: [{ kind: 'five_hour', percent: '42' }, { percent: 3 }, null] });
    const { readings, warnings } = read();
    expect(readings).toBeNull();
    expect(warnings.sort()).toEqual([
      expect.stringContaining('office.json has no window'),
      expect.stringContaining('stranger.json is of an account CodeV does not know ("stranger")'),
    ]);
  });
});

describe('usageDir', () => {
  it('keeps a test instance out of the real store', () => {
    expect(usageDir({}, '/h')).toBe('/h/.config/codev/usage');
    expect(usageDir({ CODEV_INSTANCE: 'try-1' }, '/h')).toBe('/h/.config/codev-try-1/usage');
    expect(usageDir({ CODEV_USAGE_DIR: '/x/u', CODEV_INSTANCE: 'try-1' }, '/h')).toBe('/x/u');
    expect(() => usageDir({ CODEV_INSTANCE: '../real' }, '/h')).toThrow('not a valid instance name');
  });
});
