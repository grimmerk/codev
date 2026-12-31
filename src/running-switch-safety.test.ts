/**
 * A switch to a RUNNING session must never guess and never offer a resume:
 *
 * - When a switch script finds no tab, nothing goes on the clipboard and the
 *   banner names no resume command — pasting one would start a second
 *   process writing the same transcript (`refusesTerminalResume`).
 * - A terminal session whose terminal is gone (#94: registered from a
 *   terminal, its process now has tty `??`) runs no detection and no script:
 *   tty matches no tab, and title / cwd would raise another session's.
 *
 * Synthetic state on disk: one account whose `sessions/<pid>.json` files are
 * invented. `child_process.exec`, `execFile` and `execFileSync` are replaced,
 * so no osascript runs, no IDE is opened and the clipboard is never written;
 * terminal detection is a spy. The pids and paths name nothing on this
 * machine, so even an unreplaced script could match no tab.
 */
import * as fs from 'fs';
import { createRequire } from 'module';
import * as path from 'path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => {
  const realHome = process.env.HOME;
  const home = `${process.env.TMPDIR || '/tmp'}/codev-run-switch-home-${process.pid}-${Date.now()}`;
  process.env.HOME = home;
  return {
    realHome,
    home,
    accountDir: '',
    detectCalls: [] as number[],
    // 'unknown' keeps the configured terminal: CodeV's own Term tab, a
    // callback, never a real terminal app.
    terminal: 'unknown',
    // What the mocked process read sees: the start time per pid (absent →
    // not running), and whether `ps` fails outright.
    starts: new Map<number, string>(),
    psFails: false,
    /** The whole process list (`ps -axo pid=,ppid=,lstart=,comm=`). */
    listing: '',
    /** `ps` was cut short: `listing` is then only what it had printed. */
    listingKilled: false,
    /** The list the app shares, which can be older than the process; what a run of its own gives is `listing`. */
    keptListing: '',
  };
});

vi.mock('./cli/session-self', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cli/session-self')>();
  return {
    ...actual,
    readProcessesAsync: async (pids: number[]) => {
      if (hoisted.psFails) return { processes: new Map(), failed: true };
      const processes = new Map(
        pids
          .filter((pid) => hoisted.starts.has(pid))
          .map((pid) => [
            pid,
            { pid, ppid: 1, startUtc: hoisted.starts.get(pid) as string, command: 'claude' },
          ]),
      );
      return { processes, failed: false };
    },
    runProcessListing: async () => ({
      stdout: hoisted.listing,
      error: hoisted.listingKilled ? { killed: true } : null,
    }),
    sharedProcessListing: async () => ({ stdout: hoisted.keptListing, error: null }),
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
    getAccountByLabel: () => account(),
  };
});

vi.mock('./terminal-detect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./terminal-detect')>();
  return {
    ...actual,
    resolveSwitchTerminal: async (pid: number) => {
      hoisted.detectCalls.push(pid);
      return { terminal: hoisted.terminal, src: 'ps' as const };
    },
  };
});

import {
  detectActiveSessions,
  getSessionIdentity,
  hiddenResumeLine,
  invalidateSessionCache,
  launchNewClaudeSession,
  openSession,
  openSessionInCmux,
  openSessionInGhostty,
  openSessionListMembers,
  RESUME_OPENING_MESSAGE,
  resumeSessionWithPrompt,
  scanClosedVSCodeSessions,
  switchToTabOf,
  terminalGoneSwitchDeps,
} from './claude-session-utility';
import { SEEN_MS } from './background-session';
import { IDEMode } from './ide-enum';
import { rexTerminal } from './terminals/rex';
import {
  CMUX_NO_ANSWER_MESSAGE,
  CMUX_NOT_SHOWN_MESSAGE,
  IDE_NOT_KNOWN_MESSAGE,
  setSwitchKilledListener,
  TERMINAL_GONE_SWITCH_MESSAGE,
} from './switch-notice';
import { updateCurrentIDEMode } from './vscode-based-ide-utility';

// The module object the code under test reaches with `require`.
const childProcess = createRequire(__filename)('child_process');

const SID = '6b2d4f1a-4444-4444-8444-ddddddddddd4';
const VS = '7c3e5a2b-5555-4555-8555-eeeeeeeeeee5';
const PID = 930001;
const PID_VS = 930002;

let notices: string[];
let pbcopies: unknown[];
let execs: string[];
/** The arguments of each `open`: an IDE, a link to a session. */
let opened: string[][];
let execAnswer: (cmd: string) => string;
/** The error of a command, with which it may have printed something all the same. */
let execError: (cmd: string) => { killed: boolean } | null;
let ttyAnswer: string;
let ttyAsked: number[];

const START = 'Mon Dec 14 17:08:07 2026';

const register = (pid: number, body: Record<string, unknown>) => {
  fs.writeFileSync(
    path.join(hoisted.accountDir, 'sessions', `${pid}.json`),
    JSON.stringify({ pid, cwd: hoisted.home, procStart: START, ...body }),
  );
  hoisted.starts.set(pid, START);
};

beforeEach(() => {
  hoisted.accountDir = path.join(hoisted.home, '.claude-work');
  fs.rmSync(hoisted.home, { recursive: true, force: true });
  fs.mkdirSync(path.join(hoisted.accountDir, 'sessions'), { recursive: true });
  hoisted.detectCalls.length = 0;
  hoisted.terminal = 'unknown';
  hoisted.starts.clear();
  hoisted.psFails = false;
  hoisted.listing = '';
  hoisted.listingKilled = false;
  notices = [];
  pbcopies = [];
  execs = [];
  opened = [];
  execAnswer = () => '';
  execError = () => null;
  ttyAnswer = '??';
  ttyAsked = [];
  setSwitchKilledListener((m) => notices.push(m));
  vi.spyOn(childProcess, 'execFileSync').mockImplementation((...args: unknown[]) => {
    pbcopies.push(args);
    return '';
  });
  // Never answers, so what follows an opened IDE does not run either.
  vi.spyOn(childProcess, 'execFile').mockImplementation(((
    _file: string,
    args: string[],
  ) => {
    opened.push(args);
  }) as never);
  vi.spyOn(childProcess, 'exec').mockImplementation(((cmd: string, ...rest: unknown[]) => {
    execs.push(cmd);
    const cb = rest.find((a) => typeof a === 'function') as
      | ((e: unknown, out: string) => void)
      | undefined;
    const out = execAnswer(cmd);
    const error = execError(cmd);
    setImmediate(() => cb?.(error, out));
    return {} as never;
  }) as never);
  terminalGoneSwitchDeps.psTty = async (pid) => {
    ttyAsked.push(pid);
    return ttyAnswer;
  };
  register(PID, { sessionId: SID, kind: 'interactive', entrypoint: 'cli' });
  register(PID_VS, { sessionId: VS, kind: 'interactive', entrypoint: 'claude-vscode' });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  setSwitchKilledListener(null);
  fs.rmSync(hoisted.home, { recursive: true, force: true });
  process.env.HOME = hoisted.realHome;
});

describe('a switch script that finds no tab for a running session', () => {
  it('Ghostty: copies nothing, and the banner says it still runs, with no resume command', { timeout: 15_000 }, async () => {
    execAnswer = (cmd) => (cmd.startsWith('osascript') ? 'not found' : '');
    await openSessionInGhostty(SID, hoisted.home, true, PID, 'tab', undefined, 'work');
    // The default 1 s is too short on a busy machine.
    await vi.waitFor(() => expect(notices).toHaveLength(1), { timeout: 10_000 });
    expect(execs.some((c) => c.startsWith('osascript'))).toBe(true);
    expect(pbcopies).toEqual([]);
    expect(notices[0]).toMatch(/nothing was switched.*last saw this session running/);
    expect(notices[0]).not.toMatch(/resume|clipboard/i);
  });

  it('cmux that does not answer: copies nothing, and says what to check', { timeout: 15_000 }, async () => {
    await openSessionInCmux(SID, hoisted.home, true, PID, undefined, 'work');
    // The default 1 s is too short on a busy machine.
    await vi.waitFor(() => expect(notices).toHaveLength(1), { timeout: 10_000 });
    expect(pbcopies).toEqual([]);
    expect(notices).toEqual([CMUX_NO_ANSWER_MESSAGE]);
    expect(notices[0]).toMatch(/cmux is running.*socket mode/);
  });
});

describe('which cmux tab a switch goes to', { timeout: 15_000 }, () => {
  const TREE = [
    '├── workspace workspace:1 "one"',
    '│   └── surface surface:1 [terminal] "✳ api tests" tty=ttys011',
    '└── workspace workspace:2 "two"',
    '    └── surface surface:2 [terminal] "✳ api" tty=ttys012',
  ].join('\n');
  /** What was done to cmux, in order: its commands that show a tab, and `activate`. */
  const shown = () =>
    execs.flatMap((c) =>
      c.includes('to activate')
        ? ['activate']
        : (/(?:select-workspace|focus-panel) .*/.exec(c) ?? []),
    );
  const TO_API = [
    'select-workspace --workspace workspace:2',
    'focus-panel --panel surface:2 --workspace workspace:2',
    'activate',
  ];
  const go = async (title?: string) => {
    let ended = false;
    const timing: any = { mark: vi.fn(), set: vi.fn(), spawned: vi.fn(), exited: () => (ended = true) };
    await openSessionInCmux(SID, hoisted.home, true, PID, title, 'work', timing);
    await vi.waitFor(() => expect(ended).toBe(true), { timeout: 10_000 });
  };

  beforeEach(() => {
    execAnswer = (cmd) => (cmd.includes('tree --all') ? TREE : '');
  });

  it("goes to the tab with the session's tty, not to the first one whose title contains its title", async () => {
    ttyAnswer = 'ttys012\n';
    await go('api');
    expect(shown()).toEqual(TO_API);
    expect(notices).toEqual([]);
  });

  it('no tab has the tty: brings nothing forward, and says so', async () => {
    ttyAnswer = 'ttys099\n';
    await go('api');
    expect(shown()).toEqual([]);
    expect(notices).toEqual([
      expect.stringMatching(/tab in cmux, so nothing was switched/),
    ]);
    // Neither the folder nor the project's name is asked for.
    expect(execs.filter((c) => c.includes('/bin/cmux'))).toEqual([
      expect.stringContaining('tree --all'),
    ]);
  });

  it('cmux knows no tty: the one tab with exactly the title, or none', async () => {
    ttyAnswer = 'ttys012\n';
    execAnswer = (cmd) =>
      cmd.includes('tree --all') ? TREE.replace(/ tty=\S+/g, '') : '';
    await go('api');
    expect(shown()).toEqual(TO_API);
    execs = [];
    await go('test');
    expect(shown()).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  it('the tty of a process that was only guessed to be this session does not count', async () => {
    fs.rmSync(path.join(hoisted.accountDir, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(hoisted.accountDir, 'history.jsonl'),
      JSON.stringify({
        display: 'hello',
        pastedContents: {},
        timestamp: Date.now(),
        project: hoisted.home,
        sessionId: SID,
      }) + '\n',
    );
    execAnswer = (cmd) =>
      cmd.startsWith('ps aux')
        ? `me ${PID} 0.0 0.1 1 1 s004 S+ 10:00 0:01 claude`
        : cmd.startsWith('lsof')
          ? `n${hoisted.home}`
          : cmd.includes('tree --all')
            ? TREE
            : '';
    invalidateSessionCache();
    expect((await detectActiveSessions()).activeMap.get(SID)).toBe(PID);
    execs = [];
    ttyAnswer = 'ttys011\n';
    await go('no such tab');
    invalidateSessionCache();
    expect(ttyAsked).toEqual([]);
    expect(shown()).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  const killed = { killed: true };
  const failed = { killed: false };

  it('a switch that was not confirmed ends there, and a banner says so', async () => {
    ttyAnswer = 'ttys012\n';
    for (const step of ['select-workspace', 'focus-panel', 'to activate']) {
      execs = [];
      notices = [];
      execError = (cmd) => (cmd.includes(step) ? killed : null);
      await go('api');
      expect(notices).toEqual([
        expect.stringMatching(/^cmux did not answer within 5 s.*may not have completed/),
      ]);
      // Closed since the tree was read, for one: cmux answered, with an error.
      notices = [];
      execError = (cmd) => (cmd.includes(step) ? failed : null);
      await go('api');
      expect(notices).toEqual([CMUX_NOT_SHOWN_MESSAGE]);
      expect(shown().includes('activate')).toBe(step === 'to activate');
    }
  });

  it('a tree that was cut short is no tree: nothing is looked up in the part that came', async () => {
    execError = (cmd) => (cmd.includes('tree --all') ? killed : null);
    ttyAnswer = 'ttys011\n';
    await go('api');
    expect(shown()).toEqual([]);
    // Not the advice about its socket: it was slow, which says nothing of that.
    expect(notices).toEqual([expect.stringMatching(/^cmux did not answer within 5 s/)]);
  });

  it('`ps` does not tell the tty: a tab whose tty cmux knows is not taken by its title', async () => {
    ttyAnswer = '';
    await go('api');
    expect(shown()).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  it('a process that has gone on as another session (`/branch`) does not lead to its tab', async () => {
    register(PID, { sessionId: stopped(), kind: 'interactive', entrypoint: 'cli' });
    ttyAnswer = 'ttys011\n';
    await go('no such tab');
    expect(ttyAsked).toEqual([]);
    expect(shown()).toEqual([]);
    expect(notices).toHaveLength(1);
    // The session was resumed in another tab meanwhile: there.
    notices = [];
    register(PID + 1, { sessionId: SID, kind: 'interactive', entrypoint: 'cli' });
    ttyAnswer = 'ttys012\n';
    await go('no such tab');
    expect(ttyAsked).toEqual([PID + 1]);
    expect(shown()).toEqual(TO_API);
  });

  it('an old Claude Code registers nothing: a command line that names the session is enough', async () => {
    fs.rmSync(path.join(hoisted.accountDir, 'sessions'), { recursive: true });
    execAnswer = (cmd) =>
      cmd.startsWith('ps aux')
        ? `me ${PID} 0.0 0.1 1 1 s004 S+ 10:00 0:01 claude --resume ${SID}`
        : cmd.includes('tree --all')
          ? TREE
          : '';
    invalidateSessionCache();
    expect((await detectActiveSessions()).activeMap.get(SID)).toBe(PID);
    execs = [];
    ttyAnswer = 'ttys012\n';
    const alive = vi.spyOn(process, 'kill').mockReturnValue(true);
    await go();
    expect(shown()).toEqual(TO_API);
    expect(ttyAsked).toEqual([PID]);
    // Ended since, so not asked for its tty: another program can have the number.
    ttyAsked = [];
    alive.mockImplementation(() => {
      throw new Error('ESRCH');
    });
    await go();
    invalidateSessionCache();
    expect(ttyAsked).toEqual([]);
  });

  it('a session that runs twice: the process of the row that was chosen', async () => {
    register(PID - 1, { sessionId: SID, kind: 'interactive', entrypoint: 'cli' });
    ttyAnswer = 'ttys012\n';
    await go();
    expect(ttyAsked).toEqual([PID]);
  });

  it('a viewer whose tab cmux did not show is not reported as reached', async () => {
    hoisted.terminal = 'cmux';
    ttyAnswer = 'ttys012\n';
    execError = (cmd) => (cmd.includes('tree --all') ? killed : null);
    expect(await switchToTabOf(PID, hoisted.home)).toBe('unreachable');
    // The tab is known: a message, not a second viewer.
    for (const step of ['select-workspace', 'focus-panel', 'to activate']) {
      execError = (cmd) => (cmd.includes(step) ? killed : null);
      expect(await switchToTabOf(PID, hoisted.home)).toEqual({
        message: expect.stringMatching(/^cmux did not answer within 5 s/),
      });
      execError = (cmd) => (cmd.includes(step) ? failed : null);
      expect(await switchToTabOf(PID, hoisted.home)).toEqual({ message: CMUX_NOT_SHOWN_MESSAGE });
    }
  });

  it('a viewer that ends while cmux answers does not lead to the tab that gets its tty', async () => {
    hoisted.terminal = 'cmux';
    ttyAnswer = 'ttys012\n';
    execAnswer = (cmd) => {
      if (!cmd.includes('tree --all')) return '';
      ttyAnswer = ''; // the process is gone; the tree already has the next tab with its tty
      return TREE;
    };
    expect(await switchToTabOf(PID, hoisted.home)).toBe('unreachable');
    expect(shown()).toEqual([]);
  });

  it('a `claude attach` viewer or a Codex tab is found by its tty too (#238)', async () => {
    hoisted.terminal = 'cmux';
    ttyAnswer = 'ttys012\n';
    expect(await switchToTabOf(PID, hoisted.home)).toBe('switched');
    expect(shown()).toEqual(TO_API);
    execs = [];
    ttyAnswer = 'ttys099\n';
    expect(await switchToTabOf(PID, hoisted.home)).toBe('unreachable');
    expect(shown()).toEqual([]);
  });
});

/** A stopped session's id; each its own, since the guard on resumes keeps the ones it saw. */
let serial = 0;
const stopped = () => `0d0d0d0d-6666-4666-8666-${String(++serial).padStart(12, '0')}`;

describe('one resume of a stopped session at a time', () => {
  const resume = (id: string, app = 'rex') => openSession(id, hoisted.home, false, undefined, app, 'tab', undefined, 'work');

  it('two quick calls launch once, and the second says that it is opening', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockImplementation(async () => ({}));
    let done: (v: object) => void = () => undefined;
    launch.mockImplementationOnce(() => new Promise((res) => (done = res)));
    const id = stopped();
    const first = resume(id);
    await resume(id); // while the launch runs
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    done({});
    await first;
    await resume(id); // the tab is there, its process not yet registered
    expect(launch).toHaveBeenCalledTimes(1);
    expect(notices.filter((n) => n === RESUME_OPENING_MESSAGE)).toHaveLength(2);
    await resume(stopped()); // another session is not held up
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('Claude Desktop does not start the session that a terminal is opening', async () => {
    const [id, other] = [stopped(), stopped()];
    const dir = path.join(hoisted.home, '.claude', 'projects', '-w-shop');
    fs.mkdirSync(dir, { recursive: true });
    for (const sessionId of [id, other]) {
      const message = { role: 'user', content: 'hi' };
      fs.writeFileSync(
        path.join(dir, `${sessionId}.jsonl`),
        `${JSON.stringify({ type: 'user', entrypoint: 'claude-desktop', cwd: hoisted.home, sessionId, message })}\n`,
      );
    }
    await scanClosedVSCodeSessions(new Set(), new Map());
    let done: (v: object) => void = () => undefined;
    const launch = vi
      .spyOn(rexTerminal, 'launch')
      .mockImplementationOnce(() => new Promise((res) => (done = res)));
    // ⌘↩, and ↩ while its tab is still coming.
    const first = openSession(
      id,
      hoisted.home,
      false,
      undefined,
      'rex',
      'tab',
      undefined,
      'work',
      undefined,
      true,
    );
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await resume(id);
    expect(notices).toContain(RESUME_OPENING_MESSAGE);
    expect(opened).toEqual([]);
    done({});
    await first;
    // Another one opens in Desktop as ever.
    await resume(other);
    expect(opened).toHaveLength(1);
  });

  it('holds for the terminals driven by scripts too', { timeout: 15_000 }, async () => {
    const id = stopped();
    await Promise.all([resume(id, 'ghostty'), resume(id, 'ghostty'), resume(id, 'iterm2')]);
    expect(execs.filter((c) => c.startsWith('osascript'))).toHaveLength(1);
  });

  it('a launch that surely failed frees it; one that may have opened a tab does not', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockRejectedValueOnce(new Error('no')).mockResolvedValue({});
    const id = stopped();
    await expect(resume(id)).rejects.toThrow('no');
    await resume(id);
    expect(launch).toHaveBeenCalledTimes(2);
    launch.mockRejectedValueOnce(Object.assign(new Error('late'), { killed: true }));
    const other = stopped();
    await expect(resume(other)).rejects.toThrow('late');
    await resume(other);
    expect(launch).toHaveBeenCalledTimes(3);
  });

  it('a row that is older than the process: goes there, starts nothing', async () => {
    ttyAnswer = 'ttys004\n';
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    const switchTo = vi.spyOn(rexTerminal, 'switchTo').mockResolvedValue({ kind: 'switched' });
    await resume(SID);
    expect(switchTo).toHaveBeenCalledWith(PID);
    // Also when it came up while the guard still holds: the click after the launch.
    const id = stopped();
    await resume(id);
    register(PID + 7, { sessionId: id, kind: 'interactive', entrypoint: 'cli' });
    await resume(id);
    expect(switchTo).toHaveBeenLastCalledWith(PID + 7);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('also when its registration has no procStart: never a second process for a session that runs', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    const switchTo = vi.spyOn(rexTerminal, 'switchTo').mockResolvedValue({ kind: 'switched' });
    ttyAnswer = 'ttys004\n';
    const id = stopped();
    const startedAt = Date.parse(`${START} UTC`) + 900;
    register(PID + 11, { sessionId: id, kind: 'interactive', entrypoint: 'cli', procStart: undefined, startedAt });
    await resume(id);
    expect(switchTo).toHaveBeenCalledWith(PID + 11);
    expect(launch).not.toHaveBeenCalled();
  });

  it('holds as long as a slow start-up takes, and ends soon once the process was seen', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    vi.spyOn(rexTerminal, 'switchTo').mockResolvedValue({ kind: 'switched' });
    const clock = vi.spyOn(Date, 'now');
    let now = 50_000_000;
    clock.mockImplementation(() => now);
    const id = stopped();
    await resume(id);
    now += 45_000; // measured: up to 30 s for `claude --resume` alone
    await resume(id);
    expect(launch).toHaveBeenCalledTimes(1);
    register(PID + 8, { sessionId: id, kind: 'interactive', entrypoint: 'cli' });
    await resume(id); // goes there
    hoisted.starts.delete(PID + 8); // and it is quit
    await resume(id); // at once: a look that began before may still be on its way
    expect(launch).toHaveBeenCalledTimes(1);
    now += SEEN_MS;
    await resume(id);
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('a session that turned out to run already is not locked out when it ends', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    vi.spyOn(rexTerminal, 'switchTo').mockResolvedValue({ kind: 'switched' });
    const clock = vi.spyOn(Date, 'now');
    let now = 70_000_000;
    clock.mockImplementation(() => now);
    const id = stopped();
    register(PID + 10, { sessionId: id, kind: 'interactive', entrypoint: 'cli' });
    await resume(id); // an old row: goes there, launches nothing
    hoisted.starts.delete(PID + 10);
    now += SEEN_MS;
    await resume(id);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('closed again soon after it was seen running in the list: can be opened again', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    const clock = vi.spyOn(Date, 'now');
    let now = 60_000_000;
    clock.mockImplementation(() => now);
    const id = stopped();
    await resume(id);
    register(PID + 9, { sessionId: id, kind: 'interactive', entrypoint: 'cli' });
    now += 8_000;
    invalidateSessionCache();
    await detectActiveSessions(); // the list is read, nobody pressed Return
    hoisted.starts.delete(PID + 9);
    now += SEEN_MS;
    await resume(id);
    invalidateSessionCache();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('VS Code as launch terminal: a session that runs in a tab is gone to there', async () => {
    ttyAnswer = 'ttys004\n';
    // By its process, as any running session: its terminal is looked up.
    await openSession(SID, hoisted.home, false, undefined, 'vscode', 'tab', undefined, 'work');
    expect(hoisted.detectCalls).toEqual([PID]);
  });

  it('a launch that failed is said, also for the terminals driven by scripts', { timeout: 15_000 }, async () => {
    vi.spyOn(childProcess, 'exec').mockImplementation(((_cmd: string, ...rest: unknown[]) => {
      const cb = rest.find((a) => typeof a === 'function') as (e: unknown, out: string) => void;
      setImmediate(() => cb(new Error('Not authorized to send Apple events to iTerm2.\nmore'), ''));
      return {} as never;
    }) as never);
    await expect(resume(stopped(), 'iterm2')).rejects.toThrow();
    expect(notices).toEqual(['Opening in iTerm2…', 'Could not open a tab in iTerm2: Not authorized to send Apple events to iTerm2.']);
  });

  it('a message whose tab may open late keeps its script; after a sure failure it goes', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch');
    const scriptOf = () => /'([^']*resume\.sh)'/.exec(launch.mock.calls.slice(-1)[0][1])![1];
    launch.mockRejectedValueOnce(Object.assign(new Error('late'), { killed: true }));
    await resumeSessionWithPrompt(stopped(), hoisted.home, 'work', 'hi', 'rex', 'tab');
    expect(fs.existsSync(scriptOf())).toBe(true);
    fs.rmSync(path.dirname(scriptOf()), { recursive: true });
    launch.mockRejectedValueOnce(new Error('no'));
    await resumeSessionWithPrompt(stopped(), hoisted.home, 'work', 'hi', 'rex', 'tab');
    expect(fs.existsSync(scriptOf())).toBe(false);
  });

  it('a reply that resumes, and a saved list, use the same guard', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    const id = stopped();
    await resume(id);
    expect(await resumeSessionWithPrompt(id, hoisted.home, 'work', 'hi', 'rex', 'tab')).toMatchObject({
      ok: false, message: expect.stringMatching(/being opened already.*Nothing was sent/),
    });
    const r = await openSessionListMembers([{ sessionId: id, project: hoisted.home, accountLabel: 'work' } as any], 'rex', 'tab', 0);
    expect(r.skipped).toEqual([{ sessionId: id, reason: 'already being opened' }]);
    expect(launch).toHaveBeenCalledTimes(1);
    // And the other way round.
    const byReply = stopped();
    expect(await resumeSessionWithPrompt(byReply, hoisted.home, 'work', 'hi', 'rex', 'tab')).toMatchObject({ ok: true });
    await resume(byReply);
    expect(launch).toHaveBeenCalledTimes(2);
  });
});

describe('a start whose Codex account is a guess', () => {
  const saved = process.env.PATH;
  let project: string;
  /** `git` in the project is this script. */
  const git = (does: string) =>
    fs.writeFileSync(
      path.join(hoisted.home, 'bin', 'git'),
      `#!/bin/bash\n${does}\n`,
      { mode: 0o755 },
    );
  beforeEach(() => {
    project = path.join(hoisted.home, 'shop');
    fs.mkdirSync(path.join(project, '.git', 'objects'), { recursive: true });
    fs.writeFileSync(
      path.join(project, '.git', 'HEAD'),
      'ref: refs/heads/main\n',
    );
    fs.writeFileSync(path.join(project, '.git', 'config'), '');
    for (const dir of ['bin', 'codex-own', 'codex-acme', '.config/codev'])
      fs.mkdirSync(path.join(hoisted.home, dir), { recursive: true });
    fs.writeFileSync(
      path.join(hoisted.home, '.config', 'codev', 'accounts.json'),
      JSON.stringify({
        version: 1,
        accounts: [
          { label: 'work', dir: hoisted.accountDir, defaultCodex: 'own' },
        ],
        codexAccounts: [
          { label: 'own', home: path.join(hoisted.home, 'codex-own') },
          { label: 'acme', home: path.join(hoisted.home, 'codex-acme') },
        ],
        codexOrgs: { acme: 'acme' },
      }),
    );
    process.env.PATH = path.join(hoisted.home, 'bin');
  });
  afterEach(() => {
    process.env.PATH = saved;
  });
  const said = () =>
    notices.filter((n) => /git did not say whose repository “shop” is/.test(n))
      .length;

  it('is said in the window, however it is started; a look at the session only marks its resume command', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    git('exit 1');
    const id = stopped();
    await openSession(
      id,
      project,
      false,
      undefined,
      'rex',
      'tab',
      undefined,
      'work',
    );
    expect([said(), launch.mock.calls[0][1]]).toEqual([
      1,
      expect.stringContaining('codex-own'),
    ]);
    // After "Opening in …", which would take its place in the banner.
    expect(notices[notices.length - 1]).toMatch(/^Codex in this session may/);
    // Beside the reply box: the conversation it was typed in lies over the banner.
    const sent = await resumeSessionWithPrompt(
      stopped(),
      project,
      'work',
      'hi',
      'rex',
      'tab',
    );
    expect(sent.message).toMatch(/first prompt\. Codex in this session may/);
    expect(said()).toBe(1);
    launchNewClaudeSession(project, 'rex', 'tab', 'work');
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(3));
    expect(said()).toBe(2);
    expect(await getSessionIdentity(id, project, 'work')).toMatchObject({
      codexUnsure: true,
    });
    expect(said()).toBe(2);
  });

  it('a reply that a running background session takes does not wait for git', () => {
    // It would have been asked after the last look for an open prompt.
    git('echo asked >> "${0%/*}/log"; exit 1');
    const line = hiddenResumeLine(SID, project, 'work', 'go on');
    expect(line).toContain(`--resume ${SID} 'go on'`);
    expect(line).not.toContain('CODEX_HOME');
    expect(fs.existsSync(path.join(hoisted.home, 'bin', 'log'))).toBe(false);
  });

  it('is no guess when git answers: the rule for the owner decides, and nothing is said', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    git('echo "origin git@example.com:acme/shop.git (fetch)"');
    const id = stopped();
    await openSession(
      id,
      project,
      false,
      undefined,
      'rex',
      'tab',
      undefined,
      'work',
    );
    launchNewClaudeSession(project, 'rex', 'tab', 'work');
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    for (const [, command] of launch.mock.calls)
      expect(command).toContain('codex-acme');
    expect(await getSessionIdentity(id, project, 'work')).not.toHaveProperty(
      'codexUnsure',
    );
    expect(said()).toBe(0);
  });
});

describe('openSession in a terminal driven through its CLI (Rex)', () => {
  beforeEach(() => {
    ttyAnswer = 'ttys004\n';
  });

  it('switches by the pid; a miss copies nothing and starts nothing', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    const switchTo = vi.spyOn(rexTerminal, 'switchTo').mockResolvedValue({ kind: 'switched' });
    await openSession(SID, hoisted.home, true, PID, 'rex', 'tab', 'some title', 'work');
    expect(switchTo).toHaveBeenCalledWith(PID);
    expect(notices).toEqual([]);

    switchTo.mockResolvedValue({ kind: 'missed', message: 'not there' });
    await openSession(SID, hoisted.home, true, PID, 'rex', 'tab', 'some title', 'work');
    expect(notices).toEqual(['not there']);
    expect(launch).not.toHaveBeenCalled();
    expect(pbcopies).toEqual([]);
    expect(execs).toEqual([]);
  });

  it('a running session with no known process is not guessed at', async () => {
    const switchTo = vi.spyOn(rexTerminal, 'switchTo');
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    // Every terminal: said to run, so it is never resumed.
    for (const app of ['rex', 'iterm2', 'terminal', 'ghostty', 'cmux', 'vscode']) {
      notices = [];
      await openSession(stopped(), hoisted.home, true, undefined, app, 'tab', 'some title', 'work');
      expect(notices).toEqual([expect.stringMatching(/so nothing was switched/)]);
    }
    expect(switchTo).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(execs).toEqual([]);
  });

  it('a process that was only guessed to be this session (old Claude Code) is not switched to', async () => {
    // No `sessions/` folder: the older detection pairs processes and sessions by their folder.
    fs.rmSync(path.join(hoisted.accountDir, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(hoisted.accountDir, 'history.jsonl'),
      JSON.stringify({ display: 'hello', pastedContents: {}, timestamp: Date.now(), project: hoisted.home, sessionId: SID }) + '\n',
    );
    execAnswer = (cmd) =>
      cmd.startsWith('ps aux') ? `me ${PID} 0.0 0.1 1 1 s004 S+ 10:00 0:01 claude` : cmd.startsWith('lsof') ? `n${hoisted.home}` : '';
    invalidateSessionCache();
    expect((await detectActiveSessions()).activeMap.get(SID)).toBe(PID);
    const switchTo = vi.spyOn(rexTerminal, 'switchTo').mockResolvedValue({ kind: 'switched' });
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    await openSession(SID, hoisted.home, true, PID, 'rex', 'tab', 'some title', 'work');
    invalidateSessionCache();
    expect(switchTo).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(notices).toEqual([expect.stringMatching(/tab in Rex, so nothing was switched/)]);
  });

  it('a new tab that could not be shown is said, and is no failure', async () => {
    vi.spyOn(rexTerminal, 'launch').mockResolvedValue({ notShown: 'Open Rex to see it.' });
    await openSession(stopped(), hoisted.home, false, undefined, 'rex', 'tab', undefined, 'work');
    expect(notices).toEqual(['Opening in Rex…', 'Open Rex to see it.']);
  });

  it('resumes a stopped session with the same command as elsewhere', async () => {
    const launch = vi.spyOn(rexTerminal, 'launch').mockResolvedValue({});
    const id = stopped();
    await openSession(id, hoisted.home, false, undefined, 'rex', 'tab', undefined, 'work');
    expect(launch).toHaveBeenCalledWith(hoisted.home, expect.stringContaining(`--resume ${id}`));
    expect(launch.mock.calls[0][1]).toContain(hoisted.accountDir);
    expect(launch.mock.calls[0][1]).toMatch(/^cd "/);
    // A failure is on screen, and does not pass for a success.
    launch.mockRejectedValue(new Error('Rex is not installed'));
    notices = [];
    await expect(openSession(stopped(), hoisted.home, false, undefined, 'rex', 'tab', undefined, 'work')).rejects.toThrow();
    expect(notices).toEqual(['Opening in Rex…', expect.stringMatching(/Rex could not open a tab: Rex is not installed/)]);
  });
});

describe('a running session of the Claude Code extension', () => {
  /** A process of the extension under this app, as `ps` lists it. */
  const rowsOf = (app: string, pid: number, main = 500) => {
    const contents = `/Applications/${app}.app/Contents`;
    return [
      `${main} 1 ${START} ${contents}/MacOS/${app}`,
      `${main + 1} ${main} ${START} ${contents}/Frameworks/Helper.app/Contents/MacOS/Helper`,
      `${pid} ${main + 1} ${START} /u/extensions/claude-code/native-binary/claude`,
    ].join('\n');
  };
  const runsIn = (app: string, pid = PID_VS) => {
    hoisted.listing = rowsOf(app, pid);
  };
  /** `↩` on the session. */
  const go = async (settings: IDEMode, listedPid = PID_VS) => {
    updateCurrentIDEMode(settings);
    opened = [];
    await openSession(VS, '/w/api', true, listedPid, 'iterm2', 'tab');
    return opened;
  };
  // By the lock files no IDE has the project open, so this only brings the
  // window forward: the IDE restores its tabs itself.
  const code = [['-b', 'com.microsoft.VSCode', '/w/api']];
  const cursor = [['-b', 'com.todesktop.230313mzl4w4u92', '/w/api']];

  beforeEach(async () => {
    // The entrypoint of its registration: known once sessions were looked at.
    invalidateSessionCache();
    await detectActiveSessions();
  });
  afterEach(() => {
    updateCurrentIDEMode(IDEMode.VSCode);
    invalidateSessionCache();
  });

  it('is shown in the IDE it runs in, also when Settings name the other one', async () => {
    runsIn('Visual Studio Code');
    expect(await go(IDEMode.Cursor)).toEqual(code);
    runsIn('Cursor');
    expect(await go(IDEMode.VSCode)).toEqual(cursor);
    // The row names a process that is not this session's any more.
    expect(await go(IDEMode.VSCode, PID)).toEqual(cursor);
    // It runs in both: the one of the row that was chosen.
    const second = PID_VS + 20;
    register(second, { sessionId: VS, kind: 'interactive', entrypoint: 'claude-vscode' });
    hoisted.listing = `${rowsOf('Cursor', PID_VS)}\n${rowsOf('Visual Studio Code', second, 600)}`;
    expect(await go(IDEMode.VSCode)).toEqual(cursor);
    expect(await go(IDEMode.Cursor, second)).toEqual(code);
    expect(notices).toEqual([]);
  });

  it('gets the link where the project is open; one in the terminal of the IDE never does', async () => {
    vi.spyOn(childProcess, 'execFile').mockImplementation(((
      _file: string,
      args: string[],
      done?: () => void,
    ) => {
      opened.push(args);
      done?.();
    }) as never);
    const locks = path.join(hoisted.home, '.claude', 'ide');
    fs.mkdirSync(locks, { recursive: true });
    fs.writeFileSync(
      path.join(locks, '1.lock'),
      JSON.stringify({ pid: process.pid, workspaceFolders: ['/w/api'], ideName: 'Cursor' }),
    );
    runsIn('Cursor');
    await go(IDEMode.VSCode);
    const link = [`cursor://anthropic.claude-code/open?session=${VS}`];
    await vi.waitFor(() => expect(opened).toEqual([...cursor, link]), { timeout: 10_000 });

    // The extension would resume it: a second process on its transcript.
    runsIn('Cursor', PID);
    ttyAnswer = 'ttys004\n';
    opened = [];
    await openSession(SID, '/w/api', true, PID, 'vscode', 'tab');
    await new Promise((done) => setTimeout(done, 700)); // the link follows after 500 ms
    expect(opened).toEqual(cursor);
    expect(notices).toEqual([]);
  });

  it('nothing is opened while nobody can say which IDE that is', async () => {
    const unknown = async (settings: IDEMode) => {
      notices = [];
      expect(await go(settings)).toEqual([]);
      expect(notices).toEqual([IDE_NOT_KNOWN_MESSAGE]);
    };
    // `ps` gave no answer, or was cut short: what it had printed is no answer.
    await unknown(IDEMode.Cursor);
    runsIn('Visual Studio Code');
    hoisted.listingKilled = true;
    await unknown(IDEMode.Cursor);
    await unknown(IDEMode.VSCode);
    // Neither app's link reaches a third one.
    hoisted.listingKilled = false;
    runsIn('Visual Studio Code - Insiders');
    await unknown(IDEMode.VSCode);
  });

  it('a row that is older than the process: the same, with the IDE as launch terminal', async () => {
    // Registered since the sessions were looked at, so not known as one of the extension.
    const id = stopped();
    register(PID_VS + 1, { sessionId: id, kind: 'interactive', entrypoint: 'claude-vscode' });
    updateCurrentIDEMode(IDEMode.Cursor);
    const press = async () => {
      opened = [];
      await openSession(id, '/w/api', false, undefined, 'vscode', 'tab');
      return opened;
    };
    runsIn('Visual Studio Code', PID_VS + 1);
    expect(await press()).toEqual(code);
    expect(notices).toEqual([]);
    hoisted.listing = '';
    expect(await press()).toEqual([]);
    expect(notices).toEqual([IDE_NOT_KNOWN_MESSAGE]);
    // In a terminal app after all, which the detection did not name in time.
    runsIn('iTerm', PID_VS + 1);
    expect(await press()).toEqual([]);
  });
});

describe('openSession on a session whose terminal is gone (#94)', () => {
  it('runs no detection or script, copies nothing, and says what to do', async () => {
    await openSession(SID, hoisted.home, true, PID, 'codev', 'tab', 'some title', 'work');
    expect(ttyAsked).toEqual([PID]);
    expect(hoisted.detectCalls).toEqual([]);
    expect(execs).toEqual([]);
    expect(pbcopies).toEqual([]);
    expect(notices).toEqual([TERMINAL_GONE_SWITCH_MESSAGE]);
  });

  it('a session with a terminal switches as before', async () => {
    ttyAnswer = 'ttys004\n';
    await openSession(SID, hoisted.home, true, PID, 'codev', 'tab', undefined, 'work');
    expect(hoisted.detectCalls).toEqual([PID]);
    expect(notices).toEqual([]);
  });

  it('a process that is gone, or a failed ps, is not "terminal gone"', async () => {
    ttyAnswer = '';
    await openSession(SID, hoisted.home, true, PID, 'codev', 'tab', undefined, 'work');
    expect(hoisted.detectCalls).toEqual([PID]);
    expect(notices).toEqual([]);
  });

  it('a pid a later process holds is not this session: switched as before', async () => {
    hoisted.starts.set(PID, 'Tue Dec 15 09:00:00 2026');
    await openSession(SID, hoisted.home, true, PID, 'codev', 'tab', undefined, 'work');
    expect(hoisted.detectCalls).toEqual([PID]);
    expect(notices).toEqual([]);
  });

  it('when ps cannot prove the process, the switch runs as before', async () => {
    hoisted.psFails = true;
    await openSession(SID, hoisted.home, true, PID, 'codev', 'tab', undefined, 'work');
    expect(hoisted.detectCalls).toEqual([PID]);
    expect(notices).toEqual([]);
  });

  it('a VS Code session never had a tty: not asked, switched as before', async () => {
    await openSession(VS, hoisted.home, true, PID_VS, 'codev', 'tab', undefined, 'work');
    expect(ttyAsked).toEqual([]);
    expect(hoisted.detectCalls).toEqual([PID_VS]);
    expect(notices).not.toContain(TERMINAL_GONE_SWITCH_MESSAGE);
  });

  it('a registration for another session under the pid is not trusted', async () => {
    await openSession(VS, hoisted.home, true, PID, 'codev', 'tab', undefined, 'work');
    expect(ttyAsked).toEqual([]);
    expect(hoisted.detectCalls).toEqual([PID]);
  });
});
