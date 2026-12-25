import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createFeatureUse } from './feature-use';

let dir: string;
let file: string;
let on: boolean;
let clock: number;
let run: (() => void)[];

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-use-'));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  file = path.join(dir, `${Math.random()}.json`);
  on = true;
  clock = new Date(2026, 11, 25, 23, 59).getTime();
  run = [];
});
const counter = () => createFeatureUse({ file: () => file, isOn: () => on, now: () => clock, later: (fn) => void run.push(fn) });
const stored = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : null);

describe('createFeatureUse', () => {
  it('writes nothing while it is off, also what was counted just before', () => {
    const c = counter();
    c.count('quote.text');
    on = false;
    c.count('quote.text');
    c.flush();
    expect(stored()).toBeNull();
  });

  it('adds up by the local day, many uses in one write', () => {
    const c = counter();
    c.count('quote.text');
    c.count('quote.text');
    clock += 2 * 60 * 1000; // past midnight
    c.count('reply.panel');
    expect(run).toHaveLength(1);
    run[0]();
    expect(stored()).toEqual({ '2026-12-25': { 'quote.text': 2 }, '2026-12-26': { 'reply.panel': 1 } });
    c.count('reply.panel');
    run[1]();
    expect(stored()['2026-12-26']).toEqual({ 'reply.panel': 2 });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('takes only names of its list, so no text can get into the file', () => {
    const c = counter();
    for (const name of ['a private title', '/Users/someone/work', 'quote.text ', '', null, 7, { a: 1 }]) c.count(name);
    c.flush();
    expect(stored()).toBeNull();
    c.count('quote.text');
    c.flush();
    expect(Object.keys(stored()['2026-12-25'])).toEqual(['quote.text']);
  });

  it('keeps the counts of a newer version, and a file it cannot read', () => {
    fs.writeFileSync(file, JSON.stringify({ '2026-12-24': { 'room.openAll-2': 3 } }));
    const c = counter();
    c.count('quote.all');
    c.flush();
    expect(stored()).toEqual({ '2026-12-24': { 'room.openAll-2': 3 }, '2026-12-25': { 'quote.all': 1 } });
    fs.writeFileSync(file, 'notes of my own');
    c.count('quote.all');
    c.flush();
    expect(fs.readFileSync(file, 'utf-8')).toBe('notes of my own');
  });

  it('starts again when the file was deleted, and keeps half a year', () => {
    const c = counter();
    // Every third day for a year: by the calendar, not by the number of entries.
    for (let i = 0; i < 122; i++) {
      c.count('quote.text');
      clock += 3 * 24 * 3600 * 1000;
    }
    c.flush();
    expect(Object.keys(stored()).length).toBeGreaterThan(55);
    expect(Object.keys(stored()).length).toBeLessThan(65);
    fs.unlinkSync(file);
    c.count('quote.text');
    c.flush();
    expect(Object.keys(stored())).toHaveLength(1);
  });
});
