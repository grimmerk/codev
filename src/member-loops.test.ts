import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { restartPrompt } from './cli/pending-loop';
import { loopLaunch, MemberLoop } from './member-loops';

// openSessionListMembers with `restartLoop`, over a throw-away HOME (every
// path the module reads hangs off os.homedir()). Nothing is launched: the two
// child_process calls it ends in are caught, and what they would have run is
// what the tests look at.
/* eslint-disable-next-line @typescript-eslint/no-var-requires */
const childProcess = require('child_process');

const HOUR = 60 * 60 * 1000;
let home: string;
let project: string;
let env: Record<string, string | undefined>;
/** Shell lines handed to a terminal or to the background launcher. */
let ran: string[];

const id = (n: number) => `cccccccc-0000-4000-8000-00000000000${n}`;
const COMMAND = `/loop 20m check "the build"\nand don't touch $HOME`;

const line = (o: Record<string, unknown>) => JSON.stringify(o) + '\n';
/** A dynamic loop that armed a wake-up and never woke; shape of 2.1.355. */
const loopTranscript = (armedAt: number, prompt = COMMAND) =>
  line({
    type: 'user',
    isSidechain: false,
    message: { role: 'user', content: 'start' },
    timestamp: new Date(armedAt - 60000).toISOString(),
    turnOrigin: 'human',
    cwd: project,
  }) +
  line({
    type: 'assistant',
    isSidechain: false,
    message: {
      role: 'assistant',
      stop_reason: 'tool_use',
      content: [
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'ScheduleWakeup',
          input: { delaySeconds: 1200, prompt },
        },
      ],
    },
    timestamp: new Date(armedAt).toISOString(),
  }) +
  line({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }],
    },
    toolUseResult: {
      scheduledFor: armedAt + 1200000,
      clampedDelaySeconds: 1200,
      wasClamped: false,
    },
    timestamp: new Date(armedAt + 10).toISOString(),
  });

const transcriptOf = (sessionId: string) =>
  path.join(
    home,
    '.claude',
    'projects',
    project.replace(/[^a-zA-Z0-9]/g, '-'),
    `${sessionId}.jsonl`,
  );
const write = (sessionId: string, text: string) => {
  fs.mkdirSync(path.dirname(transcriptOf(sessionId)), { recursive: true });
  fs.writeFileSync(transcriptOf(sessionId), text);
};

beforeEach(() => {
  env = {
    HOME: process.env.HOME,
    CODEV_SCHEDULE_DIR: process.env.CODEV_SCHEDULE_DIR,
  };
  home = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'codev-member-loops-')),
  );
  project = path.join(home, 'acme-app');
  fs.mkdirSync(project);
  process.env.HOME = home;
  process.env.CODEV_SCHEDULE_DIR = path.join(home, 'scheduled');
  ran = [];
  type Done = (err: Error | null, stdout: string, stderr: string) => void;
  vi.spyOn(childProcess, 'exec').mockImplementation(((
    command: string,
    _o: unknown,
    done: Done,
  ) => {
    const script = /^osascript (.+)$/.exec(command);
    const text = script ? fs.readFileSync(script[1], 'utf-8') : command;
    // A resume with a first prompt gives the terminal only `sh '<file>'`.
    const file = /sh '([^']+resume\.sh)'/.exec(text);
    ran.push(file ? fs.readFileSync(file[1], 'utf-8') : text);
    done(null, '', '');
  }) as never);
  vi.spyOn(childProcess, 'execFile').mockImplementation(((
    _file: string,
    args: string[],
    ...rest: unknown[]
  ) => {
    ran.push(args.join(' '));
    (rest.pop() as Done)(null, '', '');
  }) as never);
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(home, { recursive: true, force: true });
});

const open = async (
  members: { n: number; restartLoop?: string; background?: boolean }[],
  terminalApp = 'ghostty',
  staggerMs = 0,
) => {
  const { openSessionListMembers } = await import('./claude-session-utility');
  return openSessionListMembers(
    members.map(({ n, ...m }) => ({ sessionId: id(n), project, ...m })),
    terminalApp,
    'tab',
    staggerMs,
  );
};
const quoted = `'${restartPrompt(COMMAND).replace(/'/g, `'\\''`)}'`;

describe('openSessionListMembers with restartLoop', () => {
  it('resumes with the /loop command as the first prompt, in a terminal and in the background', async () => {
    write(id(1), loopTranscript(Date.now() - 5 * HOUR));
    write(id(2), loopTranscript(Date.now() - 5 * HOUR));
    const r = await open([
      { n: 1, restartLoop: COMMAND },
      { n: 2, restartLoop: COMMAND, background: true },
    ]);
    expect(r).toEqual({
      opened: [id(1), id(2)],
      skipped: [],
      loopsRestarted: [id(1), id(2)],
      loopsLeft: [],
    });
    expect(ran).toHaveLength(2);
    expect(ran[0]).toContain(`--resume ${id(1)} ${quoted}`);
    expect(ran[1]).toContain(`--bg --resume ${id(2)} ${quoted}`);
  });

  it('starts no loop that was not asked for', async () => {
    write(id(3), loopTranscript(Date.now() - 5 * HOUR));
    write(id(4), loopTranscript(Date.now() - 5 * HOUR));
    const r = await open([{ n: 3 }, { n: 4, background: true }]);
    expect(r).toMatchObject({
      opened: [id(3), id(4)],
      loopsRestarted: [],
      loopsLeft: [],
    });
    expect(ran.join('\n')).toContain(id(3));
    expect(ran.join('\n')).not.toContain('/loop');
  });

  it('opens without the loop when it was restarted since the list was read', async () => {
    write(id(5), loopTranscript(Date.now() - 5 * HOUR));
    const { loadStoppedLoops } = await import('./claude-session-utility');
    const members = [{ sessionId: id(5), project }];
    expect((await loadStoppedLoops(members))[id(5)]).toMatchObject({
      command: COMMAND,
      restart: 'offered',
    });
    fs.appendFileSync(
      transcriptOf(id(5)),
      line({
        type: 'user',
        message: { role: 'user', content: COMMAND },
        timestamp: new Date().toISOString(),
        turnOrigin: 'human',
      }),
    );
    expect(await loadStoppedLoops(members)).toEqual({});
    const r = await open([{ n: 5, restartLoop: COMMAND }]);
    expect(r).toMatchObject({
      opened: [id(5)],
      loopsRestarted: [],
      loopsLeft: [{ sessionId: id(5), reason: 'no longer stopped' }],
    });
    expect(ran.join('\n')).not.toContain('/loop');
  });

  it('leaves the loop of a session a scheduled message will resume, and one due over a week ago', async () => {
    write(id(6), loopTranscript(Date.now() - 5 * HOUR));
    write(id(7), loopTranscript(Date.now() - 8 * 24 * HOUR));
    const { addScheduled, defaultScheduleDir } =
      await import('./cli/scheduled-send');
    expect(defaultScheduleDir().startsWith(home)).toBe(true);
    addScheduled(defaultScheduleDir(), {
      v: 1,
      id: id(9),
      target: `claude:${id(6)}`,
      text: 'go on',
      dueAt: new Date(Date.now() + HOUR).toISOString(),
      createdAt: new Date().toISOString(),
      creator: 'a hook',
      cwd: project,
      noReply: true,
      sender: { kind: 'terminal', name: 'a hook', replyTo: null },
      key: `resume:${id(6)}`,
    });
    const r = await open([
      { n: 6, restartLoop: COMMAND },
      { n: 7, restartLoop: COMMAND },
    ]);
    expect(r).toMatchObject({
      opened: [id(6), id(7)],
      loopsRestarted: [],
      loopsLeft: [
        { sessionId: id(6), reason: 'a scheduled message resumes it' },
        { sessionId: id(7), reason: 'due over a week ago' },
      ],
    });
    expect(ran.join('\n')).not.toContain('/loop');
  });

  it('does not start another command than the one shown', async () => {
    write(id(5), loopTranscript(Date.now() - 5 * HOUR, '/loop something else'));
    expect(await open([{ n: 5, restartLoop: COMMAND }])).toMatchObject({
      opened: [id(5)],
      loopsRestarted: [],
      loopsLeft: [{ sessionId: id(5), reason: 'its command changed' }],
    });
    expect(ran.join('\n')).not.toContain('/loop');
  });

  it('does not launch a member that started during the pause before it', async () => {
    write(id(1), loopTranscript(Date.now() - 5 * HOUR));
    write(id(2), loopTranscript(Date.now() - 5 * HOUR));
    const pause = 777;
    const later = global.setTimeout;
    vi.spyOn(global, 'setTimeout').mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      if (ms !== pause) return later(fn, ms);
      const dir = path.join(home, '.claude', 'sessions');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `${process.pid}.json`),
        JSON.stringify({
          pid: process.pid,
          sessionId: id(2),
          cwd: project,
          startedAt: Date.now(),
          kind: 'interactive',
          entrypoint: 'cli',
        }),
      );
      return later(fn, 0);
    }) as never);
    const r = await open(
      [
        { n: 1, restartLoop: COMMAND },
        { n: 2, restartLoop: COMMAND },
      ],
      'ghostty',
      pause,
    );
    expect(r).toEqual({
      opened: [id(1)],
      skipped: [{ sessionId: id(2), reason: 'already running' }],
      loopsRestarted: [id(1)],
      loopsLeft: [],
    });
    expect(ran.join('\n')).not.toContain(id(2));
  });

  it.each([
    [{ code: 127 }, '(127)'],
    [{ code: null, killed: true, signal: 'SIGTERM' }, '(timed out)'],
    [{ code: null, killed: false, signal: 'SIGKILL' }, '(SIGKILL)'],
  ])('logs why a background start failed, not the loop: %j', async (how, why) => {
    write(id(2), loopTranscript(Date.now() - 5 * HOUR));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const run = childProcess.execFile.getMockImplementation();
    childProcess.execFile.mockImplementation(
      (file: string, args: string[], ...rest: unknown[]) => {
        const text = args.join(' ');
        if (!text.includes('--bg')) return run(file, args, ...rest);
        const err = new Error(`Command failed: ${file} ${text}`);
        (rest.pop() as (...a: unknown[]) => void)(
          Object.assign(err, how),
          '',
          'no such command',
        );
      },
    );
    const r = await open([{ n: 2, restartLoop: COMMAND, background: true }]);
    expect(r.skipped).toEqual([{ sessionId: id(2), reason: 'launch failed' }]);
    const logged = log.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain(why);
    expect(logged).toContain('no such command');
    expect(logged).not.toContain('check "the build"');
  });

  it('opens where no command can be given without the loop, and says so', async () => {
    write(id(8), loopTranscript(Date.now() - 5 * HOUR));
    const r = await open([{ n: 8, restartLoop: COMMAND }], 'vscode');
    expect(r).toMatchObject({
      opened: [id(8)],
      loopsRestarted: [],
      loopsLeft: [{ sessionId: id(8), reason: 'VS Code takes no command' }],
    });
    expect(ran.join('\n')).not.toContain('/loop');
  });
});

describe('loopLaunch', () => {
  const loop: MemberLoop = {
    command: '/loop x',
    reason: 'r',
    dueAt: 1,
    restart: 'offered',
  };
  it('never moves a Claude Desktop conversation into a terminal for its loop', () => {
    const route = { background: false, terminalApp: 'iterm2', inDesktop: true };
    expect(loopLaunch(loop, '/loop x', route)).toEqual({
      left: 'Claude Desktop takes no command',
    });
    expect(
      loopLaunch(loop, '/loop x', { ...route, inDesktop: false }),
    ).toEqual({
      prompt: restartPrompt('/loop x'),
    });
    // The background launcher takes one whatever the terminal setting is.
    expect(
      loopLaunch(loop, '/loop x', {
        ...route,
        terminalApp: 'vscode',
        background: true,
        inDesktop: false,
      }),
    ).toEqual({ prompt: restartPrompt('/loop x') });
  });
});
