import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const exit = vi.fn();
vi.mock('electron', () => ({ app: { exit } }));
const written: string[] = [];
vi.mock('fs', async (original) => ({
  ...(await original<typeof import('fs')>()),
  writeSync: (fd: number, text: string) => {
    written.push(`${fd}:${text}`);
    return text.length;
  },
}));

import { cliScriptInArgv, onSecondLaunch } from './cli-launch';

const APP = '/Applications/CodeV.app/Contents/MacOS/CodeV';
const CLI = '/Applications/CodeV.app/Contents/Resources/cli';
const MCP = [APP, `${CLI}/codev-session.js`, 'mcp'];

describe('cliScriptInArgv', () => {
  it('finds a CLI script wherever Chromium put it in the argv', () => {
    expect(cliScriptInArgv(MCP)).toBe('codev-session.js');
    expect(cliScriptInArgv([APP, '--allow-file-access-from-files', `${CLI}/codev-account.js`, 'list'])).toBe('codev-account.js');
    expect(cliScriptInArgv(['/x/Electron', '/y/cli-dist/codev.js', 'session', 'mcp'])).toBe('codev.js');
  });

  it('a launch of the app names none: Finder, a terminal, switches, `yarn start`', () => {
    for (const argv of [
      [APP],
      [APP, '--remote-debugging-port=9333'],
      ['/x/node_modules/electron/dist/Electron', '.'],
      [APP, '/Users/me/git/codev'],
      [APP, '/Users/me/notes about codev-session.js.txt'],
      // argv[0] is the binary, never a script.
      ['/x/codev.js'],
    ]) {
      expect(cliScriptInArgv(argv)).toBeNull();
    }
  });
});

describe('a second launch, in the running CodeV', () => {
  it('shows the window for the app, never for a CLI command line', () => {
    expect(onSecondLaunch([APP], true)).toEqual({ show: true, reason: 'second-launch' });
    expect(onSecondLaunch(MCP, true)).toEqual({ show: false, reason: 'second-launch-ignored', script: 'codev-session.js' });
  });

  it('shows nothing during startup', () => {
    expect(onSecondLaunch([APP], false).show).toBe(false);
    expect(onSecondLaunch(MCP, false).reason).toBe('second-launch-ignored');
  });
});

describe('cli-launch-guard (the process started as the app)', () => {
  const argv = process.argv;
  beforeEach(() => {
    vi.resetModules();
    exit.mockClear();
    written.length = 0;
  });
  afterEach(() => {
    process.argv = argv;
  });

  it('exits with one line on stderr that says how to renew the config', async () => {
    process.argv = MCP;
    await import('./cli-launch-guard');
    expect(exit.mock.calls).toEqual([[64]]);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/^2:.*ELECTRON_RUN_AS_NODE.*codev account codex mcp install.*\n$/);
  });

  it('does nothing in a launch of the app', async () => {
    process.argv = [APP, '--remote-debugging-port=9333'];
    await import('./cli-launch-guard');
    expect(exit).not.toHaveBeenCalled();
    expect(written).toEqual([]);
  });

  it('main.ts runs it before anything that writes a store or takes the instance lock', () => {
    const main = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf-8');
    const at = (text: string) => {
      const i = main.indexOf(text);
      expect(i, text).toBeGreaterThanOrEqual(0);
      return i;
    };
    expect(at("import './cli-launch-guard'")).toBeLessThan(at("import './instance-setup'"));
    expect(at("import './cli-launch-guard'")).toBeLessThan(at('requestSingleInstanceLock()'));
  });
});
