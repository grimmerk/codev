/**
 * Which build gets the pill's native addon, and that every way it can fail
 * leaves the pill as it was: `false`, one log line, no throw. What the call
 * does to a click needs a real window and a real mouse; it is measured by
 * hand (docs/session-status-hooks-design.md, "Notch pill").
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createActivationGuard,
  mayUsePillAddon,
  PILL_ADDON_BUILT,
  PILL_ADDON_FILE,
  pillAddonDeps,
  type PillAddonDeps,
  placePillAddon,
} from './pill-no-activate';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-pill-addon-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('packaging', () => {
  it('puts the addon into the notarized build', () => {
    const built = path.join(dir, 'built.node');
    fs.writeFileSync(built, 'binary');
    const build = () => fs.writeFileSync(built, 'fresh binary');
    expect(placePillAddon('darwin', dir, build, built)).toBe(true);
    expect(fs.readFileSync(path.join(dir, PILL_ADDON_FILE), 'utf-8')).toBe('fresh binary');
  });

  it('neither builds nor puts it into the Mac App Store build', () => {
    const built = path.join(dir, 'built.node');
    fs.writeFileSync(built, 'binary');
    let builds = 0;
    expect(placePillAddon('mas', dir, () => builds++, built)).toBe(false);
    expect(builds).toBe(0);
    expect(fs.existsSync(path.join(dir, PILL_ADDON_FILE))).toBe(false);
    expect(mayUsePillAddon('mas')).toBe(false);
  });

  it('refuses to package the notarized build without it', () => {
    const missing = path.join(dir, 'missing');
    expect(() => placePillAddon('darwin', dir, () => undefined, missing)).toThrow(/is missing/);
    const failed = () => {
      throw new Error('clang++ failed');
    };
    expect(() => placePillAddon('darwin', dir, failed, missing)).toThrow(/clang/);
  });
});

describe('createActivationGuard', () => {
  const HANDLE = Buffer.alloc(8);
  let logs: string[];
  let loads: string[];
  let calls: Buffer[];
  let kept: Buffer[];
  const guard = (extra: Partial<PillAddonDeps> = {}) =>
    createActivationGuard({
      platform: 'darwin',
      release: '27.0.0',
      file: '/app/pill-no-activate.node',
      load: (file) => {
        loads.push(file);
        return { preventActivation: (h: Buffer) => calls.push(h) > 0, keepWhenHidden: (h: Buffer) => kept.push(h) };
      },
      log: (m) => logs.push(m),
      ...extra,
    });
  beforeEach(() => {
    logs = [];
    loads = [];
    calls = [];
    kept = [];
  });

  it('loads the addon once and calls it for every show', () => {
    const prevent = guard();
    expect([prevent(HANDLE), prevent(HANDLE)]).toEqual([true, true]);
    expect(loads).toEqual(['/app/pill-no-activate.node']);
    expect(calls).toEqual([HANDLE, HANDLE]);
    expect(logs).toEqual([]);
  });

  it('is not even loaded in a Mac App Store build', () => {
    for (const extra of [{ platform: 'mas' }, { platform: 'linux' }]) {
      expect(guard(extra)(HANDLE)).toBe(false);
    }
    expect(loads).toEqual([]);
    expect(kept).toEqual([]);
    expect(logs).toEqual([]);
  });

  it('a macOS without the click bug gets no private call, but its pill stays while CodeV is hidden', () => {
    for (const release of ['26.6.2', '']) expect(guard({ release })(HANDLE)).toBe(false);
    expect(calls).toEqual([]);
    expect(kept).toEqual([HANDLE, HANDLE]);
    expect(logs).toEqual([]);
  });

  it('keeping it on screen can fail without costing the click fix', () => {
    const prevent = guard({
      load: () => ({ preventActivation: () => true, keepWhenHidden: () => { throw new Error('boom'); } }),
    });
    expect([prevent(HANDLE), prevent(HANDLE)]).toEqual([true, true]);
    expect(logs).toHaveLength(1);
  });

  it('works on a later macOS too', () => {
    expect(guard({ release: '28.1.0' })(HANDLE)).toBe(true);
  });

  const failures: [string, Partial<PillAddonDeps>, RegExp][] = [
    ['no such method in this macOS', { load: () => ({ preventActivation: () => false }) }, /_setPreventsActivation/],
    ['the call throws', { load: () => ({ preventActivation: () => { throw new Error('boom'); } }) }, /boom/],
    ['a file without the function', { load: () => ({}) }, /no preventActivation/],
    ['an empty export', { load: (): unknown => null }, /no preventActivation/],
    ['a load error', { load: () => { throw new Error('incompatible architecture'); } }, /incompatible architecture/],
  ];
  it.each(failures)('%s: false, one log line, no second try', (_name, extra, message) => {
    const prevent = guard(extra);
    expect([prevent(HANDLE), prevent(HANDLE), prevent(HANDLE)]).toEqual([false, false, false]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(message);
  });

  it('a missing file and a file that is no library: the real loader’s error is caught', () => {
    const { load } = pillAddonDeps(false, '/repo');
    const junk = path.join(dir, 'junk.node');
    fs.writeFileSync(junk, 'not a library');
    for (const file of [path.join(dir, 'missing.node'), junk]) {
      expect(guard({ file, load })(HANDLE)).toBe(false);
    }
    expect(logs).toHaveLength(2);
  });

  // Built when CodeV is packaged (or by native/pill-no-activate/build.sh), macOS only.
  it.skipIf(process.platform !== 'darwin' || !fs.existsSync(PILL_ADDON_BUILT))(
    'the built addon loads, and answers false to anything but a window handle',
    () => {
      const { load } = pillAddonDeps(false, '/repo');
      const { preventActivation, keepWhenHidden } = load(path.resolve(PILL_ADDON_BUILT)) as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      for (const args of [[], ['x'], [Buffer.alloc(3)], [null]]) {
        expect(preventActivation(...args)).toBe(false);
        expect(keepWhenHidden(...args)).toBe(false);
      }
    },
  );
});
