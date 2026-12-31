import { describe, expect, it } from 'vitest';

import { parseFootprints } from './memory-footprint';
import { LoadProcess, ownersOf } from './session-load';
import {
  countNames,
  neverStopped,
  parsePaused,
  parsePauseTable,
  PausedRecord,
  PauseProcess,
  PauseTable,
  planPause,
  reconcile,
  toContinue,
  toStop,
  withoutProcesses,
  withPaused,
} from './session-pause';

const START = 'Tue Nov 3 07:06:18 2026';
const S1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const S2 = '22222222-aaaa-4aaa-8aaa-000000000002';
const SELF = 9000;
const UID = 501;

type Row = [pid: number, ppid: number, comm: string, mb?: number, cpu?: number];
/** Two listings one second apart, so 1000 ms of CPU are one core. */
const factsOf = (rows: Row[], sessions: Record<number, string>, named: Record<number, string> = {}, oneShots: number[] = [], services: number[] = []) => {
  const table = (part: number) =>
    new Map<number, LoadProcess>(
      rows.map(([pid, ppid, comm, mb = 1, cpu = 0]) => [pid, { pid, ppid, comm, rssKb: mb * 1024, cpuMs: part * cpu * 10, start: START }]),
    );
  const now = { at: 1000, table: table(1) };
  const roots = Object.entries(sessions).map(([pid, sessionId]) => ({ pid: Number(pid), sessionId }));
  const shots = oneShots.map((pid) => ({ pid, sessionId: `shot-${pid}` }));
  return {
    before: { at: 0, table: table(0) },
    now,
    owners: ownersOf(now.table, roots, (pid) => named[pid] ?? null, shots, (pid) => (services.includes(pid) ? 'a service' : null)),
    registered: new Set([...roots, ...shots].map((r) => r.pid)),
    services: new Map(services.map((pid) => [pid, START])),
    scriptOf: (): string | null => null,
  };
};
const pids = (plan: { processes: { pid: number }[] }) => plan.processes.map((p) => p.pid);

const listed = (rows: [pid: number, ppid: number, comm: string, over?: Partial<PauseProcess>][]): PauseTable =>
  new Map(rows.map(([pid, ppid, comm, over]) => [pid, { pid, ppid, comm, uid: UID, state: 'S', start: START, ...over }]));
const planned = (...list: number[]) => new Map(list.map((pid) => [pid, START]));
const stops = (table: PauseTable, plan: Map<number, string>, registered: number[] = [100], services = new Map<number, string>()) =>
  toStop(table, plan, new Set(registered), SELF, UID, services).map((p) => p.pid);

describe('parseFootprints', () => {
  it('reads pid and size in every unit, with top’s marks', () => {
    const out = 'Processes: 871 total\nPhysMem: 31G used (4628M wired), 393M unused.\n\nPID    MEM  \n97797  17M  \n97796* 1.5G+\n12 2048K-\n13 512B\n14 N/A\n';
    expect([...parseFootprints(out)]).toEqual([[97797, 17 * 1024], [97796, 1.5 * 1024 * 1024], [12, 2048], [13, 0.5]]);
  });
});

describe('planPause', () => {
  it('takes the heavy parts below claude whole, parents first, and leaves small helpers', () => {
    const facts = factsOf(
      [[100, 50, 'claude', 900], [110, 100, '/bin/zsh', 2], [113, 110, 'vitest', 200], [112, 113, 'vitest', 150], [120, 100, 'mcp-server', 80]],
      { 100: S1 },
    );
    const plan = planPause(facts, 100, SELF);
    expect(pids(plan)).toEqual([110, 113, 112]);
    expect(plan).toMatchObject({ rssKb: 352 * 1024, small: 1 });
  });

  it('one core is enough without memory; less of both is nothing', () => {
    const at = (cpu: number) => pids(planPause(factsOf([[100, 50, 'claude'], [110, 100, 'tsc', 90, cpu]], { 100: S1 }), 100, SELF));
    expect(at(120)).toEqual([110]);
    expect(at(80)).toEqual([]);
  });

  it('never a claude, whatever it weighs: not the session, not another session below it, not a one-shot run', () => {
    const facts = factsOf(
      [
        [100, 50, 'claude', 4000, 300],
        [110, 100, '/bin/zsh'],
        [200, 110, 'claude', 4000], // another session
        [210, 200, 'vitest', 4000], // is that one's
        [120, 100, 'python3', 400],
        [300, 120, 'node', 900], // a one-shot run under a name of its own
        [310, 300, 'tsc', 700],
        [400, 100, '/Users/dev/.local/share/claude/versions/2.1.347', 4000], // one that has no registration
      ],
      { 100: S1, 200: S2 },
      {},
      [300],
    );
    // 110 and 120 go on as well: a claude runs in them. What the one-shot run started is the session's.
    expect(pids(planPause(facts, 100, SELF))).toEqual([310]);
    expect(pids(planPause(facts, 200, SELF))).toEqual([210]);
  });

  it('what has no parent any more only when its environment names the session; one name is one thing', () => {
    const orphans: Row[] = [1, 2, 3, 4].map((n) => [400 + n, 1, 'worker', 90]);
    const rows: Row[] = [[100, 50, 'claude'], ...orphans, [500, 1, 'other', 900]];
    expect(pids(planPause(factsOf(rows, { 100: S1 }), 100, SELF))).toEqual([]);
    const named = { 401: S1, 402: S1, 403: S1, 404: S1, 500: S2 };
    expect(pids(planPause(factsOf(rows, { 100: S1 }, named), 100, SELF))).toEqual([401, 402, 403, 404]);
  });

  it('a service that others connect to goes on with all it runs, wherever it stands and whoever it names', () => {
    // Started by the session: first still below it, then on its own with the session in its environment.
    for (const parent of [110, 1]) {
      const rows: Row[] = [[100, 50, 'claude'], [110, 100, '/bin/zsh', 400], [300, parent, '/opt/bin/codex', 60], [310, 300, 'node', 900], [320, 310, 'vitest', 900]];
      const facts = factsOf(rows, { 100: S1 }, { 300: S1, 310: S1, 320: S1 }, [], [300]);
      expect(pids(planPause(facts, 100, SELF)), `parent ${parent}`).toEqual([110]);
    }
  });

  it('a session inside such a service can be paused as anywhere else', () => {
    const rows: Row[] = [[300, 1, 'tmux'], [310, 300, 'zsh'], [100, 310, 'claude'], [120, 100, 'vitest', 900], [330, 300, 'node', 900]];
    expect(pids(planPause(factsOf(rows, { 100: S1 }, { 300: S1, 330: S1 }), 100, SELF))).toEqual([120]);
  });

  it('not the program that asks, nor what it runs in', () => {
    const facts = factsOf([[100, 50, 'claude'], [110, 100, '/bin/zsh', 400], [120, 110, 'tsc', 500], [SELF, 110, 'node', 400], [9001, SELF, 'ps', 400]], { 100: S1 });
    expect(pids(planPause(facts, 100, SELF))).toEqual([120]);
  });
});

describe('neverStopped', () => {
  it('a session that runs in CodeV’s own Term tab: its programs can be paused, CodeV’s children not', () => {
    const table = listed([[SELF, 1, 'CodeV'], [9100, SELF, 'CodeV Helper'], [110, SELF, '/bin/zsh'], [100, 110, 'claude'], [120, 100, 'vitest']]);
    expect([...neverStopped(table, new Set([100]), SELF, new Map())].sort((a, b) => a - b)).toEqual([100, 110, SELF, 9100]);
  });

  it('a terminal multiplexer goes on with its windows: they can be the person’s own', () => {
    const table = listed([[300, 1, 'tmux'], [310, 300, 'zsh'], [320, 310, 'vitest'], [330, 1, 'vitest']]);
    expect([...neverStopped(table, new Set(), SELF, new Map())]).toEqual([300, 310, 320]);
  });
});

describe('toStop', () => {
  const tree: Parameters<typeof listed>[0] = [[100, 50, 'claude'], [110, 100, 'zsh'], [120, 110, 'vitest'], [130, 120, 'node']];

  it('the planned ones and what was started below them meanwhile, parents first', () => {
    expect(stops(listed([...tree].reverse()), planned(110, 120))).toEqual([110, 120, 130]);
  });

  it('leaves a number that means another process now', () => {
    const table = listed([[100, 50, 'claude'], [110, 1, 'editor', { start: 'Tue Nov 3 09:00:00 2026' }], [111, 110, 'child']]);
    expect(stops(table, planned(110))).toEqual([]);
  });

  it('leaves other users’ processes, ended ones, and those that somebody else has stopped', () => {
    const table = listed([[110, 100, 'zsh'], [111, 110, 'sudo', { uid: 0 }], [112, 110, 'vim', { state: 'T' }], [113, 110, 'gone', { state: 'Z' }], [114, 110, 'tsc']]);
    expect(stops(table, planned(110, 111, 112, 113, 114))).toEqual([110, 114]);
  });

  it('a claude without a registration is known by its name and by its versioned path', () => {
    for (const comm of ['claude', 'claude bg-pty-host', '/Users/dev/.local/bin/claude', '/Users/dev/.local/share/claude/versions/2.1.347']) {
      expect(stops(listed([[110, 100, 'zsh'], [120, 110, 'vitest'], [200, 110, comm], [210, 200, 'node']]), planned(110, 120)), comm).toEqual([120]);
    }
  });

  it('a service below a planned one goes on, with what it runs; the same number as another process does not', () => {
    const table = listed([[110, 100, 'zsh'], [300, 110, '/opt/bin/codex'], [310, 300, 'node'], [320, 110, 'tsc']]);
    expect(stops(table, planned(110, 320), [100], new Map([[300, START]]))).toEqual([110, 320]);
    expect(stops(table, planned(110, 320), [100], new Map([[300, 'Tue Nov 3 09:00:00 2026']]))).toEqual([110, 300, 320, 310]);
  });

  it('a session that began below them after the plan: it, its programs and what it runs in go on', () => {
    const table = listed([[110, 100, 'zsh'], [120, 110, 'vitest'], [200, 110, 'claude'], [210, 200, 'node'], [220, 210, 'node'], [230, 110, 'renamed'], [240, 230, 'node']]);
    expect(stops(table, planned(110, 120), [100, 230])).toEqual([120]);
  });
});

describe('what is remembered', () => {
  const record = (over: Partial<PausedRecord> = {}): PausedRecord => ({
    sessionId: S1,
    sessionPid: 100,
    sessionStart: START,
    pausedAt: 0,
    processes: [110, 120].map((pid) => ({ pid, start: START, name: 'vitest', at: 0 })),
    ...over,
  });
  const LATER = 10 * 60_000;

  it('drops what is gone, was replaced, or runs again', () => {
    const table = listed([[110, 100, 'vitest', { state: 'T' }], [120, 110, 'vitest', { state: 'T', start: 'later' }]]);
    expect(reconcile([record()], table, LATER)[0].processes.map((p) => p.pid)).toEqual([110]);
    expect(reconcile([record()], listed([[110, 100, 'vitest'], [120, 110, 'vitest']]), LATER)).toEqual([]);
  });

  it('keeps one that was just told to stop, or cannot stop yet', () => {
    const table = listed([[110, 100, 'vitest', { state: 'R' }], [120, 110, 'vitest', { state: 'U' }]]);
    expect(reconcile([record()], table, 5000)[0].processes).toHaveLength(2);
    expect(reconcile([record()], table, LATER)[0].processes.map((p) => p.pid)).toEqual([120]);
  });

  it('a listing says nothing about what was told to stop after it', () => {
    const later = record({ processes: [{ pid: 777, start: START, name: 'tsc', at: LATER }] });
    expect(reconcile([later], listed([]), LATER - 1)).toHaveLength(1);
    expect(reconcile([later], listed([]), LATER + 1)).toEqual([]);
  });

  it('takes out what was continued, not what was told to stop again since', () => {
    const [first, second] = record().processes;
    const again = record({ processes: [{ ...first, at: 5 }, second] });
    expect(withoutProcesses([again], [first, second])[0].processes).toEqual([{ ...first, at: 5 }]);
  });

  it('continues children before their parents, and only the same processes of this user', () => {
    const processes = [110, 120, 130, 140].map((pid) => ({ pid, start: START, name: 'x', at: 0 }));
    const T = { state: 'T' };
    const table = listed([[110, 100, 'a', T], [120, 110, 'b', T], [130, 120, 'c', T], [140, 110, 'd', { ...T, start: 'later' }]]);
    expect(toContinue(table, processes, UID).map((p) => p.pid)).toEqual([130, 120, 110]);
    expect(toContinue(table, processes, 0)).toEqual([]);
  });

  it('a second pause adds to the first and keeps its time; another process of that number is another session', () => {
    const add = record({ sessionId: S2, pausedAt: 9, processes: [120, 130].map((pid) => ({ pid, start: START, name: 'tsc', at: 9 })) });
    const [one, ...more] = withPaused([record()], add);
    expect(more).toEqual([]);
    expect(one).toMatchObject({ sessionId: S2, pausedAt: 0 });
    expect(one.processes.map((p) => p.pid)).toEqual([110, 120, 130]);
    expect(withPaused([record()], { ...add, sessionStart: 'later' })).toHaveLength(2);
  });

  it('reads a file with and without what a program ran in', () => {
    const file = (above?: unknown) => ({ version: 1, paused: [{ sessionId: S1, sessionPid: 100, sessionStart: START, pausedAt: 5, processes: [{ pid: 110, start: START, name: 'vitest', at: 5, above }] }] });
    expect(parsePaused(file([100, 50]))?.[0].processes[0].above).toEqual([100, 50]);
    expect(parsePaused(file())).toHaveLength(1);
    expect(parsePaused(file('100'))).toBeNull();
  });

  it('refuses a file it does not understand whole', () => {
    expect(parsePaused({ version: 1, paused: [record()] })).toHaveLength(1);
    expect(parsePaused({ paused: [record(), { sessionId: S2 }] })).toBeNull();
    expect(parsePaused({})).toBeNull();
    expect(parsePaused(null)).toBeNull();
  });
});

it('parsePauseTable reads user, state and start', () => {
  const table = parsePauseTable('  110   100   501 T+   Tue Nov  3 07:06:18 2026     /bin/zsh -l\nnonsense\n');
  expect(table.get(110)).toEqual({ pid: 110, ppid: 100, uid: 501, state: 'T+', start: START, comm: '/bin/zsh -l' });
  expect(table.size).toBe(1);
});

it('countNames', () => {
  expect(countNames(['tsc', 'vitest', 'vitest', 'zsh', 'a', 'b'])).toBe('vitest ×2, tsc, zsh and 2 more kinds');
});
