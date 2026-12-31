import { describe, expect, it, vi } from 'vitest';

import type { LoadReading } from './session-load-read';
import type { PausedLook, PausedRecord } from './session-pause';
import { PauseCliDeps, runPauseCli } from './session-pause-cli';
import type { Pauser } from './session-pause-run';

const S1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const S2 = '22222222-aaaa-4aaa-8aaa-000000000002';
const START = 'Tue Nov 3 07:06:18 2026';
const process_ = (pid: number, name: string) => ({ pid, start: START, name, at: 0 });
const record = (sessionId: string, sessionPid: number): PausedLook => ({ sessionId, sessionPid, sessionStart: START, sessionNow: sessionId, stopping: 0, queueWaits: null, pausedAt: 0, processes: [process_(sessionPid + 1, 'vitest'), process_(sessionPid + 2, 'vitest')] });
const reading = (ids: Record<number, string>, incomplete = false) =>
  ({
    memoryIs: 'footprint',
    incomplete,
    sessions: Object.entries(ids).map(([pid, sessionId]) => ({ pid: Number(pid), sessionId })),
    facts: { now: { table: new Map(Object.keys(ids).map((pid) => [Number(pid), { start: START }])) } },
  }) as unknown as LoadReading;

const run = async (command: 'pause' | 'unpause', args: string[], over: { heavy?: boolean; incomplete?: boolean; stopping?: boolean; running?: Record<number, string>; titles?: Record<string, string> } = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const heavy = over.heavy ?? true;
  const plan = { processes: heavy ? [process_(110, 'vitest'), process_(111, 'tsc')] : [], rssKb: heavy ? 2 * 1024 * 1024 : 0, cpu: 0, small: 3 };
  const records = [record(S1, 100), record(S2, 200)];
  const pauser = {
    plan: vi.fn(() => plan),
    pause: vi.fn(async () => (over.stopping ? { plan, stopped: [], stopping: plan.processes } : { plan, stopped: plan.processes, stopping: [] })),
    paused: vi.fn(async () => records),
    unpause: vi.fn(async (chosen: PausedRecord[]) => ({ continued: chosen.flatMap((r) => r.processes), stillStopped: 0 })),
  };
  const titles = over.titles ?? { [S1]: 'api tests', [S2]: 'web build' };
  const deps: PauseCliDeps = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    accounts: () => [],
    resolve: (q) => Object.entries(titles).filter(([id, t]) => t === q || id === q).map(([sessionId, title]) => ({ sessionId, title, account: 'main' })),
    read: async () => reading(over.running ?? { 100: S1, 200: S2 }, over.incomplete),
    pauser: pauser as unknown as Pauser,
    now: () => 12 * 60_000,
  };
  const code = await runPauseCli(command, args, deps);
  return { code, out: out.join('\n'), err: err.join('\n'), pauser };
};

describe('codev session pause', () => {
  it('pauses the one session that the title means', async () => {
    const r = await run('pause', ['api', 'tests']);
    expect(r.code).toBe(0);
    expect(r.pauser.pause).toHaveBeenCalledTimes(1);
    expect(r.pauser.pause).toHaveBeenCalledWith(expect.anything(), { pid: 100, start: START, sessionId: S1 });
    expect(JSON.parse(r.out)).toMatchObject({ dryRun: false, memoryIs: 'footprint', sessions: [{ title: 'api tests', programs: 2, memoryMb: 2048, smallGoOn: 3, pids: [110, 111] }] });
  });

  it('--dry-run stops nothing and says what it would', async () => {
    const r = await run('pause', ['api tests', '--dry-run', '--pretty']);
    expect(r.pauser.pause).not.toHaveBeenCalled();
    expect(r.out).toContain('Would pause 2 programs of “api tests” (vitest, tsc): 2.0 GB');
  });

  it('says so when nothing is heavy, when the session does not run, and when a title is not unique', async () => {
    expect((await run('pause', ['api tests', '--pretty'], { heavy: false })).out).toContain('Nothing of “api tests” is worth pausing');
    const gone = await run('pause', ['api tests'], { running: { 200: S2 } });
    expect([gone.code, gone.err]).toEqual([1, 'pause: “api tests” does not run now']);
    const twice = await run('pause', ['copy'], { titles: { [S1]: 'copy', [S2]: 'copy' } });
    expect(twice.code).toBe(1);
    expect(twice.err).toContain(S2);
    expect(twice.pauser.pause).not.toHaveBeenCalled();
  });

  it('does not say "nothing heavy" when it could not find out whose the programs are', async () => {
    const r = await run('pause', ['api tests'], { heavy: false, incomplete: true });
    expect([r.code, r.out]).toEqual([1, '']);
    expect(r.err).toContain('could not be found out');
    expect((await run('pause', ['api tests', '--pretty'], { incomplete: true })).out).toContain('Perhaps not all of them');
  });

  it('says that programs will stop when they have not yet', async () => {
    const r = await run('pause', ['api tests', '--pretty'], { stopping: true });
    expect(r.out).toContain('2 programs will stop as soon as the system lets them.');
    expect(r.out).not.toContain('worth pausing');
  });

  it('refuses options it does not know, and --all', async () => {
    for (const args of [['api tests', '--dryrun'], ['--all'], []]) {
      const r = await run('pause', args);
      expect(r.code).toBe(2);
      expect(r.pauser.pause).not.toHaveBeenCalled();
    }
  });
});

describe('codev session unpause', () => {
  it('continues one session, by its title or the first characters of its id, also when it does not run', async () => {
    for (const query of ['web build', '2222']) {
      const r = await run('unpause', [query]);
      expect(JSON.parse(r.out)).toMatchObject({ continued: 2, sessions: [{ sessionId: S2, pausedSeconds: 720, names: 'vitest ×2' }] });
    }
  });

  it('continues the records that it has checked and names', async () => {
    const r = await run('unpause', ['web build']);
    expect(r.pauser.unpause).toHaveBeenCalledWith([record(S2, 200)]);
  });

  it('--all continues everything; with --dry-run it only lists', async () => {
    expect(JSON.parse((await run('unpause', ['--all'])).out).continued).toBe(4);
    const r = await run('unpause', ['--all', '--dry-run', '--pretty']);
    expect(r.pauser.unpause).not.toHaveBeenCalled();
    expect(r.out.split('\n')).toHaveLength(2);
    expect(r.out).toContain('Would continue 2 programs of “api tests” (vitest ×2), paused for 12 min');
  });

  it('refuses to guess between a session and --all', async () => {
    for (const args of [[], ['web build', '--all']]) expect((await run('unpause', args)).code).toBe(2);
  });
});
