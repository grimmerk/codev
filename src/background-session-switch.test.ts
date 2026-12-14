/**
 * Choosing the row of a background session (`claude --bg`) must never run a
 * terminal's switch script: it has no tab, so tty, title and cwd can only
 * find another session's (measured 2026-12-15: two background rows in one
 * project jumped to two unrelated interactive tabs in that directory).
 *
 * Synthetic state on disk: one account whose `sessions/<pid>.json` files
 * follow the shape Claude Code 2.1.347 writes (`kind`, `jobId`); every value
 * is invented. The clipboard and osascript are replaced
 * (`backgroundSwitchDeps`), and terminal detection is a spy: the switch must
 * not even get that far.
 */
import * as fs from 'fs';
import * as path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => {
  const realHome = process.env.HOME;
  const home = `${process.env.TMPDIR || '/tmp'}/codev-bg-switch-home-${process.pid}-${Date.now()}`;
  process.env.HOME = home;
  return { realHome, home, accountDir: '', detectCalls: [] as number[] };
});

vi.mock('./accounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./accounts')>();
  const account = () => ({
    label: 'work',
    dir: hoisted.accountDir,
    configDirEnv: hoisted.accountDir,
    identityFile: `${hoisted.home}/.claude.json`,
    isAnchor: false,
  });
  return {
    ...actual,
    getAccounts: () => [account()],
    getScannableAccounts: () => [account()],
  };
});

vi.mock('./terminal-detect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./terminal-detect')>();
  return {
    ...actual,
    resolveSwitchTerminal: async (pid: number) => {
      hoisted.detectCalls.push(pid);
      // 'unknown' keeps the configured terminal, which the tests set to
      // CodeV's own Term tab: a callback, never a real terminal app.
      return { terminal: 'unknown', src: 'ps' as const };
    },
  };
});

import { backgroundSwitchDeps, openSession } from './claude-session-utility';
import { setSwitchKilledListener } from './switch-notice';

const BG = '5a1e0c3d-1111-4111-8111-aaaaaaaaaaa1';
const FG = '9c3a2e5f-3333-4333-8333-ccccccccccc3';
const PID_BG = 920001;
const PID_FG = 920002;

let notices: string[];
let copied: string[];
let viewerAsked: string[];
let viewerAnswer: boolean;

const register = (pid: number, body: Record<string, unknown>) =>
  fs.writeFileSync(
    path.join(hoisted.accountDir, 'sessions', `${pid}.json`),
    JSON.stringify({ pid, cwd: '/work/app', procStart: 'Mon Dec 14 17:08:07 2026', ...body }),
  );

beforeEach(() => {
  hoisted.accountDir = path.join(hoisted.home, '.claude-work');
  fs.rmSync(hoisted.home, { recursive: true, force: true });
  fs.mkdirSync(path.join(hoisted.accountDir, 'sessions'), { recursive: true });
  hoisted.detectCalls.length = 0;
  notices = [];
  copied = [];
  viewerAsked = [];
  viewerAnswer = false;
  setSwitchKilledListener((m) => notices.push(m));
  backgroundSwitchDeps.copy = (text) => {
    copied.push(text);
  };
  backgroundSwitchDeps.switchToViewer = async (sessionId) => {
    viewerAsked.push(sessionId);
    return viewerAnswer;
  };
  register(PID_BG, { sessionId: BG, kind: 'bg', jobId: '5a1e0c3d', entrypoint: 'cli', name: 'retry latency' });
  register(PID_FG, { sessionId: FG, kind: 'interactive', entrypoint: 'cli' });
});

afterAll(() => {
  setSwitchKilledListener(null);
  fs.rmSync(hoisted.home, { recursive: true, force: true });
  process.env.HOME = hoisted.realHome;
});

describe('openSession on a background session', () => {
  it('runs no switch script: copies the attach command and says why', async () => {
    await openSession(BG, '/work/app', true, PID_BG, 'codev', 'tab', 'retry latency', 'work');
    expect(hoisted.detectCalls).toEqual([]);
    expect(copied).toEqual([
      `CLAUDE_CONFIG_DIR='${hoisted.accountDir}' command claude attach 5a1e0c3d`,
    ]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/background session.*nothing was switched.*clipboard/);
  });

  it('goes to an attached viewer tab when one is open, and copies nothing', async () => {
    viewerAnswer = true;
    await openSession(BG, '/work/app', true, PID_BG, 'codev', 'tab', 'retry latency', 'work');
    expect(viewerAsked).toEqual([BG]);
    expect(hoisted.detectCalls).toEqual([]);
    expect(copied).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('still says so when the clipboard cannot be written', async () => {
    backgroundSwitchDeps.copy = () => {
      throw new Error('pbcopy failed');
    };
    await openSession(BG, '/work/app', true, PID_BG, 'codev', 'tab', undefined, 'work');
    expect(notices[0]).toMatch(/nothing was switched/);
    expect(notices[0]).not.toMatch(/clipboard/);
  });

  it('an interactive session switches as before (detection runs)', async () => {
    await openSession(FG, '/work/app', true, PID_FG, 'codev', 'tab', undefined, 'work');
    expect(hoisted.detectCalls).toEqual([PID_FG]);
    expect(copied).toEqual([]);
    expect(notices.some((m) => /background/.test(m))).toBe(false);
  });

  it('a registration for another session under the same pid is not trusted', async () => {
    // The row's pid now holds a different session (pid reuse, a /clear):
    // not this background session, so the normal path runs.
    await openSession(FG, '/work/app', true, PID_BG, 'codev', 'tab', undefined, 'work');
    expect(copied).toEqual([]);
    expect(hoisted.detectCalls).toEqual([PID_BG]);
  });
});
