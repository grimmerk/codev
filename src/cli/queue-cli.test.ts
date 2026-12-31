import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { Hold, outlook, QueueState, Ticket } from './queue';
import {
  launcher,
  lineOf,
  parseDuration,
  parseOptions,
  queueJson,
  QUEUE_USAGE,
  queueText,
  runOptions,
  runQueueCli,
} from './queue-cli';
import { waitingLine } from './queue-run';
import type { PausedRecord } from './session-pause';

const dirs: string[] = [];
const temp = (): string => {
  const d = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'codev-queue-cli-')),
  );
  dirs.push(d);
  return d;
};
afterEach(() =>
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })),
);

const at = (over = {}) => ({
  env: { CODEV_QUEUE_DIR: '/nowhere/q' } as Record<string, string>,
  cwd: '/work/acme-web',
  uid: process.getuid(),
  now: 1000,
  cores: 10,
  ...over,
});
const options = (...argv: string[]) => {
  const o = runOptions(argv, at());
  if ('error' in o) throw new Error(o.error);
  return o;
};

describe('parseDuration', () => {
  it('reads the usual forms, and nothing that could mean something else', () => {
    expect(['90s', '10m', '2h', '1h30m'].map(parseDuration)).toEqual([
      90_000, 600_000, 7_200_000, 5_400_000,
    ]);
    expect(
      ['', '10', '0m', '10 m', '-5m', '1.5h', '5m1h', undefined].map(
        parseDuration,
      ),
    ).toEqual(Array(8).fill(undefined));
  });
});

describe('codev queue run: what is asked for', () => {
  it('leaves everything after the first word, or after --, to the command', () => {
    expect(
      options('--name', 'x', 'yarn', 'test', '--name', 'y').command,
    ).toEqual(['yarn', 'test', '--name', 'y']);
    expect(options('--', '--odd', '--', 'z').command).toEqual([
      '--odd',
      '--',
      'z',
    ]);
    expect(options('--max=5m', '--kill', '--', 'a')).toMatchObject({
      kill: true,
      job: { maxMs: 300_000 },
    });
  });

  it('names the job after its folder, and never keeps the arguments', () => {
    const { job } = options('/usr/bin/curl', '--user', 'me:secret');
    expect(job).toMatchObject({
      name: 'acme-web',
      class: 'acme-web',
      program: 'curl',
      waitsSince: 1000,
      slots: 1,
    });
    expect(JSON.stringify(job)).not.toContain('secret');
  });

  it('keeps only the first word of a whole line given as one', () => {
    expect(options('./bin/db --password=secret x').job.program).toBe('db');
    expect(options('db -psecret').job.program).toBe('db');
  });

  it('says which session asked', () => {
    const session = (env: Record<string, string>) => {
      const o = runOptions(['true'], at({ env }));
      return 'job' in o && o.job.session;
    };
    expect(session({ CLAUDE_CODE_SESSION_ID: 'c' })).toBe('c');
    expect(session({ CLAUDE_CODE_SESSION_ID: 'c', CODEX_THREAD_ID: 't' })).toBe(
      't',
    ); // Codex, started by Claude Code
    expect(session({})).toBeUndefined();
  });

  it.each([
    [[], 'no command'],
    [['--max', '10', '--', 'a'], '--max needs a time'],
    [['--wait', 'long', 'a'], '--wait needs a time'],
    [['--kill', 'a'], '--kill needs --max'],
    [['--slots', '0', 'a'], '--slots is a number'],
    [['--slots', '9', 'a'], '--slots is a number'],
    [['--name', '--', 'a'], '--name needs a value'],
    [['--background', 'a'], 'unknown option --background'],
    [['--kill=yes', 'a'], 'unknown option'],
  ])('refuses %j', (argv, message) => {
    expect(runOptions(argv, at())).toEqual({
      error: expect.stringContaining(message),
    });
  });

  it('with --room takes a third of the cores as the most, and never more', () => {
    expect(options('--room', 'a').job).toMatchObject({ room: true, slots: 3 });
    expect(options('--room', '--slots', '2', 'a').job.slots).toBe(2);
    expect(options('--room', '--slots', '8', 'a').job.slots).toBe(3);
    expect(options('--slots', '8', 'a').job.slots).toBe(8); // a promise by its user
    expect(options('a').job).not.toHaveProperty('room');
  });

  it('keeps a name on one line', () => {
    expect(options('--name', 'a\u001b[2J\nb', 'x').job.name).toBe('a [2J b');
  });

  it('is told apart from an option without a value', () => {
    expect(parseOptions(['--a'], ['--a'], [])).toEqual({
      error: '--a needs a value',
    });
  });
});

const ticket = (name: string, over: Partial<Ticket>): Ticket => ({
  id: name,
  name,
  class: name,
  program: 'yarn',
  cwd: `/work/${name}`,
  pid: 7,
  waitsSince: 0,
  slots: 1,
  file: '/f',
  ...over,
});
const hold: Hold = {
  name: 'lead',
  class: 'c',
  reason: 'a build',
  since: 0,
  until: 700_000,
  file: '/h',
};
const state: QueueState = {
  running: [
    ticket('a', {
      waitsSince: 0,
      runsSince: 400_000,
      maxMs: 60_000,
      commandPid: 9,
    }),
  ],
  waiting: [
    ticket('c', { waitsSince: 100_000 }),
    ticket('b', { waitsSince: 200_000, first: true }),
  ],
  holds: [hold],
  turns: { classes: {} },
  readings: [],
  unknown: 0,
  warnings: [],
};

describe('codev queue: what is shown', () => {
  it('tells waiting and running apart, and counts --max from the start', () => {
    const { running } = queueJson(state, 520_000);
    expect(running).toMatchObject([
      {
        waitsSince: 0,
        runsSince: 400_000,
        waitedSeconds: 400,
        runsSeconds: 120,
        maxSeconds: 60,
        overMax: true,
      },
    ]);
    expect(queueJson(state, 430_000).running[0].overMax).toBe(false); // it came 7 minutes ago, it runs for 30 s
  });

  it('lists the waiting in the order of their turns, the paused last', () => {
    expect(lineOf(state, 520_000).map((t) => t.name)).toEqual(['b', 'c']);
    expect(queueJson(state, 520_000).waiting.map((t) => t.heldBy)).toEqual([
      null,
      'lead',
    ]);
    expect(lineOf(state, 800_000).map((t) => t.name)).toEqual(['b', 'c']); // `first`
  });

  it('reads well', () => {
    expect(queueText(state, 520_000)).toBe(
      [
        'PAUSED  class c, 3m 0s more · lead: a build',
        '',
        'RUNS  for    waited  who  program  class',
        '      2m 0s  6m 40s  a    yarn     a      OVER its --max of 1m 0s',
        '',
        'WAITS  for     who  program  class',
        '    1  5m 20s  b    yarn     b      first',
        '    2  7m 0s   c    yarn     c      paused by lead',
      ].join('\n'),
    );
    // A name in Chinese takes two columns per character.
    const [, first, second] = queueText(
      {
        ...state,
        running: [],
        holds: [],
        waiting: [ticket('結帳', {}), ticket('shop', { waitsSince: 1 })],
      },
      60_000,
    ).split('\n');
    expect(first).toBe('    1  1m 0s  結帳  yarn     結帳');
    expect(second).toBe('    2  1m 0s  shop  yarn     shop');
    expect(
      queueText({ ...state, running: [], waiting: [], holds: [] }, 1),
    ).toBe('Nothing runs, nothing waits.');
  });
});

describe('codev queue: a job that CodeV has paused', () => {
  const pausedAt = (pid: number, at: number): PausedRecord[] => [
    {
      sessionId: '1f0e2c9a-0000-4000-8000-000000000001',
      sessionPid: 1,
      sessionStart: '',
      pausedAt: at,
      processes: [{ pid, start: '', name: 'yarn', at }],
    },
  ];

  it('says so, since when, and what continues it', () => {
    // Its `codev queue run`, or only the command.
    for (const pid of [7, 9]) {
      const paused = pausedAt(pid, 460_000);
      expect(queueText(state, 520_000, paused)).toContain(
        'PAUSED for 1m 0s, keeps its turn, goes on with: codev session unpause 1f0e2c9a',
      );
      expect(queueJson(state, 520_000, paused).running[0].paused).toEqual({
        sessionId: '1f0e2c9a-0000-4000-8000-000000000001',
        since: 460_000,
        continueWith: 'codev session unpause 1f0e2c9a',
      });
    }
  });

  it('also when only programs below it were: its shell goes on, and waits for them', () => {
    const [record] = pausedAt(500, 460_000);
    const below = (above?: number[]) => [
      { ...record, processes: [{ ...record.processes[0], above }] },
    ];
    // Below the command, or below its `codev queue run`.
    for (const above of [
      [70, 9, 7, 1],
      [71, 7],
    ]) {
      expect(queueText(state, 520_000, below(above))).toContain(
        'programs it started PAUSED for 1m 0s, keeps its turn, goes on with: codev session unpause 1f0e2c9a',
      );
      expect(
        queueJson(state, 520_000, below(above)).running[0].paused,
      ).toMatchObject({ since: 460_000, part: true });
    }
    // Whoever waits for it reads the same.
    const seen = outlook(state, ticket('b', { waitsSince: 1 }), 520_000);
    expect(waitingLine(state, seen, 520_000, below([9]))).toContain(
      'programs that a (yarn) started have been paused for 1m 0s, and it keeps its turn (to continue them: codev session unpause 1f0e2c9a)',
    );
    // Another program of that session, or a note of a CodeV that did not write this down.
    for (const above of [[70, 1], undefined])
      expect(
        queueJson(state, 520_000, below(above)).running[0].paused,
      ).toBeNull();
  });

  it('not when the note is older than the job: the number was another process’s', () => {
    const late = {
      ...state,
      running: [ticket('a', { waitsSince: 470_000, runsSince: 480_000 })],
    };
    expect(
      queueJson(late, 520_000, pausedAt(7, 460_000)).running[0].paused,
    ).toBeNull();
    expect(queueJson(state, 520_000).running[0].paused).toBeNull();
  });
});

describe('codev queue: why the next one waits', () => {
  const now = 520_000;
  const reading = {
    at: now,
    physicalMb: 32_768,
    level: 2,
    cores: 10,
    cpuIdleMs: 9,
    cpuMs: 10,
  };
  const room = { slots: 3, room: true };
  const shown = (over: Partial<QueueState>) => {
    const s = { ...state, holds: [], ...over };
    const texts = queueJson(s, now).waiting.map((t) => t.waitsFor);
    const last = queueText(s, now).split('WAITS')[1].split('\n').slice(1);
    // The same words in both.
    texts.forEach((t, i) => expect(last[i]).toContain(t ?? ''));
    return texts;
  };
  const r = (more: Partial<Ticket>) => ticket('r', { runsSince: 0, ...more });
  const [b, c] = ['b', 'c'].map((n, i) =>
    ticket(n, { ...room, waitsSince: i }),
  );

  it('names the memory, for the first in line only', () => {
    const readings = [{ ...reading, swapUsedMb: 14_336 }];
    expect(shown({ running: [r(room)], waiting: [b, c], readings })).toEqual([
      'waits for memory: 14 GB swapped out',
      null,
    ]);
  });

  it('names one that wants to be alone, whichever side it is on', () => {
    const alone = ticket('alone', {});
    expect(shown({ running: [r(room)], waiting: [alone] })).toEqual([
      'waits to run alone',
    ]);
    expect(shown({ running: [r({})], waiting: [b] })).toEqual([
      'waits for one that runs alone',
    ]);
    // Without --room and --slots that is what everybody waits for.
    expect(shown({ running: [r({})], waiting: [alone] })).toEqual([null]);
  });

  it('names the most that run together', () => {
    const running = [1, 2, 3].map((id) => ({ ...r(room), id: `${id}` }));
    expect(shown({ running, waiting: [b] })).toEqual([
      'waits for a place, at most 3 together',
    ]);
  });
});

describe('codev queue: the other commands', () => {
  const cli = (argv: string[], over = {}) => {
    const io = { out: [] as string[], err: [] as string[] };
    const code = runQueueCli(argv, at(over), {
      out: (l) => io.out.push(l),
      err: (l) => io.err.push(l),
    });
    return { code, out: io.out.join('\n'), err: io.err.join('\n') };
  };

  it('shows an empty queue where there was none, and makes no folder for it', () => {
    const d = temp();
    const env = { CODEV_QUEUE_DIR: path.join(d, 'q') };
    expect(JSON.parse(cli([], { env }).out)).toMatchObject({
      running: [],
      waiting: [],
      holds: [],
    });
    expect(cli(['--pretty'], { env }).out).toBe('Nothing runs, nothing waits.');
    expect(fs.readdirSync(d)).toEqual([]);
  });

  it('wants an end for every pause', () => {
    expect(cli(['hold', '--reason', 'x'])).toMatchObject({
      code: 2,
      err: expect.stringContaining('always has an end'),
    });
  });

  it('releases the pause of one name only, unless asked for all', () => {
    const over = { env: { CODEV_QUEUE_DIR: path.join(temp(), 'q') } };
    expect(cli(['hold', '--for', '5m'], over)).toMatchObject({
      code: 0,
      out: expect.stringContaining('--name acme-web'),
    });
    cli(['hold', '--for', '5m', '--name', 'other', '--class', 'b'], over);
    expect(cli(['release', '--name', 'nobody'], over)).toMatchObject({
      code: 1,
      err: expect.stringContaining('acme-web, other'),
    });
    expect(cli(['release'], over)).toMatchObject({
      code: 0,
      out: 'Ended: acme-web',
    });
    expect(cli(['release', '--all'], over)).toMatchObject({
      code: 0,
      out: 'Ended: other',
    });
    expect(cli(['release'], over)).toMatchObject({
      code: 0,
      out: 'No pause holds.',
    });
  });

  it('answers help, and refuses what it does not know', () => {
    expect(cli(['help'])).toEqual({ code: 0, out: QUEUE_USAGE, err: '' });
    expect(cli(['hold', '--help']).out).toBe(QUEUE_USAGE);
    expect(cli(['start']).code).toBe(2);
    expect(cli(['--prety']).code).toBe(2);
    expect(cli(['show', 'x']).code).toBe(2);
  });

  it('installs a program for shells without the function, and overwrites only its own', () => {
    const d = path.join(temp(), 'bin');
    expect(cli(['install', '--dir', d])).toMatchObject({
      code: 0,
      out: expect.stringContaining('not on your PATH'),
    });
    expect(fs.statSync(path.join(d, 'codev-queue')).mode & 0o777).toBe(0o755);
    expect(
      cli(['install', '--dir', d], { env: { PATH: `/bin:${d}` } }).out,
    ).not.toContain('PATH');
    fs.chmodSync(path.join(d, 'codev-queue'), 0o000);
    expect(cli(['install', '--dir', d]).code).toBe(1); // cannot be read: not ours
    fs.chmodSync(path.join(d, 'codev-queue'), 0o755);
    fs.writeFileSync(path.join(d, 'codev-queue'), 'somebody else');
    expect(cli(['install', '--dir', d]).code).toBe(1);
    expect(fs.readFileSync(path.join(d, 'codev-queue'), 'utf-8')).toBe(
      'somebody else',
    );
  });
});

describe('the installed program', () => {
  const run = (script: string, ...args: string[]) =>
    execFileSync('sh', ['-c', script, 'codev-queue', ...args], {
      encoding: 'utf-8',
      stdio: 'pipe',
    });

  it('hands every argument on as it is, with a path that has a space and a quote', () => {
    const d = path.join(temp(), "it's here");
    fs.mkdirSync(d);
    const [bin, script] = [
      path.join(d, 'CodeV'),
      path.join(d, 'codev-queue.js'),
    ];
    fs.writeFileSync(
      bin,
      '#!/bin/sh\necho "node:$ELECTRON_RUN_AS_NODE"; for a; do echo "[$a]"; done\n',
      { mode: 0o755 },
    );
    fs.writeFileSync(script, '');
    expect(run(launcher(bin, script, true), 'run', '--', 'a b', '')).toBe(
      `node:1\n[${script}]\n[run]\n[--]\n[a b]\n[]\n`,
    );
    // The npm package is one file for every command.
    const one = path.join(d, 'codev.js');
    fs.writeFileSync(one, '');
    expect(run(launcher(bin, one, false), 'help')).toBe(
      `node:\n[${one}]\n[queue]\n[help]\n`,
    );
  }, 60_000);

  it('still runs the command when CodeV is not where it was', () => {
    const gone = launcher('/gone/CodeV', '/gone/codev-queue.js', true);
    const command = ['sh', '-c', 'echo "ran:$1"', 'sh', '--name'];
    expect(run(gone, 'run', '--', ...command)).toBe('ran:--name\n');
    expect(
      run(gone, 'run', '--max', '5m', '--kill', '--name=x', ...command),
    ).toBe('ran:--name\n');
    expect(() => run(gone, '--pretty')).toThrow(/CodeV is not where it was/);
  }, 60_000);
});
