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
  return {
    realHome,
    home,
    accountDir: '',
    detectCalls: [] as number[],
    // What the mocked process listing sees: start time per pid.
    starts: new Map<number, string>(),
  };
});

vi.mock('./cli/session-self', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cli/session-self')>();
  return {
    ...actual,
    readProcessesAsync: async (pids: number[]) => ({
      processes: new Map(
        pids
          .filter((pid) => hoisted.starts.has(pid))
          .map((pid) => [
            pid,
            { pid, ppid: 1, startUtc: hoisted.starts.get(pid) as string, command: 'claude' },
          ]),
      ),
      failed: false,
    }),
  };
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

import { attachBackgroundSession, backgroundSwitchDeps, openSession } from './claude-session-utility';
import { type ViewerSwitch, VIEWER_OPEN_MS, VIEWER_OPENING_MESSAGE } from './background-session';
import { setSwitchKilledListener } from './switch-notice';

let BG = '';
let serial = 0;
const FG = '9c3a2e5f-3333-4333-8333-ccccccccccc3';
const PID_BG = 920001;
const PID_FG = 920002;

let notices: string[];
let copied: string[];
let viewerAsked: string[];
let viewerAnswer: ViewerSwitch;
let launches: { command: string; app: string; mode: string }[];
let launchResult: () => Promise<void>;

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
  viewerAnswer = 'none';
  launches = [];
  launchResult = async () => undefined;
  setSwitchKilledListener((m) => notices.push(m));
  backgroundSwitchDeps.copy = (text) => {
    copied.push(text);
  };
  backgroundSwitchDeps.switchToViewer = async (sessionId) => {
    viewerAsked.push(sessionId);
    return viewerAnswer;
  };
  backgroundSwitchDeps.launch = (command, _cwd, app, mode) => {
    launches.push({ command, app, mode });
    return launchResult();
  };
  hoisted.starts.set(PID_BG, 'Mon Dec 14 17:08:07 2026');
  // The guard is module state and its clock is real: each test gets its own id.
  BG = `5a1e0c3d-1111-4111-8111-${String(++serial).padStart(12, '0')}`;
  register(PID_BG, { sessionId: BG, kind: 'bg', jobId: '5a1e0c3d', entrypoint: 'cli', name: 'retry latency' });
  register(PID_FG, { sessionId: FG, kind: 'interactive', entrypoint: 'cli' });
});

afterAll(() => {
  setSwitchKilledListener(null);
  fs.rmSync(hoisted.home, { recursive: true, force: true });
  process.env.HOME = hoisted.realHome;
});

describe('openSession on a background session', () => {
  it('a launch terminal that takes no command: runs no switch script, copies the attach command and says why', async () => {
    await openSession(BG, '/work/app', true, PID_BG, 'codev', 'tab', 'retry latency', 'work');
    expect(hoisted.detectCalls).toEqual([]);
    expect(copied).toEqual([
      `CLAUDE_CONFIG_DIR='${hoisted.accountDir}' command claude attach 5a1e0c3d`,
    ]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/background session.*nothing was switched.*clipboard/);
  });

  it('goes to an attached viewer tab when one is open, and copies nothing', async () => {
    viewerAnswer = 'switched';
    await openSession(BG, '/work/app', true, PID_BG, 'codev', 'tab', 'retry latency', 'work');
    expect(viewerAsked).toEqual([BG]);
    expect(hoisted.detectCalls).toEqual([]);
    expect(copied).toEqual([]);
    expect(notices).toEqual([]);
    expect(launches).toEqual([]);
  });

  it('still says so when the clipboard cannot be written', async () => {
    backgroundSwitchDeps.copy = () => {
      throw new Error('pbcopy failed');
    };
    await openSession(BG, '/work/app', true, PID_BG, 'codev', 'tab', undefined, 'work');
    expect(notices[0]).toMatch(/nothing was switched/);
    expect(notices[0]).not.toMatch(/clipboard/);
  });

  const open = (app = 'ghostty') => openSession(BG, '/work/app', true, PID_BG, app, 'tab', undefined, 'work');
  const attach = () => `CLAUDE_CONFIG_DIR='${hoisted.accountDir}' command claude attach 5a1e0c3d`;

  it('with no viewer, opens one in a new tab under the session’s own account', async () => {
    await open();
    expect(launches).toEqual([{ command: attach(), app: 'ghostty', mode: 'tab' }]);
    expect(copied).toEqual([]);
    expect(notices).toEqual([]);
    expect(hoisted.detectCalls).toEqual([]);
  });

  it('a double click opens one viewer, also while the first launch still runs', async () => {
    let done: () => void = () => undefined;
    launchResult = () => new Promise((resolve) => (done = resolve));
    const first = open();
    await vi.waitFor(() => expect(launches).toHaveLength(1));
    await open();
    done();
    await first;
    await open(); // the tab is up, its `claude attach` not yet in the live report
    expect(launches).toHaveLength(1);
    expect(notices).toEqual([VIEWER_OPENING_MESSAGE, VIEWER_OPENING_MESSAGE]);
    expect(copied).toEqual([]);
  });

  it('half a minute after a launch ended, however it ended, the next click may open one', async () => {
    const clock = vi.spyOn(Date, 'now');
    let now = 1_000_000;
    try {
      for (const result of [async () => undefined, async () => Promise.reject(Object.assign(new Error('killed'), { killed: true }))]) {
        launches = [];
        launchResult = result;
        now += 10 * VIEWER_OPEN_MS;
        clock.mockReturnValue(now);
        await open();
        clock.mockReturnValue(now + VIEWER_OPEN_MS);
        await open();
        expect(launches).toHaveLength(2);
      }
    } finally {
      clock.mockRestore();
    }
  });

  it('⌘↩ right after ↩ does not open a second one either', async () => {
    await open();
    const r = await attachBackgroundSession(BG, PID_BG, 'ghostty', 'tab');
    expect(r).toMatchObject({ ok: false, reason: 'opening' });
    expect(launches).toHaveLength(1);
  });

  it('once the viewer was seen, closing it lets the next click open a new one', async () => {
    await open();
    viewerAnswer = 'switched';
    await open();
    viewerAnswer = 'none';
    await open();
    expect(launches).toHaveLength(2);
  });

  it('a viewer that runs but whose tab was not reached: no second viewer, copies and says so', async () => {
    viewerAnswer = 'unreachable';
    await open();
    expect(launches).toEqual([]);
    expect(copied).toEqual([attach()]);
    expect(notices[0]).toMatch(/nothing was switched.*clipboard/);
  });

  it('a viewer in a terminal that could not show it now: its own message, no second viewer', async () => {
    viewerAnswer = { message: 'Open Rex and try again.' };
    await open();
    expect(launches).toEqual([]);
    expect(copied).toEqual([]);
    expect(notices).toEqual(['Open Rex and try again.']);
  });

  it('a launch that failed: copies and says so, and the next click may try again', async () => {
    launchResult = async () => {
      throw new Error('osascript: not authorized');
    };
    await open();
    expect(copied).toEqual([attach()]);
    expect(notices[0]).toMatch(/clipboard/);
    launchResult = async () => undefined;
    await open();
    expect(launches).toHaveLength(2);
  });

  it('a launch cut off by its timeout may have opened the tab: no second one', async () => {
    launchResult = async () => {
      throw Object.assign(new Error('killed'), { killed: true });
    };
    await open();
    expect(copied).toEqual([]);
    await open();
    expect(launches).toHaveLength(1);
  });

  it('a session that ended meanwhile: opens and copies nothing', async () => {
    hoisted.starts.delete(PID_BG);
    await open();
    expect(launches).toEqual([]);
    expect(copied).toEqual([]);
    expect(notices[0]).toMatch(/no longer running/);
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
