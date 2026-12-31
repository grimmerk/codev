import { describe, expect, it } from 'vitest';

import { createLoadReader, LoadDeps } from './session-load-read';
import type { Registration } from './session-self';

const S1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const START = 'Tue Nov  3 07:06:18 2026';
const line = (pid: number, ppid: number, mb: number, time: string, comm: string) => `${pid} ${ppid} ${mb * 1024} ${time} ${START} ${comm}`;
const registration = (over: Partial<Registration> = {}) =>
  ({ pid: 100, sessionId: S1, entrypoint: 'cli', procStart: START, accountLabel: 'main', ...over } as Registration);

const setup = (listings: string[][], over: Partial<LoadDeps> = {}) => {
  let clock = 0;
  const calls: string[][] = [];
  const read = createLoadReader({
    ps: async (args) => {
      calls.push(args);
      if (args[0] === '-axo') return (listings.length > 1 ? listings.shift()! : listings[0]).join('\n');
      return args[0] === 'eww'
        ? ` 300 node /p/node_modules/.bin/vite --token secret SECRET=x CLAUDE_CODE_SESSION_ID=${S1}\n`
        : ' 300 node /p/node_modules/.bin/vite --token secret\n';
    },
    registrations: () => [registration()],
    clock: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
    ...over,
  });
  return { read, calls, pass: (ms: number) => { clock += ms; } };
};
const LISTING = [line(100, 1, 200, '0:10.00', 'claude'), line(300, 1, 90, '0:01.00', 'node')];
const LATER = [line(100, 1, 200, '0:10.10', 'claude'), line(300, 1, 90, '0:04.00', 'node')];

describe('createLoadReader', () => {
  it('two listings the first time, then one per reading; what is known of a process is not asked again', async () => {
    const { read, calls, pass } = setup([LISTING, LATER]);
    const first = await read();
    expect(first.seconds).toBe(1.5);
    expect(first.sessions[0]).toMatchObject({ sessionId: S1, processes: 2, adopted: 1 });
    expect(first.sessions[0].programs[0]).toMatchObject({ name: 'vite', cpu: 200 });
    expect(calls.map((c) => c[0])).toEqual(['-axo', '-axo', 'eww', '-ww']);
    pass(5000);
    const second = await read();
    expect(second.seconds).toBe(5);
    expect(second.sessions[0].programs[0]).toMatchObject({ processes: 1, cpu: 0 });
    expect(calls).toHaveLength(5);
  });

  it('a process that becomes another program (exec) is asked again', async () => {
    const shell = line(300, 1, 90, '0:01.00', '/bin/bash');
    const { read, calls, pass } = setup([[LISTING[0], shell], [LISTING[0], shell], LATER], {});
    const first = await read();
    expect(first.sessions[0].processes).toBe(2);
    const before = calls.length;
    pass(5000);
    await read();
    expect(calls.slice(before).map((c) => c[0])).toEqual(['-axo', 'eww', '-ww']);
  });

  it('a shared service is told by its command line, once, and is not the session’s', async () => {
    const rows = [
      line(100, 1, 200, '0:10.00', 'claude'),
      line(300, 1, 60, '0:01.00', '/opt/bin/codex'),
      line(310, 300, 900, '0:01.00', 'node'),
      line(320, 100, 5, '0:01.00', 'node'),
      line(330, 100, 5, '0:01.00', 'node'),
    ];
    const commands = [
      ' 300 /opt/bin/codex app-server --listen unix:// --managed-daemon',
      ' 310 node /p/node_modules/.bin/vitest',
      ' 320 node /plugins/codex/scripts/app-server-broker.mjs serve --endpoint unix:/tmp/b.sock --cwd /p',
    ];
    const top = async () => rows.map((r) => `${r.split(' ')[0]} 60M`).join('\n');
    const { read, calls, pass } = setup([rows], {
      ps: async (args) => {
        calls.push(args);
        if (args[0] === '-axo') return rows.join('\n');
        return args[0] === 'eww' ? commands.map((c) => `${c} CLAUDE_CODE_SESSION_ID=${S1}`).join('\n') : commands.join('\n');
      },
      top,
    });
    // The usual look asks only what weighs something.
    const usual = await read();
    expect(usual.sessions[0]).toMatchObject({ processes: 3, adopted: 0 });
    expect(usual.facts.services).toEqual(new Map([[300, 'Tue Nov 3 07:06:18 2026']]));
    // The one for a pause asks the light ones too. 330 did not say what it is: it is left alone, and still counts as the session's.
    pass(5000);
    const forPause = await read({ footprint: true });
    expect([...forPause.facts.services.keys()].sort()).toEqual([300, 320, 330]);
    expect(forPause.sessions[0]).toMatchObject({ processes: 2 });
    const asked = calls.length;
    pass(5000);
    await read();
    expect(calls).toHaveLength(asked + 1);
  });

  it('knows its own ps by its parent, not that of another program', async () => {
    const ps = (pid: number, ppid: number) => line(pid, ppid, 1, '0:00.01', 'ps');
    const { read } = setup([[...LISTING, ps(5000, 42), ps(9000, 7)], [...LATER, ps(5150, 42), ps(9999, 7)]], { pid: 42 });
    expect((await read()).newPerSecond).toBe(100);
    expect((await setup([LISTING, LATER]).read()).newPerSecond).toBeNull();
    // A `ps` gets its number when it starts, however long it then takes.
    let clock = 0;
    const slow = [2000, 300];
    const listings = [[...LISTING, ps(5000, 42)], [...LATER, ps(5350, 42)]];
    const uneven = setup([], {
      pid: 42,
      clock: () => clock,
      wait: async (ms) => { clock += ms; },
      ps: async (args) => {
        if (args[0] !== '-axo') return '';
        clock += slow.shift() ?? 0;
        return (listings.shift() ?? []).join('\n');
      },
    });
    // The second began 2,000 + 500 ms after the first: 1,500 from the middle of one to the next.
    expect((await uneven.read()).newPerSecond).toBe(140);
  });

  it('small helpers cost no question of their own', async () => {
    const { read, calls } = setup([[LISTING[0], line(300, 1, 5, '0:01.00', 'node')]]);
    await read();
    expect(calls.map((c) => c[0])).toEqual(['-axo', '-axo']);
  });

  it('says how long ps took, without the wait between the listings', async () => {
    let clock = 0;
    const { read } = setup([LISTING, LATER], {
      clock: () => clock,
      wait: async (ms) => { clock += ms; },
      ps: async (args) => {
        clock += 400;
        return args[0] === '-axo' ? LISTING.join('\n') : '';
      },
    });
    // Two listings, and the two questions side by side.
    expect((await read()).busyMs).toBeLessThanOrEqual(1600);
    expect((await read()).busyMs).toBeLessThan(1500);
  });

  it('nothing of an environment or an argument comes back', async () => {
    const { read } = setup([LISTING, LATER]);
    const r = await read();
    expect(JSON.stringify({ ...r, registrations: [...r.registrations] })).not.toMatch(/SECRET|secret|token/);
  });

  it('after a pause it takes two again: an average over an hour is not now', async () => {
    const { read, calls, pass } = setup([LISTING, LATER]);
    await read();
    pass(3_600_000);
    expect((await read()).seconds).toBe(1.5);
    expect(calls.filter((c) => c[0] === '-axo')).toHaveLength(4);
  });

  it('a registration counts only for the process that wrote it, and a one-shot run is no session', async () => {
    const other = setup([LISTING], { registrations: () => [registration({ procStart: 'Mon Nov  2 01:00:00 2026' })] });
    expect((await other.read()).sessions).toEqual([]);
    const oneShot = setup([LISTING], { registrations: () => [registration({ entrypoint: 'sdk-cli' })] });
    expect((await oneShot.read()).sessions).toEqual([]);
  });

  it('a file without procStart: the shared rule decides (the process is Claude Code and older than the file)', async () => {
    const made = Date.parse(`${START} UTC`) + 60_000;
    const noStart = (startedAt: number) => setup([LISTING], { registrations: () => [registration({ procStart: '', startedAt })] });
    expect((await noStart(made).read()).sessions).toMatchObject([{ sessionId: S1 }]);
    // Older than the process: the file of one that is gone.
    expect((await noStart(made - 3_600_000).read()).sessions).toEqual([]);
  });

  it('a listing that failed is an error, never "nothing runs"', async () => {
    await expect(setup([[]]).read()).rejects.toThrow('ps listed no processes');
    await expect(setup([LISTING], { ps: () => Promise.reject(new Error('stopped')) }).read()).rejects.toThrow('stopped');
  });

  it('when only the second question fails, the figures stay and the process is not in a session', async () => {
    let listed = 0;
    const { read } = setup([LISTING], {
      ps: async (args) => {
        if (args[0] !== '-axo') throw new Error('stopped');
        return (listed++ ? LATER : LISTING).join('\n');
      },
    });
    const r = await read();
    expect(r.sessions[0]).toMatchObject({ processes: 1 });
    expect(r.rest).toMatchObject({ processes: 1 });
    // It says that this is not the whole answer, and asks again.
    expect(r.incomplete).toBe(true);
    expect((await setup([LISTING, LATER]).read()).incomplete).toBe(false);
  });

  it('with footprints: the memory macOS moved out counts, and the heaviest is the one with the most of it', async () => {
    const S2 = '22222222-aaaa-4aaa-8aaa-000000000002';
    const rows = (busy: string) => [line(100, 1, 20, busy, 'claude'), line(200, 1, 300, '0:10.00', 'claude'), line(210, 200, 5, '0:01.00', '/bin/bash')];
    const over = { registrations: () => [registration(), registration({ pid: 200, sessionId: S2 })] };
    const top = async () => 'PID MEM\n100 40M\n200 310M\n210 9G+\n';
    const { read, calls, pass } = setup([rows('0:10.00'), rows('0:12.00')], { ...over, top });
    const reading = await read({ footprint: true });
    expect(reading.memoryIs).toBe('footprint');
    expect(reading.sessions.map((s) => s.pid)).toEqual([200, 100]);
    expect(reading.sessions[0].programs[0]).toMatchObject({ name: 'bash', rssKb: 9 * 1024 * 1024 });
    // The view's own reading stays as it was: resident sizes, by CPU, and no `top`.
    pass(5000);
    const usual = await read();
    expect(usual).toMatchObject({ memoryIs: 'resident', sessions: [{ rssKb: 305 * 1024 }, { rssKb: 20 * 1024 }] });
    expect(calls.length).toBeGreaterThan(0);
    // `top` that fails: resident sizes, and it says so.
    const without = setup([rows('0:10.00'), rows('0:12.00')], { ...over, top: () => Promise.reject(new Error('no')) });
    expect(await without.read({ footprint: true })).toMatchObject({ memoryIs: 'resident', sessions: [{ pid: 200, rssKb: 305 * 1024 }, { pid: 100 }] });
  });
});
