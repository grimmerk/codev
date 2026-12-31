import { describe, expect, it } from 'vitest';

import type { TreeLoad } from '../cli/session-load';
import type { PausedLook, PausedRecord } from '../cli/session-pause';
import { isTight, MEMORY, MemoryNow, memoryUsers, minutes, pausedLine, reminderText, roughSize, shouldRemind, userText, warningText, WATCH_START, watchStep, WatchState } from './memory';

const GB = 1024 * 1024;
const PHYSICAL = 32 * 1024;
const at = (share: number, level = 2): MemoryNow => ({ swapUsedMb: PHYSICAL * share, level, physicalMb: PHYSICAL });
/** The warnings of a row of looks, 30 s apart. */
const warnings = (looks: MemoryNow[], everyMs = 30_000): number[] => {
  let state: WatchState = WATCH_START;
  return looks.map((m, i) => {
    const step = watchStep(state, m, i * everyMs);
    state = step.state;
    return step.warn;
  });
};

describe('watchStep', () => {
  it('warns once at the first limit and once more, stronger, at the second', () => {
    expect(warnings([at(0.35), at(0.41), at(0.5), at(0.61), at(0.7), at(0.45), at(0.65)])).toEqual([0, 1, 0, 2, 0, 0, 0]);
    expect(warnings([at(0.7), at(0.7)])).toEqual([2, 0]);
  });

  it('is armed again only after swap fell below the lower limit', () => {
    expect(warnings([at(0.45), at(0.35), at(0.45), at(0.29), at(0.45)])).toEqual([1, 0, 0, 0, 1]);
  });

  it('swap alone does not warn while macOS says that there is room, nor does its warning level alone', () => {
    expect(warnings([at(0.8, 1), at(0.1, 2), at(0.39, 2)])).toEqual([0, 0, 0]);
  });

  it('the critical level warns at any swap, and going up and down at little swap does not repeat it', () => {
    expect(warnings([at(0.05, 4), at(0.05, 2), at(0.05, 4), at(0.05, 1), at(0.05, 4)])).toEqual([2, 0, 0, 0, 0]);
    expect(warnings([at(0.05, 4), at(0.05, 2), at(0.05, 4)], MEMORY.quietAfterCriticalMs)).toEqual([2, 0, 2]);
  });

  it('looks more often while the next warning is near, and not once both are given', () => {
    const next = (m: MemoryNow, state = WATCH_START) => watchStep(state, m, 0).nextInMs;
    expect([next(at(0.1)), next(at(0.35)), next(at(0.45)), next(at(0.7))]).toEqual([MEMORY.everyMs, MEMORY.everyMsNear, MEMORY.everyMsNear, MEMORY.everyMs]);
  });
});

it('the line above the rows stays until swap is below the lower limit', () => {
  expect(isTight(false, at(0.35))).toBe(false);
  expect(isTight(true, at(0.35))).toBe(true);
  expect(isTight(true, at(0.45, 1))).toBe(true);
  expect(isTight(true, at(0.2))).toBe(false);
});

describe('shouldRemind', () => {
  const MIN = 60_000;
  const looked = (m: MemoryNow, since: number) => watchStep(WATCH_START, m, since).state;
  it('after some minutes with room, counted from the pause; once for each pause', () => {
    const state = looked(at(0.1), 0);
    const paused = [{ pausedAt: 10 * MIN }];
    expect(shouldRemind(state, paused, 0, 14 * MIN)).toBe(false);
    expect(shouldRemind(state, paused, 0, 15 * MIN)).toBe(true);
    expect(shouldRemind(state, paused, 10 * MIN, 30 * MIN)).toBe(false);
    expect(shouldRemind(state, [], 0, 30 * MIN)).toBe(false);
  });
  it('what is paused stays swapped out: room is also when macOS says so', () => {
    expect(looked(at(0.6, 1), 5).fineSince).toBe(5);
    expect(looked(at(0.6, 2), 5).fineSince).toBeNull();
    expect(looked(at(0.1, 4), 5).fineSince).toBeNull();
  });
});

const tree = (gb: number, ...programs: [name: string, processes: number, gb: number][]): TreeLoad => ({
  cpu: 0,
  rssKb: gb * GB,
  processes: programs.reduce((n, p) => n + p[1], 0),
  programs: programs.map(([name, processes, g]) => ({ name, processes, cpu: 0, rssKb: g * GB })),
});
const session = (pid: number, t: TreeLoad) => ({ ...t, pid, sessionId: `id-${pid}`, own: { cpu: 0, rssKb: GB }, adopted: 0 });
const tests = session(1, tree(19, ['vitest', 40, 14], ['tsc', 6, 4], ['claude', 1, 0.9], ['zsh', 16, 0.1]));
const build = session(2, tree(5, ['node', 8, 5]));
const small = session(3, tree(0.4, ['claude', 1, 0.4]));
const titleOf = (id: string) => ({ 'id-1': 'api tests', 'id-2': 'web build' })[id] ?? id;
const rest = tree(9, ['Some Browser', 30, 6], ['Some Editor', 4, 3]);

describe('memoryUsers', () => {
  const say = (r: Parameters<typeof memoryUsers>[0]) => memoryUsers(r).map((u) => userText(u, titleOf, 'footprint'));

  it('the heaviest session, and the next one when it matters too', () => {
    expect(say({ sessions: [tests, build, small], leftBehind: [], rest })).toEqual([
      '“api tests” uses 19 GB in 63 programs (vitest ×40, tsc ×6)',
      '“web build” uses 5 GB in 8 programs (node ×8)',
    ]);
    expect(say({ sessions: [tests, small], leftBehind: [], rest })).toHaveLength(1);
  });

  it('an app, when it uses more than any session', () => {
    expect(say({ sessions: [build], leftBehind: [], rest })).toEqual(['Some Browser uses 6 GB in 30 programs', '“web build” uses 5 GB in 8 programs (node ×8)']);
    expect(say({ sessions: [small], leftBehind: [], rest })).toEqual(['Some Browser uses 6 GB in 30 programs']);
  });

  it('what a closed session left counts like one', () => {
    const left = { ...tree(8, ['A Server', 3, 8]), sessionId: 'id-2', pids: [7, 8, 9] };
    expect(say({ sessions: [small], leftBehind: [left], rest })).toEqual(['“web build”, which does not run now, left 3 programs with 8 GB (A Server ×3)']);
  });
});

describe('texts', () => {
  it('a warning names the culprit and says what a click does', () => {
    const [user] = memoryUsers({ sessions: [tests], leftBehind: [], rest });
    const text = warningText(1, at(0.41), [{ ...user, pausable: { programs: 40, rssKb: 18 * GB } }], titleOf, 'resident');
    expect(text.title).toBe('Memory is nearly full: 13 GB swapped out');
    expect(text.body).toBe('“api tests” uses at least 19 GB in 63 programs (vitest ×40, tsc ×6). Click to see it, and to pause its programs');
    expect(warningText(2, at(0.65), [user], titleOf, 'footprint').title).toContain('can freeze');
    expect(warningText(2, at(0.65), [user], titleOf, 'footprint').body).not.toContain('pause');
    expect(warningText(1, at(0.41), null, titleOf, 'footprint').body).toContain('could not be measured');
    expect(warningText(1, at(0.41), memoryUsers({ sessions: [], leftBehind: [], rest }), titleOf, 'footprint').body).toMatch(/^Not a session: Some Browser uses 6 GB/);
  });

  it('of what runs in a shared service it says where, and that it cannot be paused; not that it is no session’s', () => {
    const programs = [{ name: 'vitest', within: 'tmux', processes: 41, cpu: 0, rssKb: 19 * GB }];
    const users = memoryUsers({ sessions: [small], leftBehind: [], rest: { ...tree(20), programs } });
    for (const incomplete of [false, true]) {
      const { body } = warningText(1, at(0.41), users, titleOf, 'footprint', incomplete);
      expect(body).toMatch(/^In tmux: vitest uses 19 GB in 41 programs, and cannot be paused from here\. /);
      expect(body).not.toContain('Not a session');
    }
  });

  it('does not call an app "not a session" when that could not be found out', () => {
    const users = memoryUsers({ sessions: [], leftBehind: [], rest });
    const { body } = warningText(1, at(0.41), users, titleOf, 'footprint', true);
    expect(body).not.toContain('Not a session');
    expect(body).toContain('Some Browser uses 6 GB in 30 programs. Which session some programs belong to could not be found out');
  });

  it('what is paused, and what will stop only later', () => {
    const processes = [5, 6, 7].map((pid) => ({ pid, start: '', name: 'tsc', at: 0 }));
    const look = (stopping: number): PausedLook => ({ sessionId: 'id-1', sessionNow: 'id-1', sessionPid: 1, sessionStart: '', pausedAt: 0, processes, stopping, queueWaits: null });
    expect(pausedLine(look(0), titleOf)).toEqual({ since: 'Paused for', what: '3 programs of “api tests”' });
    expect(pausedLine(look(1), titleOf).what).toBe('2 programs of “api tests”; 1 program will stop as soon as the system lets it');
    expect(pausedLine(look(3), titleOf)).toEqual({ since: null, what: '“api tests”: 3 programs will stop as soon as the system lets them' });
  });

  it('what is paused while it has the turn in the queue says who waits for it', () => {
    const processes = [{ pid: 5, start: '', name: 'tsc', at: 0 }];
    const look = (queueWaits: number | null): PausedLook => ({ sessionId: 'id-1', sessionNow: 'id-1', sessionPid: 1, sessionStart: '', pausedAt: 0, processes, stopping: 0, queueWaits });
    expect([null, 0, 1, 3].map((n) => pausedLine(look(n), titleOf).what)).toEqual([
      '1 program of “api tests”',
      '1 program of “api tests”; it keeps its turn in codev queue, where every other job has to wait meanwhile',
      '1 program of “api tests”; it keeps its turn in codev queue, where 1 job waits meanwhile',
      '1 program of “api tests”; it keeps its turn in codev queue, where 3 jobs wait meanwhile',
    ]);
  });

  it('a reminder says what is paused and since when', () => {
    const record: PausedRecord = { sessionId: 'id-1', sessionPid: 1, sessionStart: '', pausedAt: 0, processes: [{ pid: 5, start: '', name: 'tsc', at: 0 }] };
    expect(reminderText([record], titleOf, 12 * 60_000).body).toBe('1 program of “api tests”, for 12 min. Click to continue them.');
  });

  it('sizes and times to read', () => {
    expect([18.7 * GB, 4.23 * GB, 5 * GB, 800 * 1024].map(roughSize)).toEqual(['19 GB', '4.2 GB', '5 GB', '800 MB']);
    expect([10_000, 12 * 60_000, 180 * 60_000].map(minutes)).toEqual(['less than a minute', '12 min', '3 h']);
  });
});
