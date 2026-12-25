import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { holdsFile, parseSysctl, readHolds } from './resources';

describe('parseSysctl', () => {
  it('reads swap in GB and the pressure level', () => {
    expect(parseSysctl('total = 8192.00M  used = 6614.12M  free = 1577.88M  (encrypted)\n2\n')).toEqual({ swapUsedGB: 6.5, memoryPressure: 'warning' });
  });
  it('says null, not zero, when there is nothing to read', () => {
    expect(parseSysctl('')).toEqual({ swapUsedGB: null, memoryPressure: null });
  });
});

describe('holdsFile', () => {
  it('follows the instance, not the folder of the usage readings', () => {
    expect(holdsFile({ CODEV_USAGE_DIR: '/x/usage' }, '/h')).toBe('/h/.config/codev/now.json');
    expect(holdsFile({ CODEV_INSTANCE: 'try' }, '/h')).toBe('/h/.config/codev-try/now.json');
  });
});

describe('readHolds', () => {
  let dir: string;
  let config: string;
  const now = Date.now();
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-holds-'));
    config = path.join(dir, 'now.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (value: unknown) => fs.writeFileSync(config, JSON.stringify(value));

  it('lists what exists, who has a lock and whether that process still runs', () => {
    const lock = path.join(dir, 'heavy.lock');
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'owner'), `builder 08:10 pid ${process.pid}\n`);
    const gone = path.join(dir, 'gone.lock');
    fs.writeFileSync(gone, 'somebody pid 99999999');
    const pause = path.join(dir, 'PAUSE');
    fs.writeFileSync(pause, 'game until 10:00');
    fs.utimesSync(pause, now / 1000 - 600, now / 1000 - 600);
    write({
      locks: [{ name: 'heavy work', path: lock }, { path: gone }, { name: 'free', path: path.join(dir, 'free.lock') }],
      holds: [{ name: 'no builds', path: pause }, 7, { name: 'no path' }],
    });
    const r = readHolds(config, now);
    expect(r.locks).toMatchObject([
      { name: 'heavy work', text: `builder 08:10 pid ${process.pid}`, ownerAlive: true },
      { name: 'gone.lock', ownerAlive: false },
    ]);
    expect(r.holds).toEqual([{ name: 'no builds', ageSeconds: 600, text: 'game until 10:00' }]);
    expect(r.warnings).toEqual([]);
  });

  it('is silent without the file and warns about a broken one', () => {
    expect(readHolds(config, now)).toEqual({ locks: [], holds: [], warnings: [] });
    fs.writeFileSync(config, '{');
    expect(readHolds(config, now).warnings).toEqual([expect.stringContaining('now.json')]);
  });
});
