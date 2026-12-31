import { ChildProcess, execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configDir } from '../instance';
import type { LoadFacts } from './session-load-read';
import { createLoadReader, realLoadDeps, runPs } from './session-load-read';
import type { Registration } from './session-self';
import { createPauser, pausedFile, PauseDeps, realPauseDeps } from './session-pause-run';

const START = 'Tue Nov 3 07:06:18 2026';
const S1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const SELF = 9000;

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-pause-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A Mac made of rows: signals change the state that the next listing shows. */
const mac = (rows: [pid: number, ppid: number, comm: string][], over: Partial<PauseDeps> = {}) => {
  const all = new Map(rows.map(([pid, ppid, comm]) => [pid, { pid, ppid, comm, state: 'S', start: START }]));
  const sent: string[] = [];
  const file = path.join(dir, 'paused-programs.json');
  const stored = (): number[] =>
    fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')).paused.flatMap((r: { processes: { pid: number }[] }) => r.processes.map((p) => p.pid)) : [];
  let now = 1_000_000;
  const deps: PauseDeps = {
    file,
    ps: async () => [...all.values()].map((p) => `${p.pid} ${p.ppid} 501 ${p.state} ${p.start} ${p.comm}`).join('\n'),
    registrations: () => [{ pid: 100, procStart: START, sessionId: S1 }],
    signal: (pid, signal) => {
      sent.push(`${signal === 'SIGSTOP' ? 'stop' : 'continue'} ${pid}`);
      const p = all.get(pid);
      if (p) p.state = signal === 'SIGSTOP' ? 'T' : 'S';
    },
    now: () => now,
    self: SELF,
    uid: 501,
    queue: () => null,
    wait: async (ms) => {
      now += ms;
    },
    ...over,
  };
  const facts = (): LoadFacts => {
    const table = new Map([...all.values()].map((p) => [p.pid, { ...p, rssKb: 200 * 1024, cpuMs: 0 }]));
    const root = { pid: 100, sessionId: S1 };
    const owners = new Map([...table.keys()].map((pid) => [pid, pid >= 100 && pid < 200 ? { root, adopted: false } : null]));
    return { before: { at: 0, table }, now: { at: 1000, table }, owners, registered: new Set([100]), services: new Map(), scriptOf: () => null };
  };
  return { all, sent, stored, file, deps, facts, pass: (ms: number) => { now += ms; } };
};
const ROOT = { pid: 100, start: START, sessionId: S1 };
const ROWS: Parameters<typeof mac>[0] = [[100, 1, 'claude'], [110, 100, 'zsh'], [120, 110, 'vitest'], [800, 1, 'editor']];

describe('createPauser', () => {
  it('writes them down before the first signal, stops parents first, continues children first', async () => {
    const m = mac(ROWS);
    const before: number[][] = [];
    const { signal } = m.deps;
    m.deps.signal = (pid, s) => {
      before.push(m.stored());
      signal(pid, s);
    };
    const pauser = createPauser(m.deps);
    expect((await pauser.pause(m.facts(), ROOT)).stopped.map((p) => p.pid)).toEqual([110, 120]);
    expect(before[0]).toEqual([110, 120]);
    expect((await pauser.paused())[0]).toMatchObject({ sessionId: S1, processes: [{ name: 'zsh' }, { name: 'vitest' }] });
    // Another CodeV, after a restart, knows them from the file.
    const again = createPauser(m.deps);
    expect(await again.unpause(await again.paused())).toEqual({ continued: [{ pid: 120, name: 'vitest' }, { pid: 110, name: 'zsh' }], stillStopped: 0 });
    expect(m.sent).toEqual(['stop 110', 'stop 120', 'continue 120', 'continue 110']);
    expect(before[3]).toEqual([110, 120]);
    expect(m.stored()).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual(['paused-programs.json']);
  });

  it('stops what was started while the others were being stopped, for a few rounds', async () => {
    const m = mac(ROWS);
    const { signal } = m.deps;
    let next = 130;
    m.deps.signal = (pid, s) => {
      signal(pid, s);
      if (next < 190) m.all.set(next, { pid: next, ppid: 120, comm: 'worker', state: 'S', start: START }), next++;
    };
    const { stopped } = await createPauser(m.deps).pause(m.facts(), ROOT);
    // Two, two, two, two: it does not chase a program that keeps on starting others.
    expect(stopped.map((p) => p.pid)).toEqual([110, 120, 130, 131, 132, 133, 134, 135]);
    expect(m.stored()).toEqual(stopped.map((p) => p.pid));
  });

  it('a program that ended before the signal, and its number another program’s: nothing is sent to it', async () => {
    const m = mac(ROWS);
    const facts = m.facts();
    m.all.set(120, { pid: 120, ppid: 1, comm: 'editor', state: 'S', start: 'Tue Nov 3 09:00:00 2026' });
    await createPauser(m.deps).pause(facts, ROOT);
    expect(m.sent).toEqual(['stop 110']);
    m.all.set(110, { pid: 110, ppid: 1, comm: 'editor', state: 'T', start: 'Tue Nov 3 09:00:00 2026' });
    const pauser = createPauser(m.deps);
    expect(await pauser.unpause(pauser.recorded())).toEqual({ continued: [], stillStopped: 0 });
    expect(m.sent).toEqual(['stop 110']);
  });

  it('a listing that fails halfway: they stay written down', async () => {
    const m = mac(ROWS);
    const { ps } = m.deps;
    let calls = 0;
    m.deps.ps = (args) => (++calls === 2 ? Promise.reject(new Error('ps did not answer')) : ps(args));
    expect((await createPauser(m.deps).pause(m.facts(), ROOT)).stopping).toHaveLength(2);
    expect(m.stored()).toEqual([110, 120]);
  });

  it('one that cannot be continued stays written down', async () => {
    const m = mac(ROWS);
    const pauser = createPauser(m.deps);
    await pauser.pause(m.facts(), ROOT);
    const { signal } = m.deps;
    m.deps.signal = (pid, s) => {
      if (pid === 110) throw Object.assign(new Error('no'), { code: 'EPERM' });
      signal(pid, s);
    };
    expect(await pauser.unpause(await pauser.paused())).toEqual({ continued: [{ pid: 120, name: 'vitest' }], stillStopped: 1 });
    expect(m.stored()).toEqual([110]);
  });

  it('a file it does not understand: no signal, and the file stays', async () => {
    const m = mac(ROWS);
    fs.writeFileSync(m.file, '{"paused":[{"sessionId":1}]}');
    const pauser = createPauser(m.deps);
    await expect(pauser.pause(m.facts(), ROOT)).rejects.toThrow('cannot understand');
    await expect(pauser.paused()).rejects.toThrow('cannot understand');
    expect(m.sent).toEqual([]);
    expect(fs.readFileSync(m.file, 'utf-8')).toBe('{"paused":[{"sessionId":1}]}');
  });

  it('two at once work one after the other; the lock of a run that died is taken away', async () => {
    const m = mac(ROWS, { wait: () => new Promise((r) => setTimeout(r, 1)) });
    // Longer than a pid can be: nobody has it.
    fs.writeFileSync(`${m.file}.lock`, '99999999 1000000 dead');
    const { signal } = m.deps;
    let second: Promise<{ continued: unknown[] }> | null = null;
    m.deps.signal = (pid, s) => {
      const other = createPauser(m.deps);
      second ??= other.unpause(other.recorded()); // asked for in the middle of the pause
      signal(pid, s);
    };
    expect((await createPauser(m.deps).pause(m.facts(), ROOT)).stopped).toHaveLength(2);
    expect((await second!).continued).toHaveLength(2);
    expect(m.sent).toEqual(['stop 110', 'stop 120', 'continue 120', 'continue 110']);
    // A lock of a running process is respected.
    fs.writeFileSync(`${m.file}.lock`, `${process.pid} 1000000 alive`);
    const waiting = mac(ROWS);
    await expect(createPauser(waiting.deps).unpause([{ sessionId: S1, sessionPid: 100, sessionStart: START, pausedAt: 0, processes: [] }])).rejects.toThrow('still at work');
  });

  it('a run that slept until it was taken for dead does not overwrite what another one wrote meanwhile', async () => {
    // Two sessions; the pause of the first is asleep in its last listing while the second is paused.
    const m = mac([...ROWS, [300, 1, 'claude'], [310, 300, 'tsc']], { wait: () => new Promise((r) => setTimeout(r, 1)) });
    const { ps, signal } = m.deps;
    let wake: () => void = () => undefined;
    const asleep = new Promise<void>((r) => { wake = r; });
    let calls = 0;
    const slept = createPauser({ ...m.deps, ps: async (args) => {
      const out = await ps(args); // as things were before it fell asleep
      if (++calls === 2) await asleep;
      return out;
    } });
    const first = slept.pause(m.facts(), ROOT);
    while (calls < 2) await new Promise((r) => setTimeout(r, 1));
    m.pass(6 * 60_000);
    const other = createPauser({ ...m.deps, signal });
    const facts = m.facts();
    const root = { pid: 300, sessionId: 'other' };
    facts.owners = new Map([[310, { root, adopted: false }]]);
    facts.now.table.set(310, { ...facts.now.table.get(310)!, rssKb: 900 * 1024 });
    expect((await other.pause(facts, { pid: 300, start: START, sessionId: 'other' })).stopped).toHaveLength(1);
    m.pass(2 * 60_000);
    // A third one is at work when it wakes: it waits its turn before it writes.
    fs.writeFileSync(`${m.file}.lock`, `${process.pid} ${m.deps.now()} third`);
    let done = false;
    void first.then(() => { done = true; });
    wake();
    await new Promise((r) => setTimeout(r, 30));
    expect(done).toBe(false);
    fs.unlinkSync(`${m.file}.lock`);
    await first;
    expect(m.stored().sort()).toEqual([110, 120, 310]);
    expect(fs.readdirSync(dir)).toEqual(['paused-programs.json']);
  });

  it('says when what it stopped has the turn in the queue, at once and at each look, and that others have to wait', async () => {
    const job = (pid: number) => ({ pid, commandPid: undefined as number | undefined, waitsSince: 0 });
    let queue: unknown = { running: [job(120)], waiting: [job(7), job(8)] };
    const m = mac(ROWS, { queue: () => queue as ReturnType<PauseDeps['queue']> });
    const pauser = createPauser(m.deps);
    expect((await pauser.pause(m.facts(), ROOT)).queueWaits).toBe(2);
    expect((await pauser.paused()).map((r) => r.queueWaits)).toEqual([2]);
    // The turn is somebody else's, or the queue cannot be read.
    queue = { running: [job(800)], waiting: [job(7)] };
    expect((await pauser.paused())[0].queueWaits).toBeNull();
    queue = null;
    expect((await pauser.paused())[0].queueWaits).toBeNull();
  });

  it('a job whose shell goes on, since a claude runs in it too: its tests are stopped, and it has the turn all the same', async () => {
    const rows: Parameters<typeof mac>[0] = [[100, 1, 'claude'], [110, 100, 'zsh'], [115, 110, 'node'], [116, 115, 'bash'], [117, 116, 'claude'], [120, 116, 'vitest'], [121, 120, 'node']];
    const at = (waitsSince: number) => ({ running: [{ pid: 115, commandPid: 116, waitsSince }], waiting: [{}, {}, {}] }) as unknown as ReturnType<PauseDeps['queue']>;
    let queue = at(0);
    const m = mac(rows, { queue: () => queue });
    const pauser = createPauser(m.deps);
    const done = await pauser.pause(m.facts(), ROOT);
    expect(done.stopped.map((p) => p.pid)).toEqual([120, 121]);
    expect(done.queueWaits).toBe(3);
    const [record] = createPauser(m.deps).recorded();
    expect(record.processes.map((p) => p.above)).toEqual([[116, 115, 110, 100], [120, 116, 115, 110, 100]]);
    expect((await pauser.paused())[0].queueWaits).toBe(3);
    // A job that came later and got the number of one that ended.
    queue = at(m.deps.now() + 1);
    expect((await pauser.paused())[0].queueWaits).toBeNull();
  });

  it('continues exactly the records it was given, whatever else is paused by then', async () => {
    const m = mac(ROWS);
    const pauser = createPauser(m.deps);
    await pauser.pause(m.facts(), ROOT);
    const seen = await pauser.paused();
    const file = JSON.parse(fs.readFileSync(m.file, 'utf-8'));
    m.all.set(310, { pid: 310, ppid: 1, comm: 'tsc', state: 'T', start: START });
    file.paused.push({ ...file.paused[0], sessionId: 'other', sessionPid: 300, processes: [{ pid: 310, start: START, name: 'tsc', at: 1 }] });
    fs.writeFileSync(m.file, JSON.stringify(file));
    expect((await pauser.unpause(seen)).continued.map((p) => p.pid)).toEqual([120, 110]);
    expect(m.stored()).toEqual([310]);
  });

  it('one that is at work in the system: said as stopping, and seen once it has stopped', async () => {
    const m = mac(ROWS);
    const { signal } = m.deps;
    m.deps.signal = (pid, s) => {
      if (pid === 120) m.all.get(120)!.state = 'U';
      else signal(pid, s);
    };
    const pauser = createPauser(m.deps);
    const r = await pauser.pause(m.facts(), ROOT);
    expect([r.stopped, r.stopping].map((l) => l.map((p) => p.pid))).toEqual([[110], [120]]);
    m.pass(5 * 60_000);
    expect((await pauser.paused())[0].stopping).toBe(1);
    m.all.get(120)!.state = 'T';
    expect((await pauser.paused())[0]).toMatchObject({ stopping: 0, processes: [{ pid: 110 }, { pid: 120 }] });
  });

  it('knows whether the session’s process is still that one, and which id it has now', async () => {
    const m = mac(ROWS);
    const pauser = createPauser(m.deps);
    await pauser.pause(m.facts(), ROOT);
    m.deps.registrations = () => [{ pid: 100, procStart: START, sessionId: 'after /clear' }];
    expect((await pauser.paused())[0]).toMatchObject({ sessionId: S1, sessionNow: 'after /clear' });
    m.all.set(100, { pid: 100, ppid: 1, comm: 'claude', state: 'S', start: 'Tue Nov 3 09:00:00 2026' });
    expect((await pauser.paused())[0].sessionNow).toBeNull();
  });

  it('nothing is paused: not even ps runs; what is gone leaves the file at a look', async () => {
    const m = mac(ROWS);
    let calls = 0;
    const { ps } = m.deps;
    m.deps.ps = (args) => (calls++, ps(args));
    const pauser = createPauser(m.deps);
    expect(await pauser.paused()).toEqual([]);
    expect(calls).toBe(0);
    await pauser.pause(m.facts(), ROOT);
    m.all.delete(110);
    m.all.delete(120);
    m.pass(1);
    expect(await pauser.paused()).toEqual([]);
    expect(m.stored()).toEqual([]);
  });
});

it('the file stands beside the other stores, for a test instance too', () => {
  expect(path.dirname(pausedFile({}, '/home/x'))).toBe(configDir('/home/x', null));
  expect(path.dirname(pausedFile({ CODEV_INSTANCE: 'test', CODEV_SCHEDULE_DIR: '/elsewhere' }, '/home/x'))).toBe(configDir('/home/x', 'test'));
});

/**
 * The real path: a tree of processes that this test starts, and `ps`, `top`
 * and signals as they are. Whatever is wrong in the code above, a process that
 * is not below `root` gets no signal: `signal` asks `ps` itself first.
 */
describe.runIf(process.platform === 'darwin')('a real tree of processes', () => {
  let root: ChildProcess | null = null;
  afterEach(() => {
    if (root?.pid) {
      try {
        process.kill(-root.pid, 'SIGKILL'); // its own group, which only this test's processes are in
      } catch {
        // already gone
      }
    }
    root = null;
  });
  const ps = (args: string[]): string => execFileSync('ps', args, { encoding: 'utf-8', env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } });
  const processes = () =>
    ps(['-axo', 'pid=,ppid=,state=,command=']).split('\n').flatMap((l) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l);
      return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), state: m[3], command: m[4] }] : [];
    });
  const treeOf = (top: number) => {
    const all = processes();
    const inside = new Set([top]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const p of all) if (inside.has(p.ppid) && !inside.has(p.pid)) grew = !!inside.add(p.pid);
    }
    return all.filter((p) => inside.has(p.pid));
  };

  it('is stopped and continued; the session’s process and its small helper go on', { timeout: 120_000 }, async () => {
    // The root starts a small helper, and a shell with a program that holds 320 MB beside a loop that starts others.
    const heavy = 'const b = Buffer.alloc(320 * 1024 * 1024, 7); setInterval(() => b[0]++, 1000)';
    const script = `
      const { spawn } = require('child_process');
      spawn('sleep', ['300'], { stdio: 'ignore' });
      spawn('/bin/bash', ['-c', '"$0" -e "$1" & while :; do sleep 0.3; done', process.execPath, ${JSON.stringify(heavy)}], { stdio: 'ignore' });
      setInterval(() => {}, 1000);`;
    root = spawn(process.execPath, ['-e', script], { stdio: 'ignore', detached: true });
    const pid = root.pid as number;
    const start = ps(['-o', 'lstart=', '-p', String(pid)]).trim().replace(/\s+/g, ' ');
    const registration = { pid, sessionId: S1, entrypoint: 'cli', procStart: start, accountLabel: 'main' } as Registration;
    const read = createLoadReader({ ...realLoadDeps(() => []), registrations: () => [registration] });
    const pauser = createPauser({
      ...realPauseDeps(runPs, () => [registration]),
      file: path.join(dir, 'paused-programs.json'),
      signal: (to, signal) => {
        if (to === pid || !treeOf(pid).some((p) => p.pid === to)) throw new Error(`${to} is not below the root`);
        process.kill(to, signal);
      },
    });
    const isHeavy = (p: { command: string }) => p.command.includes('Buffer.alloc') && !p.command.includes('/bin/bash') && !p.command.includes('spawn(');
    let reading = await read({ footprint: true });
    for (let i = 0; i < 20 && pauser.plan(reading.facts, { pid }).rssKb < 320 * 1024; i++) reading = await read({ footprint: true });
    expect(reading.memoryIs).toBe('footprint');

    const { stopped } = await pauser.pause(reading.facts, { pid, start, sessionId: S1 });
    const states = treeOf(pid);
    const small = states.find((p) => p.command === 'sleep 300');
    expect(states.find((p) => p.pid === pid)?.state).not.toMatch(/^T/);
    expect(small?.state).not.toMatch(/^T/);
    // The shell, the program and what the loop had started: all of them, and nothing new runs.
    const rest = states.filter((p) => p.pid !== pid && p !== small);
    expect(rest.some(isHeavy)).toBe(true);
    expect(rest.map((p) => p.state[0])).toEqual(rest.map(() => 'T'));
    expect(stopped.map((p) => p.pid).sort()).toEqual(rest.map((p) => p.pid).sort());
    expect((await pauser.paused())[0].processes).toHaveLength(rest.length);

    const { continued, stillStopped } = await pauser.unpause(await pauser.paused());
    expect(stillStopped).toBe(0);
    expect(continued).toHaveLength(rest.length);
    expect(treeOf(pid).filter((p) => p.state.startsWith('T'))).toEqual([]);
    expect(await pauser.paused()).toEqual([]);
    // The loop goes on starting others. A single look can fall between two of them.
    const seen = new Set<number>();
    await vi.waitFor(() => {
      for (const p of treeOf(pid)) if (p.command === 'sleep 0.3') seen.add(p.pid);
      expect(seen.size).toBeGreaterThan(1);
    }, { timeout: 30_000, interval: 100 });
  });
});
