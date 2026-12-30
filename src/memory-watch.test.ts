import { describe, expect, it, vi } from 'vitest';

import type { PausedRecord } from './cli/session-pause';
import { createMemoryWatch, MemoryWatchDeps } from './memory-watch';
import { MEMORY, MemoryNow } from './session-load/memory';

const PHYSICAL = 32 * 1024;
const at = (share: number, level = 2): MemoryNow => ({ swapUsedMb: PHYSICAL * share, level, physicalMb: PHYSICAL });
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const setup = (over: Partial<MemoryWatchDeps> = {}) => {
  let now = 1_000_000;
  let memory: MemoryNow | null = at(0.1);
  let paused: PausedRecord[] = [];
  const timers = new Map<number, { run: () => void; ms: number }>();
  let ids = 0;
  const said: string[] = [];
  const deps: MemoryWatchDeps = {
    memory: vi.fn(async () => memory),
    warning: vi.fn(async (stage) => ({ title: `warning ${stage}`, body: '' })),
    recorded: () => paused,
    paused: vi.fn(async () => paused),
    titles: async () => new Map([['id-1', 'api tests']]),
    notify: (t) => said.push(`${t.title}${t.body}`),
    now: () => now,
    setTimer: (run, ms) => {
      timers.set(++ids, { run, ms });
      return ids;
    },
    clearTimer: (id) => timers.delete(id as number),
    ...over,
  };
  const watch = createMemoryWatch(deps);
  /** Runs the one timer that waits. */
  const pass = async () => {
    const [[id, t]] = [...timers];
    timers.delete(id);
    now += t.ms;
    t.run();
    await flush();
  };
  return {
    watch, deps, timers, said, pass,
    set: (m: MemoryNow | null) => { memory = m; },
    pause: (list: PausedRecord[]) => { paused = list; },
    now: () => now,
  };
};

describe('createMemoryWatch', () => {
  it('measures who it is only when there is something to say', async () => {
    const w = setup();
    w.watch.start();
    await flush();
    await w.pass();
    expect(w.deps.warning).not.toHaveBeenCalled();
    w.set(at(0.45));
    await w.pass();
    await w.pass();
    expect(w.said).toEqual(['warning 1']);
    expect(w.deps.warning).toHaveBeenCalledTimes(1);
  });

  it('stopped, it has no timer, and what it was still measuring is not said', async () => {
    let answer: (t: { title: string; body: string }) => void = () => undefined;
    const w = setup({ warning: () => new Promise((r) => { answer = r; }) });
    w.set(at(0.45));
    w.watch.start();
    await flush();
    w.watch.stop();
    answer({ title: 'late', body: '' });
    await flush();
    expect(w.said).toEqual([]);
    expect(w.timers.size).toBe(0);
  });

  it('started twice there is still one timer', async () => {
    const w = setup();
    w.watch.start();
    w.watch.start();
    await flush();
    w.watch.start();
    await flush();
    expect(w.timers.size).toBe(1);
  });

  it('a look that fails is not the end', async () => {
    const w = setup({ memory: vi.fn().mockRejectedValueOnce(new Error('no sysctl')).mockResolvedValue(at(0.5)) });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    w.watch.start();
    await flush();
    await w.pass();
    expect(w.said).toEqual(['warning 1']);
    log.mockRestore();
  });

  it('reminds once of what is still paused, and asks ps only then', async () => {
    const w = setup();
    w.pause([{ sessionId: 'id-1', sessionPid: 1, sessionStart: '', pausedAt: w.now(), processes: [{ pid: 5, start: '', name: 'tsc', at: 0 }] }]);
    w.watch.start();
    await flush();
    const looks = MEMORY.fineForMs / MEMORY.everyMs;
    for (let i = 0; i < looks - 1; i++) await w.pass();
    expect(w.deps.paused).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i++) await w.pass();
    expect(w.said).toHaveLength(1);
    expect(w.said[0]).toContain('1 program of “api tests”, for 5 min');
    expect(w.deps.paused).toHaveBeenCalledTimes(1);
  });
});
