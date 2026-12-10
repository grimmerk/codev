import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getEnrichmentCachePath } from './enrichment-cache';
import {
  configDir,
  DEFAULT_SERVER_PORT,
  devServerPorts,
  instanceArchiveDir,
  instanceName,
  instanceShortcuts,
  instanceTitle,
  realConfigDir,
  REMOTE_ACCESS_DEFAULT_PORT,
  seedStores,
  serverPort,
  testInstanceAccelerator,
  userDataDir,
} from './instance';
import { DEFAULT_LOCAL_PORT, getRemoteAccessConfigPath } from './remote-access/config';
import { defaultSwitchLogPath } from './switch-timing-log';

describe('instanceName', () => {
  it('is null for the normal app (unset, empty or blank)', () => {
    expect(instanceName({})).toBeNull();
    expect(instanceName({ CODEV_INSTANCE: '' })).toBeNull();
    expect(instanceName({ CODEV_INSTANCE: '  ' })).toBeNull();
  });

  it('accepts a short lowercase name', () => {
    expect(instanceName({ CODEV_INSTANCE: 'test' })).toBe('test');
    expect(instanceName({ CODEV_INSTANCE: ' nightly-2 ' })).toBe('nightly-2');
  });

  it('throws instead of falling back to the real app on an unusable name', () => {
    for (const bad of ['Test', '../x', 'a/b', '-x', 'a b', 'x'.repeat(33)]) {
      expect(() => instanceName({ CODEV_INSTANCE: bad })).toThrow(/CODEV_INSTANCE/);
    }
  });
});

describe('serverPort', () => {
  it('is 55688 for the normal app, even with CODEV_SERVER_PORT exported', () => {
    expect(serverPort({})).toBe(55688);
    expect(serverPort({ CODEV_SERVER_PORT: '56000' })).toBe(55688);
  });

  it('gives a test instance a stable port of its own, never 55688', () => {
    const names = ['test', 'agent', 'nightly', 'a', 'review-2'];
    for (const n of names) {
      const p = serverPort({ CODEV_INSTANCE: n });
      expect(p).not.toBe(DEFAULT_SERVER_PORT);
      expect(p).toBeGreaterThanOrEqual(55700);
      expect(p).toBeLessThan(55800);
      expect(serverPort({ CODEV_INSTANCE: n })).toBe(p);
    }
    // Different names usually land on different ports (not guaranteed in
    // general; these two are checked).
    expect(serverPort({ CODEV_INSTANCE: 'test' })).not.toBe(
      serverPort({ CODEV_INSTANCE: 'agent' }),
    );
  });

  it("never derives Remote Access's default port, which the installed app may hold", () => {
    // 'instance-3' hashes to 55790; 'x29' and 'x32' share 55794 (a known collision).
    expect(REMOTE_ACCESS_DEFAULT_PORT).toBe(DEFAULT_LOCAL_PORT);
    expect(serverPort({ CODEV_INSTANCE: 'instance-3' })).toBe(55800);
    expect(serverPort({ CODEV_INSTANCE: 'x29' })).toBe(55794);
    for (let i = 0; i < 2000; i++) {
      expect(serverPort({ CODEV_INSTANCE: `n${i}` })).not.toBe(DEFAULT_LOCAL_PORT);
    }
  });

  it('honours CODEV_SERVER_PORT in a test instance and rejects bad values', () => {
    expect(serverPort({ CODEV_INSTANCE: 'test', CODEV_SERVER_PORT: '56001' })).toBe(56001);
    expect(serverPort({ CODEV_INSTANCE: 'test', CODEV_SERVER_PORT: '' })).toBe(
      serverPort({ CODEV_INSTANCE: 'test' }),
    );
    for (const bad of ['80', '70000', 'abc', '5600.5', '55688']) {
      expect(() =>
        serverPort({ CODEV_INSTANCE: 'test', CODEV_SERVER_PORT: bad }),
      ).toThrow(/CODEV_SERVER_PORT/);
    }
  });
});

describe('devServerPorts', () => {
  it("keeps Forge's defaults for a normal yarn start", () => {
    expect(devServerPorts({})).toEqual({ port: 3000, loggerPort: 9000 });
  });

  it('moves both ports off the defaults in a test instance', () => {
    const p = devServerPorts({ CODEV_INSTANCE: 'agent' });
    expect(p.port).toBeGreaterThanOrEqual(3100);
    expect(p.port).toBeLessThan(3200);
    expect(p.loggerPort).toBeGreaterThanOrEqual(9100);
    expect(p.loggerPort).toBeLessThan(9200);
    expect(
      devServerPorts({
        CODEV_INSTANCE: 'agent',
        CODEV_DEV_PORT: '4555',
        CODEV_DEV_LOGGER_PORT: '9555',
      }),
    ).toEqual({ port: 4555, loggerPort: 9555 });
    expect(() =>
      devServerPorts({ CODEV_INSTANCE: 'agent', CODEV_DEV_PORT: '1' }),
    ).toThrow(/CODEV_DEV_PORT/);
  });

  it('rejects two of the three ports being the same', () => {
    const agent = { CODEV_INSTANCE: 'agent' };
    for (const env of [
      { ...agent, CODEV_DEV_PORT: '4555', CODEV_DEV_LOGGER_PORT: '4555' },
      { ...agent, CODEV_DEV_PORT: String(serverPort(agent)) },
      { ...agent, CODEV_SERVER_PORT: '9555', CODEV_DEV_LOGGER_PORT: '9555' },
    ]) {
      expect(() => devServerPorts(env)).toThrow(/must all differ/);
    }
  });
});

describe('paths', () => {
  const appData = '/Users/u/Library/Application Support';

  it('keeps the normal app on its existing userData and store directory', () => {
    expect(userDataDir(appData, 'CodeV', null)).toBe(`${appData}/CodeV`);
    expect(configDir('/Users/u', null)).toBe('/Users/u/.config/codev');
    expect(realConfigDir('/Users/u')).toBe('/Users/u/.config/codev');
  });

  it('gives a test instance its own userData and store directory', () => {
    expect(userDataDir(appData, 'CodeV', 'test')).toBe(`${appData}/CodeV-test`);
    expect(configDir('/Users/u', 'test')).toBe('/Users/u/.config/codev-test');
  });
});

describe('store paths follow CODEV_INSTANCE', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('resolves store paths under ~/.config/codev-<name> in a test instance', () => {
    delete process.env.CODEV_REMOTE_ACCESS_CONFIG;
    process.env.CODEV_INSTANCE = 'unit';
    const own = path.join(os.homedir(), '.config', 'codev-unit') + path.sep;
    for (const p of [getEnrichmentCachePath(), defaultSwitchLogPath(), getRemoteAccessConfigPath()]) {
      expect(p.startsWith(own)).toBe(true);
    }
  });

  it('keeps the normal paths without it', () => {
    delete process.env.CODEV_REMOTE_ACCESS_CONFIG;
    delete process.env.CODEV_INSTANCE;
    expect(getEnrichmentCachePath()).toBe(
      path.join(os.homedir(), '.config', 'codev', 'enrichment-cache.json'),
    );
  });
});

describe('instanceArchiveDir: a test instance never shares the real transcript archive', () => {
  it('a test instance gets its own archive under its store directory', () => {
    expect(instanceArchiveDir({ CODEV_INSTANCE: 'qa' }, '/h')).toBe('/h/.config/codev-qa/transcript-archive');
  });

  it('the normal app, and an explicit CODEV_ARCHIVE_DIR, are left alone', () => {
    expect(instanceArchiveDir({}, '/h')).toBeNull();
    expect(instanceArchiveDir({ CODEV_INSTANCE: '  ' }, '/h')).toBeNull();
    expect(instanceArchiveDir({ CODEV_INSTANCE: 'qa', CODEV_ARCHIVE_DIR: '/tmp/a' }, '/h')).toBeNull();
    // A blank override is no override.
    expect(instanceArchiveDir({ CODEV_INSTANCE: 'qa', CODEV_ARCHIVE_DIR: ' ' }, '/h')).toBe(
      '/h/.config/codev-qa/transcript-archive',
    );
  });

  it('an unusable name throws rather than fall back to the real archive', () => {
    expect(() => instanceArchiveDir({ CODEV_INSTANCE: 'Bad Name' }, '/h')).toThrow();
  });
});

describe('seedStores', () => {
  let root: string;
  let real: string;
  let mine: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-instance-'));
    real = path.join(root, 'codev');
    mine = path.join(root, 'codev-test');
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, 'session-marks.json'), '{"real":1}');
    fs.writeFileSync(path.join(real, 'session-lists.json'), '{"lists":1}');
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('copies what the instance lacks, skips what the real dir lacks', () => {
    const copied = seedStores(real, mine, [
      'session-marks.json',
      'session-lists.json',
      'enrichment-cache.json',
    ]);
    expect(copied).toEqual(['session-marks.json', 'session-lists.json']);
    expect(fs.readFileSync(path.join(mine, 'session-marks.json'), 'utf-8')).toBe('{"real":1}');
    expect(fs.existsSync(path.join(mine, 'enrichment-cache.json'))).toBe(false);
    expect(fs.statSync(path.join(mine, 'session-marks.json')).mode & 0o777).toBe(0o600);
  });

  it("never overwrites the instance's own changes, never touches the real dir", () => {
    fs.mkdirSync(mine);
    fs.writeFileSync(path.join(mine, 'session-marks.json'), '{"mine":1}');
    const copied = seedStores(real, mine, ['session-marks.json']);
    expect(copied).toEqual([]);
    expect(fs.readFileSync(path.join(mine, 'session-marks.json'), 'utf-8')).toBe('{"mine":1}');
    expect(fs.readFileSync(path.join(real, 'session-marks.json'), 'utf-8')).toBe('{"real":1}');
  });

  it('does nothing when both directories are the same', () => {
    expect(seedStores(real, real + '/', ['session-marks.json'])).toEqual([]);
  });
});

describe('shortcuts and titles', () => {
  it('adds Alt before the key so both instances can register', () => {
    expect(testInstanceAccelerator('Command+Control+R')).toBe('Command+Control+Alt+R');
    expect(testInstanceAccelerator('CommandOrControl+Shift+K')).toBe(
      'CommandOrControl+Shift+Alt+K',
    );
  });

  it('leaves an accelerator that already has Alt/Option, or no modifier, alone', () => {
    expect(testInstanceAccelerator('Command+Alt+R')).toBe('Command+Alt+R');
    expect(testInstanceAccelerator('Option+Control+R')).toBe('Option+Control+R');
    expect(testInstanceAccelerator('F5')).toBe('F5');
  });

  it('maps every default only in a test instance', () => {
    const defaults = { quickSwitcher: 'Command+Control+R', terminal: 'Command+Control+T' };
    expect(instanceShortcuts(defaults, null)).toEqual(defaults);
    expect(instanceShortcuts(defaults, 'test')).toEqual({
      quickSwitcher: 'Command+Control+Alt+R',
      terminal: 'Command+Control+Alt+T',
    });
  });

  it('names the instance in titles', () => {
    expect(instanceTitle('CodeV Quick Switcher', null)).toBe('CodeV Quick Switcher');
    expect(instanceTitle('CodeV Quick Switcher', 'test')).toBe('CodeV Quick Switcher [test]');
  });
});
