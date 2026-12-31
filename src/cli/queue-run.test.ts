/**
 * `codev queue run` as real processes: what only the kernel can answer. Every
 * wait here is for an event, never for a time that a busy machine can miss.
 */
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { tryLock, unlock } from './kernel-lock';
import {
  enter,
  Job,
  note,
  noteReading,
  openQueueDir,
  placeFile,
  readQueue,
  ring,
} from './queue';
import { queueJson } from './queue-cli';
import { ROOM } from './queue-room';

let build: string;
const LONG = 120_000;

beforeAll(() => {
  // The files as the app ships them: one .js per module, plain Node.
  build = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-queue-build-'));
  for (const name of [
    'child-env',
    'claude-command',
    'codev-queue',
    'kernel-lock',
    'memory-pressure',
    'queue',
    'queue-cli',
    'queue-paused',
    'queue-room',
    'queue-run',
    'scheduled-send',
    'session-load',
    'session-pause',
    'session-pause-run',
    'shared-services',
    'shell-line',
    'shell-quote',
    'turn-lines',
  ]) {
    const source = fs.readFileSync(path.join(__dirname, `${name}.ts`), 'utf-8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    });
    fs.writeFileSync(path.join(build, `${name}.js`), outputText);
  }
});
afterAll(() => fs.rmSync(build, { recursive: true, force: true }));

const kill = (pid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(pid, signal);
  } catch {
    // gone
  }
};

const until = async <T>(
  what: string,
  look: () => T | undefined | false,
): Promise<T> => {
  for (let i = 0; i < 1000; i++) {
    const v = look();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`never happened: ${what}`);
};

interface Run {
  pid: number;
  kill: (s: NodeJS.Signals) => void;
  stdout: () => string;
  stderr: () => string;
  /** The process is gone. */
  ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/** A queue of its own in a folder of its own ($D for the commands). */
const world = () => {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'codev-queue-run-')),
  );
  const q = path.join(dir, 'q');
  const children: ChildProcess[] = [];
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    CODEV_QUEUE_DIR: q,
    D: dir,
    // What CodeV has paused is written down below it.
    HOME: dir,
  };
  delete environment.CODEV_QUEUE_JOB;
  delete environment.CODEV_INSTANCE;
  const cli = path.join(build, 'codev-queue.js');
  const state = () => queueJson(readQueue(q, Date.now()), Date.now());

  /** Change Node's `fs` in every `codev queue` that starts from now on. */
  const preload = (script: string) => {
    const file = path.join(dir, 'preload.js');
    fs.writeFileSync(file, `const fs = require('fs');\n${script}`);
    environment.NODE_OPTIONS = `--require ${file}`;
  };

  const start = (
    args: string[],
    more: { env?: NodeJS.ProcessEnv; input?: string } = {},
  ): Run => {
    const c = spawn(process.execPath, [cli, ...args], {
      env: { ...environment, ...more.env },
      cwd: dir,
      stdio: 'pipe',
    });
    children.push(c);
    c.stdin.end(more.input ?? '');
    const text = { out: '', err: '' };
    c.stdout.on('data', (d) => (text.out += d));
    c.stderr.on('data', (d) => (text.err += d));
    return {
      pid: c.pid,
      kill: (s) => c.kill(s),
      stdout: () => text.out,
      stderr: () => text.err,
      ended: new Promise((r) =>
        c.on('exit', (code, signal) => r({ code, signal })),
      ),
    };
  };
  /** Run it to its end, with all of its output. */
  const finished = async (
    args: string[],
    more: { env?: NodeJS.ProcessEnv; input?: string } = {},
  ) => {
    const r = start(args, more);
    const c = children[children.length - 1];
    const status = await new Promise<number | null>((done) =>
      c.on('close', done),
    );
    return { status, stdout: r.stdout(), stderr: r.stderr() };
  };
  return {
    q,
    cli,
    environment,
    /** From the moment that $D/full is there: no byte and no new file. What exists can be opened and locked. */
    fullDisk: () =>
      preload(`const full = () => fs.existsSync(process.env.D + '/full');
        const fail = () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
        const { openSync, writeSync, writeFileSync } = fs;
        fs.openSync = (f, ...a) => (a[0] !== 'r' && full() && !fs.existsSync(f) ? fail() : openSync(f, ...a));
        fs.writeSync = (fd, ...a) => (fd > 2 && full() ? fail() : writeSync(fd, ...a));
        fs.writeFileSync = (...a) => (full() ? fail() : writeFileSync(...a));`),
    preload,
    state,
    finished,
    run: (...args: string[]) => start(['run', ...args]),
    at: (name: string) => path.join(dir, name),
    isThere: (name: string) => fs.existsSync(path.join(dir, name)),
    go: () => fs.writeFileSync(path.join(dir, 'go'), ''),
    running: (name: string) =>
      until(`${name} runs`, () =>
        state().running.find((r) => r.name === name && r.commandPid),
      ),
    waiting: (n: number) =>
      until(`${n} wait`, () => state().waiting.length === n),
    close: () => {
      // A command whose codev was killed is nobody's child: the queue knows it.
      if (fs.existsSync(q) && fs.statSync(q).isDirectory())
        for (const r of state().running)
          if (r.commandPid) kill(r.commandPid, 'SIGKILL');
      children.forEach((c) => c.kill('SIGKILL'));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
};

const test = (
  name: string,
  body: (w: ReturnType<typeof world>) => Promise<void>,
) =>
  it.concurrent(
    name,
    async () => {
      const w = world();
      try {
        await body(w);
      } finally {
        w.close();
      }
    },
    LONG,
  );

/**
 * A job that runs until `go`. It looks without starting a program each time,
 * and it cannot outlive its test: it ends with the folder, or after 150 s.
 */
const HOLD = [
  '--',
  process.execPath,
  '-e',
  `const { existsSync } = require('fs');
  const { D } = process.env;
  setInterval(() => (existsSync(D + '/go') || !existsSync(D)) && process.exit(0), 50);
  setTimeout(() => process.exit(1), 150_000);`,
];
/** For a shell that has to go on: until its folder is gone, and not for ever. */
const GO_ON =
  'i=0; while [ -d "$D" ] && [ $i -lt 1000 ]; do i=$((i+1)); sleep 0.1; done';

describe('codev queue run: the command is as it was', () => {
  test('keeps output, input and exit status', async ({ finished, state }) => {
    expect(
      await finished(['run', '--', 'sh', '-c', 'cat; echo err >&2; exit 7'], {
        input: 'in',
      }),
    ).toEqual({ stdout: 'in', stderr: 'err\n', status: 7 });
    expect(state()).toMatchObject({ running: [], waiting: [] });
  });

  test('ends by the signal that ended the command', async ({ run }) => {
    expect(await run('--', 'sh', '-c', 'kill -TERM $$').ended).toEqual({
      code: null,
      signal: 'SIGTERM',
    });
  });

  test('answers like a shell when there is no such program', async ({
    finished,
    at,
  }) => {
    const r = await finished(['run', '--', 'yarn lint && yarn test']);
    expect(r.status).toBe(127);
    expect(r.stderr).toContain(
      "codev queue run -- sh -c 'yarn lint && yarn test'",
    );
    fs.writeFileSync(at('text'), 'no program');
    expect((await finished(['run', '--', at('text')])).status).toBe(126);
  });

  test('hands signals on to the command, which may answer them as it likes', async ({
    run,
    isThere,
  }) => {
    const r = run(
      '--',
      'sh',
      '-c',
      `trap "exit 9" TERM; echo > "$D/ready"; ${GO_ON}`,
    );
    await until('the trap is set', () => isThere('ready'));
    r.kill('SIGTERM');
    expect(await r.ended).toEqual({ code: 9, signal: null });
  });
});

describe('codev queue run: one at a time', () => {
  test('starts the next when the first is done, and says why it waited', async ({
    run,
    running,
    isThere,
    go,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    const second = run('--name', 'two', '--', 'sh', '-c', 'echo > "$D/two"');
    await until('the second says that it waits', () =>
      second.stderr().includes('one (node) has run for'),
    );
    expect(isThere('two')).toBe(false);
    go();
    expect((await first.ended).code).toBe(0);
    expect((await second.ended).code).toBe(0);
    expect(isThere('two')).toBe(true);
    await until('it says that its turn came', () =>
      second.stderr().includes('your turn after'),
    );
  });

  test('says that the one it waits for was paused, also when that comes later', async ({
    run,
    running,
    at,
    go,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    const early = run('--name', 'two', '--', 'true');
    await until('it says that it waits', () =>
      early.stderr().includes('one (node) has run for'),
    );
    const now = Date.now();
    const sessionId = '1f0e2c9a-0000-4000-8000-000000000001';
    fs.mkdirSync(at('.config/codev'), { recursive: true });
    fs.writeFileSync(
      at('.config/codev/paused-programs.json'),
      JSON.stringify({
        version: 1,
        paused: [
          {
            sessionId,
            sessionPid: 1,
            sessionStart: '',
            pausedAt: now,
            processes: [{ pid: first.pid, start: '', name: 'node', at: now }],
          },
        ],
      }),
    );
    const said =
      /one \(node\) has been paused for .* and keeps its turn \(to continue it: codev session unpause 1f0e2c9a\)/g;
    const late = run('--name', 'three', '--', 'true');
    await until('both say it', () =>
      [early, late].every((r) => r.stderr().match(said)),
    );
    go();
    await Promise.all([first, early, late].map((r) => r.ended));
    // Once each, however often they looked.
    expect([early, late].map((r) => r.stderr().match(said).length)).toEqual([
      1, 1,
    ]);
  });

  test('forgets a waiter that was killed', async ({
    run,
    running,
    waiting,
    isThere,
    go,
    state,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    const gone = run('--name', 'gone', '--', 'sh', '-c', 'echo > "$D/gone"');
    const last = run('--name', 'last', '--', 'true');
    await waiting(2);
    gone.kill('SIGKILL');
    await gone.ended;
    go();
    expect((await first.ended).code).toBe(0);
    expect((await last.ended).code).toBe(0);
    expect(isThere('gone')).toBe(false);
    expect(state().waiting).toEqual([]);
  });

  test('leaves at once when a waiter is asked to end, by that signal', async ({
    run,
    running,
    waiting,
    state,
  }) => {
    run('--name', 'one', ...HOLD);
    await running('one');
    const second = run('--name', 'two', '--', 'true');
    await waiting(1);
    second.kill('SIGTERM');
    expect(await second.ended).toEqual({ code: null, signal: 'SIGTERM' });
    expect(state().waiting).toEqual([]);
  });

  test('keeps the place for a command whose codev was killed, and frees it when the command ends', async ({
    run,
    running,
    waiting,
    isThere,
    state,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    const { commandPid } = await running('one');
    first.kill('SIGKILL');
    await first.ended;
    const second = run('--name', 'two', '--', 'sh', '-c', 'echo > "$D/two"');
    await waiting(1);
    await until('it has looked, and sleeps', () =>
      second.stderr().includes('waiting for a turn'),
    );
    expect(state().running).toMatchObject([
      { name: 'one', orphan: true, commandPid },
    ]);
    expect(isThere('two')).toBe(false);
    kill(commandPid, 'SIGKILL'); // nobody rings: the waiter finds out by itself
    expect((await second.ended).code).toBe(0);
  });

  test('passes a waiter that stands still, and lets it run later', async ({
    run,
    running,
    waiting,
    isThere,
    go,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    const still = run('--name', 'still', '--', 'sh', '-c', 'echo > "$D/still"');
    await waiting(1);
    const last = run('--name', 'last', '--', 'true');
    await waiting(2);
    still.kill('SIGSTOP'); // Ctrl-Z
    go();
    expect((await first.ended).code).toBe(0);
    expect((await last.ended).code).toBe(0);
    expect(isThere('still')).toBe(false);
    still.kill('SIGCONT');
    expect((await still.ended).code).toBe(0);
    expect(isThere('still')).toBe(true);
  });

  test('is not kept waiting by a server the command left behind', async ({
    run,
    finished,
    at,
  }) => {
    expect(
      (
        await run(
          '--',
          'sh',
          '-c',
          'sleep 50 > /dev/null 2>&1 & echo $! > "$D/server"',
        ).ended
      ).code,
    ).toBe(0);
    const server = Number(fs.readFileSync(at('server'), 'utf-8'));
    expect(
      (await finished(['run', '--wait', '20s', '--', 'true'])).status,
    ).toBe(0);
    process.kill(server, 0); // it is still there
    kill(server, 'SIGKILL');
  });

  test('does not wait for itself: a run inside a run goes on', async ({
    finished,
    cli,
  }) => {
    const inner = `"${process.execPath}" "${cli}" run --wait 1s -- echo inside`;
    expect(await finished(['run', '--', 'sh', '-c', inner])).toEqual({
      stdout: 'inside\n',
      stderr: '',
      status: 0,
    });
  });

  test('knows a run inside a run also with a folder given as a relative path', async ({
    finished,
    cli,
  }) => {
    const inner = `"${process.execPath}" "${cli}" run --wait 1s -- echo inside`;
    expect(
      await finished(['run', '--', 'sh', '-c', inner], {
        env: { CODEV_QUEUE_DIR: 'q' },
      }),
    ).toMatchObject({ stdout: 'inside\n', status: 0 });
  });

  test('knows a run inside a run also when the job could not note that it runs', async ({
    run,
    running,
    waiting,
    at,
    go,
    cli,
    fullDisk,
  }) => {
    fullDisk();
    run('--name', 'one', ...HOLD);
    await running('one');
    const inner = `"${process.execPath}" "${cli}" run --wait 5s -- echo inside`;
    const outer = run('--name', 'two', '--', 'sh', '-c', inner);
    await waiting(1);
    fs.writeFileSync(at('full'), '');
    go();
    expect((await outer.ended).code).toBe(0);
    await until('the inner one ran', () => outer.stdout() === 'inside\n');
  });

  test('takes a run for one inside only while that job runs', async ({
    run,
    running,
    finished,
    q,
  }) => {
    run('--name', 'one', ...HOLD);
    await running('one');
    // The variable of a job that is over, as a terminal opened by it would still have it.
    const env = {
      CODEV_QUEUE_JOB: `${process.pid}:${path.join(q, 'over.job')}`,
    };
    expect(
      await finished(['run', '--wait', '1s', '--', 'echo', 'inside'], { env }),
    ).toMatchObject({ stdout: '', status: 75 });
  });

  test('runs two at a time when both allow it, and nobody beside one that wants to be alone', async ({
    run,
    running,
    waiting,
    finished,
    state,
  }) => {
    run('--name', 'a', '--slots', '2', ...HOLD);
    await running('a');
    run('--name', 'b', '--slots', '2', ...HOLD);
    await running('b');
    run('--name', 'c', '--slots', '2', ...HOLD);
    await waiting(1);
    expect(state().running).toHaveLength(2);
    expect((await finished(['run', '--wait', '1s', '--', 'true'])).status).toBe(
      75,
    );
  });
});

describe('codev queue run --room: together while there is room', () => {
  const MB = 1024 * 1024;
  /** What was seen some time ago on the Mac that is pretended below: 10 GB, 8 of 10 cores idle. */
  const seen = (q: string, ago: number, swapUsedMb: number) => {
    const at = Date.now() - ago;
    noteReading(q, {
      at,
      swapUsedMb,
      physicalMb: 10_240,
      level: 1,
      cores: 10,
      cpuIdleMs: 8 * at,
      cpuMs: 10 * at,
    });
  };
  /** What `sysctl` and Node would say about the Mac, from now on: $D/swap in MB of 10 GB. Each look leaves a line in $D/looks. */
  const pretendMac = (w: ReturnType<typeof world>, swapMb: number) => {
    fs.writeFileSync(w.at('swap'), String(swapMb));
    w.preload(`const cp = require('child_process');
      const os = require('os');
      const { execFile } = cp;
      const { D } = process.env;
      os.totalmem = () => ${10_240 * MB};
      os.cpus = () => {
        const now = Date.now();
        return Array(10).fill({ times: { user: now * 0.2, nice: 0, sys: 0, idle: now * 0.8, irq: 0 } });
      };
      cp.execFile = (program, args, options, done) => {
        if (!program.endsWith('/sysctl')) return execFile(program, args, options, done);
        fs.appendFileSync(D + '/looks', process.pid + '\\n');
        const used = fs.readFileSync(D + '/swap', 'utf-8');
        setImmediate(done, null, 'total = 9999.00M  used = ' + used + '.00M  free = 0.00M\\n1\\n');
      };`);
  };
  /** A job that has run for a while, held by this test itself. Returns how it ends. */
  const longRunning = ({ q }: ReturnType<typeof world>, ms = 600_000) => {
    openQueueDir(q, process.getuid());
    const now = Date.now();
    const job: Job = {
      id: `${now - ms}-1-abcdef`,
      name: 'long',
      class: 'long',
      program: 'yarn',
      cwd: '/w',
      pid: 1,
      waitsSince: now - ms,
      slots: 3,
      room: true,
    };
    const { file, fd } = enter(q, job);
    const place = tryLock(placeFile(q, 1));
    note(fd, { runsSince: now - ms });
    let over = false;
    return () => {
      if (over) return;
      over = true;
      fs.rmSync(file, { force: true });
      unlock(fd);
      unlock(place);
      ring(q);
    };
  };

  test('starts one beside another while there is room, and the next one not before that has shown its size', async (w) => {
    pretendMac(w, 1000);
    const end = longRunning(w);
    seen(w.q, 20_000, 1000);
    try {
      w.run('--room', '--name', 'two', ...HOLD);
      await w.running('two');
      const three = w.run('--room', '--name', 'three', ...HOLD);
      await until('it says why it waits', () =>
        three.stderr().includes('waits to see what two (node) needs'),
      );
      expect(w.state().running.map((r) => r.name)).toEqual(['long', 'two']);
    } finally {
      end();
    }
  });

  test('starts nothing while memory is short, looks once for all, and goes on when there is room', async (w) => {
    pretendMac(w, 5000);
    const end = longRunning(w);
    try {
      const two = w.run('--room', '--name', 'two', ...HOLD);
      const why = 'waits for memory: 4.9 GB swapped out';
      await until('it says why it waits', () => two.stderr().includes(why));
      const three = w.run('--room', '--name', 'three', ...HOLD);
      await until('so does the next', () => three.stderr().includes(why));
      expect(w.state()).toMatchObject({
        running: [{ name: 'long' }],
        waiting: [
          { name: 'two', waitsFor: why },
          { name: 'three', waitsFor: null },
        ],
      });
      expect(fs.readFileSync(w.at('looks'), 'utf-8')).toBe(`${two.pid}\n`);
      // The next looks, without the wait for them.
      seen(w.q, 20_000, 100);
      seen(w.q, 0, 100);
      ring(w.q);
      await w.running('two');
      expect(w.state().waiting).toMatchObject([{ name: 'three' }]);
    } finally {
      end();
    }
  });

  test('looks again at the moment when the other one has shown its size', async (w) => {
    pretendMac(w, 1000);
    const end = longRunning(w, ROOM.settleMs - 3000);
    seen(w.q, 20_000, 1000);
    try {
      const two = w.run('--room', '--name', 'two', ...HOLD);
      await until('it waits', () =>
        two.stderr().includes('waits to see what long (yarn) needs'),
      );
      await w.running('two');
      const [, first, second] = readQueue(w.q, Date.now()).readings;
      expect(second.at - first.at).toBeLessThan(ROOM.readEveryMs);
    } finally {
      end();
    }
  });

  test('runs one after the other when memory stays short', async (w) => {
    pretendMac(w, 9000);
    const end = longRunning(w);
    try {
      const two = w.run('--room', '--name', 'two', '--', 'true');
      await until('it waits', () =>
        two.stderr().includes('waits for memory: 8.8 GB'),
      );
      end();
      expect((await two.ended).code).toBe(0);
    } finally {
      end();
    }
  });

  test('waits where the Mac cannot be read, as in a sandbox, and does not take the queue for broken', async (w) => {
    w.preload(`require('child_process').execFile = () => {
      throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
    };`);
    const end = longRunning(w);
    try {
      const two = w.run('--room', '--name', 'two', '--', 'true');
      await until('it waits', () =>
        two.stderr().includes('waits for the next look at memory and CPU'),
      );
      expect(w.state().waiting).toMatchObject([{ name: 'two' }]);
      end();
      expect((await two.ended).code).toBe(0);
      expect(two.stderr()).not.toContain('without a turn');
    } finally {
      end();
    }
  });
});

describe('codev queue run: when something goes wrong', () => {
  test('waits on after an error that passes, and does not run beside another job', async ({
    run,
    running,
    isThere,
    go,
    preload,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    preload(`let left = 3;
      const { readdirSync } = fs;
      fs.readdirSync = (...a) => {
        if (left-- > 0) throw Object.assign(new Error('ENFILE: file table overflow'), { code: 'ENFILE' });
        return readdirSync(...a);
      };`);
    const second = run('--name', 'two', '--', 'sh', '-c', 'echo > "$D/two"');
    await until('it waits', () =>
      second.stderr().includes('waiting for a turn'),
    );
    expect(second.stderr()).not.toContain('without a turn');
    expect(isThere('two')).toBe(false);
    go();
    await first.ended;
    expect((await second.ended).code).toBe(0);
  });

  test('does not add up two errors that lie far apart', async ({
    run,
    running,
    isThere,
    at,
    go,
    preload,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    // One error at the first look, one more a minute later; the minute is only in the clock.
    preload(`const later = () => fs.existsSync(process.env.D + '/later');
      const fail = () => { throw Object.assign(new Error('ENFILE: file table overflow'), { code: 'ENFILE' }); };
      const { readdirSync, openSync, readFileSync, writeFileSync } = fs;
      const clock = process.hrtime.bigint;
      process.hrtime.bigint = () => clock() + (later() ? 60_000_000_000n : 0n);
      let [one, two] = [true, true];
      const once = (real) => (...a) => {
        if (!two || !later()) return real(...a);
        two = false;
        writeFileSync(process.env.D + '/failed', '');
        fail();
      };
      fs.readdirSync = (...a) => (one ? ((one = false), fail()) : readdirSync(...a));
      fs.openSync = once(openSync); // how macOS asks for a lock
      fs.readFileSync = once(readFileSync); // and Linux`);
    const second = run('--name', 'two', '--', 'sh', '-c', 'echo > "$D/two"');
    await until('it waits', () =>
      second.stderr().includes('waiting for a turn'),
    );
    fs.writeFileSync(at('later'), '');
    await until('the second error', () => isThere('failed'));
    await new Promise((done) => setTimeout(done, 1500));
    expect(second.stderr()).not.toContain('without a turn');
    go();
    await first.ended;
    expect((await second.ended).code).toBe(0);
  });

  test('is not kept back by a killed waiter that wanted more room', async ({
    run,
    running,
    waiting,
    isThere,
  }) => {
    run('--name', 'one', '--slots', '2', ...HOLD);
    await running('one');
    const alone = run('--name', 'alone', '--', 'true');
    await waiting(1);
    const small = run(
      '--name',
      'small',
      '--slots',
      '2',
      '--',
      'sh',
      '-c',
      'echo > "$D/small"',
    );
    await until('it waits behind that one', () =>
      small.stderr().includes('1 job goes first'),
    );
    expect(isThere('small')).toBe(false);
    alone.kill('SIGKILL');
    expect((await small.ended).code).toBe(0); // while `one` still runs
  });

  test('says at once that there is no such program, not after the wait', async ({
    run,
    running,
    finished,
  }) => {
    run('--name', 'one', ...HOLD);
    await running('one');
    expect((await finished(['run', '--', 'nosuch'])).status).toBe(127);
  });

  test('waits for a path that a job before it makes', async ({
    run,
    running,
    waiting,
    at,
    go,
  }) => {
    run('--name', 'one', ...HOLD);
    await running('one');
    const second = run('--', './made', 'by one');
    await waiting(1);
    fs.writeFileSync(at('made'), '#!/bin/sh\necho "$1"\n', { mode: 0o755 });
    go();
    expect((await second.ended).code).toBe(0);
    await until('it ran', () => second.stdout() === 'by one\n');
  });

  test('gets in line later when it could not at first', async ({
    run,
    running,
    waiting,
    finished,
    state,
    fullDisk,
    at,
  }) => {
    run('--name', 'one', ...HOLD);
    await running('one');
    fullDisk();
    fs.writeFileSync(at('full'), '');
    const second = run('--name', 'two', '--', 'true');
    await until('it says that it is not in line', () =>
      second.stderr().includes('cannot get in line'),
    );
    expect(state().waiting).toEqual([]);
    fs.rmSync(at('full'));
    await finished(['hold', '--for', '1s']); // anything that rings
    await waiting(1);
    expect(state().waiting[0].name).toBe('two');
  });

  test('still runs one at a time when the folder is emptied and no file can be written', async ({
    run,
    running,
    waiting,
    fullDisk,
    q,
    at,
    go,
  }) => {
    fullDisk();
    const job = 'echo b >> "$D/log"; sleep 0.3; echo e >> "$D/log"';
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    const others = [1, 2, 3].map((n) =>
      run('--name', `w${n}`, '--', 'sh', '-c', job),
    );
    await waiting(3);
    for (const f of fs.readdirSync(q))
      if (f.endsWith('.job')) fs.rmSync(path.join(q, f));
    fs.writeFileSync(at('full'), '');
    go();
    expect((await first.ended).code).toBe(0);
    for (const o of others) expect((await o.ended).code).toBe(0);
    expect(fs.readFileSync(at('log'), 'utf-8')).toBe('b\ne\n'.repeat(3));
  });

  test('ends by a signal that comes while the folder fails, and runs nothing', async ({
    run,
    isThere,
    preload,
  }) => {
    preload(`const { mkdirSync, writeFileSync } = fs;
      fs.mkdirSync = () => {
        writeFileSync(process.env.D + '/tried', '');
        throw Object.assign(new Error('ENFILE: file table overflow'), { code: 'ENFILE' });
      };`);
    const r = run('--', 'sh', '-c', 'echo > "$D/ran"');
    await until('it has tried', () => isThere('tried'));
    r.kill('SIGTERM');
    expect(await r.ended).toEqual({ code: null, signal: 'SIGTERM' });
    expect(isThere('ran')).toBe(false);
  });

  test('gets in line again when somebody empties the folder', async ({
    run,
    running,
    waiting,
    q,
    at,
    state,
    go,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    const second = run('--name', 'two', ...HOLD);
    await waiting(1);
    const [{ waitsSince }] = state().waiting;
    // In one step: file by file, `two` would make them again meanwhile.
    fs.renameSync(q, at('gone'));
    // `one` cannot be known any more, so `two` runs; but it is in line, as old as before.
    expect((await running('two')).waitsSince).toBe(waitsSince);
    go();
    expect((await first.ended).code).toBe(0);
    expect((await second.ended).code).toBe(0);
  });
});

describe('codev queue run: times', () => {
  test('gives up after --wait, without running the command', async ({
    run,
    running,
    finished,
    isThere,
    state,
  }) => {
    run('--name', 'one', ...HOLD);
    await running('one');
    const r = await finished([
      'run',
      '--wait',
      '1s',
      '--',
      'sh',
      '-c',
      'echo > "$D/two"',
    ]);
    expect(r.status).toBe(75);
    expect(r.stderr).toContain('did not run');
    expect(isThere('two')).toBe(false);
    expect(state().waiting).toEqual([]);
  });

  test('shows a job over its --max and lets it go on', async ({
    run,
    state,
    go,
  }) => {
    const r = run('--name', 'one', '--max', '1s', ...HOLD);
    await until('it is over', () => state().running[0]?.overMax);
    await until('it says so', () => r.stderr().includes('it goes on'));
    go();
    expect((await r.ended).code).toBe(0);
  });

  test('counts --max from the start of the command, not from when it began to wait', async ({
    run,
    running,
    waiting,
    state,
    go,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    run('--name', 'two', '--max', '1s', '--', 'sh', '-c', GO_ON);
    await waiting(1);
    const [{ waitsSince }] = state().waiting;
    await until(
      'it has waited longer than its --max',
      () => Date.now() - waitsSince > 1500,
    );
    go();
    await first.ended;
    const job = await running('two');
    expect(job.waitsSince).toBe(waitsSince);
    expect(job.runsSince - job.waitsSince).toBeGreaterThan(1500);
    expect(job.overMax).toBe(Date.now() - job.runsSince > 1000);
  });

  test('with --kill stops the command and what it started', async ({
    run,
    at,
    isThere,
  }) => {
    // A very busy machine may need longer than the first --max to start both shells.
    for (const max of ['3s', '10s', '30s']) {
      const r = run(
        '--max',
        max,
        '--kill',
        '--',
        'sh',
        '-c',
        `sh -c 'echo $$ > "$D/child"; ${GO_ON}'; echo > "$D/after"`,
      );
      expect((await r.ended).code).toBe(124);
      if (isThere('child')) break;
    }
    const child = Number(fs.readFileSync(at('child'), 'utf-8'));
    expect(() => process.kill(child, 0)).toThrow('ESRCH');
    expect(isThere('after')).toBe(false);
  });

  test('with --kill ends a command that does not listen, also when `ps` fails', async ({
    run,
    isThere,
    preload,
  }) => {
    preload(`const cp = require('child_process');
      const { execFileSync } = cp;
      let asked = 0;
      cp.execFileSync = (program, ...a) => {
        if (program === 'ps' && asked++ > 0) throw new Error('no ps');
        return execFileSync(program, ...a);
      };`);
    // A very busy machine may need longer than the first --max to set the trap.
    for (const max of ['2s', '10s', '30s']) {
      const r = run(
        '--max',
        max,
        '--kill',
        '--',
        'sh',
        '-c',
        `trap "" TERM; echo > "$D/deaf"; ${GO_ON}`,
      );
      expect((await r.ended).code).toBe(124);
      if (isThere('deaf')) break;
    }
    expect(isThere('deaf')).toBe(true);
  });

  test('does not count the time in which it could not run, as while the Mac sleeps', async ({
    run,
    running,
    at,
    isThere,
    go,
    preload,
  }) => {
    // Node's clock goes on during sleep: here it jumps an hour once $D/slept is there.
    preload(`const clock = process.hrtime.bigint;
      let looks = 0;
      process.hrtime.bigint = () => {
        if (!fs.existsSync(process.env.D + '/slept')) return clock();
        if (++looks === 3) fs.writeFileSync(process.env.D + '/looked', '');
        return clock() + 3_600_000_000_000n;
      };`);
    const r = run('--name', 'one', '--max', '10m', '--kill', ...HOLD);
    await running('one');
    fs.writeFileSync(at('slept'), '');
    await until('it has looked at the clock again', () => isThere('looked'));
    expect(r.stderr()).toBe('');
    go();
    expect((await r.ended).code).toBe(0);
  });

  test('starts nothing during a pause, and goes on when it is released', async ({
    run,
    finished,
    state,
  }) => {
    expect(
      (
        await finished([
          'hold',
          '--for',
          '10m',
          '--reason',
          'a build',
          '--name',
          'lead',
        ])
      ).status,
    ).toBe(0);
    const r = run('--name', 'one', '--', 'true');
    await until('it says why', () =>
      /lead asked for a pause.*a build/.test(r.stderr()),
    );
    expect(state().waiting).toMatchObject([{ name: 'one', heldBy: 'lead' }]);
    expect((await finished(['release', '--name', 'lead'])).status).toBe(0);
    expect((await r.ended).code).toBe(0);
  });

  test('goes on by itself when a pause ends', async ({ run, finished }) => {
    await finished(['hold', '--for', '2s']);
    expect((await run('--', 'true').ended).code).toBe(0);
  });
});

describe('codev queue run where there can be no queue', () => {
  test('runs the command without a turn, and says so', async ({
    finished,
    q,
  }) => {
    fs.writeFileSync(q, 'a file, not a folder');
    const r = await finished(['run', '--', 'echo', 'ran']);
    expect([r.stdout, r.status]).toEqual(['ran\n', 0]);
    expect(r.stderr).toContain('running without a turn');
  });

  test('on a full disk loses the order, and still runs one at a time', async ({
    run,
    running,
    state,
    go,
    at,
    fullDisk,
  }) => {
    fullDisk();
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    const early = run(
      '--name',
      'early',
      '--',
      'sh',
      '-c',
      'echo b >> "$D/log"; sleep 0.3; echo e >> "$D/log"',
    );
    await until(
      'one is in line before the disk is full',
      () => state().waiting.length === 1,
    );
    fs.writeFileSync(at('full'), '');
    const late = [1, 2, 3].map((n) =>
      run(
        '--name',
        `late${n}`,
        '--',
        'sh',
        '-c',
        'echo b >> "$D/log"; sleep 0.3; echo e >> "$D/log"',
      ),
    );
    for (const l of late)
      await until('it says that it is not in line', () =>
        l.stderr().includes('no space left on device'),
      );
    expect(fs.existsSync(at('log'))).toBe(false);
    go();
    for (const j of [first, early, ...late])
      expect((await j.ended).code).toBe(0);
    expect(fs.readFileSync(at('log'), 'utf-8')).toBe('b\ne\n'.repeat(4)); // never two at a time
  });

  test('still runs one at a time when no job can write its file', async ({
    run,
    running,
    isThere,
    go,
    q,
  }) => {
    const first = run('--name', 'one', ...HOLD);
    await running('one');
    fs.chmodSync(q, 0o500); // nothing new in the folder, as on a full disk
    const second = run('--name', 'two', '--', 'sh', '-c', 'echo > "$D/two"');
    await until('it says that it is not in line', () =>
      second.stderr().includes('one at a time still holds'),
    );
    expect(isThere('two')).toBe(false);
    go();
    await first.ended;
    expect((await second.ended).code).toBe(0);
    fs.chmodSync(q, 0o700);
  });
});
