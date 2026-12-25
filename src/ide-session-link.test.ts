/**
 * Which IDE the link to a Claude Code tab goes to (#107): the one of
 * Settings → General → IDE. VS Code and Cursor each register their own scheme
 * only, so a `vscode://` link never reaches Cursor.
 *
 * `open` is replaced: nothing is opened. The home folder is a temporary one,
 * where a test writes the lock files of the extension's windows.
 */
import * as fs from 'fs';
import { createRequire } from 'module';
import * as path from 'path';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const hoisted = vi.hoisted(() => {
  const realHome = process.env.HOME;
  const home = `${process.env.TMPDIR || '/tmp'}/codev-ide-link-home-${process.pid}-${Date.now()}`;
  process.env.HOME = home;
  return { realHome, home };
});

import {
  launchNewClaudeSession,
  openSessionInVSCode,
} from './claude-session-utility';
import { IDEMode } from './ide-enum';
import { updateCurrentIDEMode } from './vscode-based-ide-utility';

// The module object the code under test reaches with `require`.
const childProcess = createRequire(__filename)('child_process');

const SID = '6b2d4f1a-4444-4444-8444-ddddddddddd4';
const PROJECT = '/w/api';
const LOCKS = path.join(hoisted.home, '.claude', 'ide');
const CODE = ['-b', 'com.microsoft.VSCode', PROJECT];
const CURSOR = ['-b', 'com.todesktop.230313mzl4w4u92', PROJECT];

let opened: string[][];

/** A window of the extension with the project open, in the app of this name. */
const windowOpen = (ideName: string) =>
  fs.writeFileSync(
    path.join(LOCKS, `${ideName.length}.lock`),
    JSON.stringify({ pid: process.pid, workspaceFolders: [PROJECT], ideName }),
  );
/** Everything that was opened, also after the waits for the extension. */
const all = async () => {
  await vi.advanceTimersByTimeAsync(20_000);
  return opened;
};

beforeEach(() => {
  vi.useFakeTimers();
  fs.rmSync(hoisted.home, { recursive: true, force: true });
  fs.mkdirSync(LOCKS, { recursive: true });
  opened = [];
  vi.spyOn(childProcess, 'execFile').mockImplementation(((
    file: string,
    args: string[],
    done?: (error: unknown) => void,
  ) => {
    expect(file).toBe('open');
    opened.push(args);
    done?.(null);
  }) as never);
});

afterEach(() => {
  updateCurrentIDEMode(IDEMode.VSCode);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(() => {
  fs.rmSync(hoisted.home, { recursive: true, force: true });
  process.env.HOME = hoisted.realHome;
});

describe('the link to a session', () => {
  const link = (scheme: string) => [
    `${scheme}://anthropic.claude-code/open?session=${SID}`,
  ];

  it('goes to Cursor when Settings say Cursor', async () => {
    updateCurrentIDEMode(IDEMode.Cursor);
    windowOpen('Cursor');
    openSessionInVSCode(SID, PROJECT);
    expect(await all()).toEqual([CURSOR, link('cursor')]);
  });

  it('goes to VS Code otherwise', async () => {
    windowOpen('Visual Studio Code');
    openSessionInVSCode(SID, PROJECT);
    expect(await all()).toEqual([CODE, link('vscode')]);
    opened = [];
    openSessionInVSCode(SID);
    expect(await all()).toEqual([link('vscode')]);
  });

  it('waits for the window of its own IDE, not of the other one', async () => {
    updateCurrentIDEMode(IDEMode.Cursor);
    windowOpen('Visual Studio Code');
    openSessionInVSCode(SID, PROJECT);
    // As long as only VS Code has the project open, Cursor is not ready.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(opened).toEqual([CURSOR]);
    windowOpen('Cursor');
    expect(await all()).toEqual([CURSOR, link('cursor')]);
  });
});

describe('a new session in the IDE', () => {
  const NEW = (scheme: string) => [`${scheme}://anthropic.claude-code/open`];

  it('opens in the one of Settings, its project open or not', async () => {
    updateCurrentIDEMode(IDEMode.Cursor);
    launchNewClaudeSession(PROJECT, 'vscode');
    expect(await all()).toEqual([CURSOR, NEW('cursor')]);
    opened = [];
    windowOpen('Cursor');
    launchNewClaudeSession(PROJECT, 'vscode');
    expect(await all()).toEqual([NEW('cursor')]);

    updateCurrentIDEMode(IDEMode.VSCode);
    opened = [];
    launchNewClaudeSession(PROJECT, 'vscode');
    expect(await all()).toEqual([CODE, NEW('vscode')]);
  });
});
