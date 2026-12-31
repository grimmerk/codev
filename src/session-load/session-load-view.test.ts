import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LoadReport, SessionTreeLoad } from '../cli/session-load';
import { elementsOf, textOf } from '../switcher/test-elements';
import { renderHook } from '../test-utils/render-hook';
import { LoadHeader } from './LoadHeader';
import { LoadAnswer, mainProgram, nextReadIn, orderRows, READ_EVERY_MS, restTip, rowTip, worthTelling } from './load-view';
import { RowLoad } from './RowLoad';
import { LOAD_ORDER_KEY, SessionLoadState, useSessionLoad } from './use-session-load';

const MB = 1024;
const session = (pid: number, cpu: number, over: Partial<SessionTreeLoad> = {}): SessionTreeLoad => ({
  pid,
  sessionId: `id-${pid}`,
  cpu,
  rssKb: 2900 * MB,
  processes: 9,
  adopted: 0,
  own: { cpu: 3, rssKb: 300 * MB },
  programs: [
    { name: 'vitest', processes: 8, cpu: cpu - 3, rssKb: 2600 * MB },
    { name: 'claude', processes: 1, cpu: 3, rssKb: 300 * MB },
    { name: 'zsh', processes: 1, cpu: 0, rssKb: 2 * MB },
  ],
  ...over,
});
const report = (over: Partial<LoadReport> = {}): LoadReport => ({
  seconds: 5,
  newPerSecond: 40,
  incomplete: false,
  sessions: [session(10, 243), session(20, 12)],
  leftBehind: [],
  rest: { cpu: 80, rssKb: 9000 * MB, processes: 600, programs: [{ name: 'WindowServer', processes: 1, cpu: 60, rssKb: 90 * MB }] },
  ...over,
});
const answer = (r: LoadReport = report(), busyMs = 300): LoadAnswer => ({ ok: true, report: r, busyMs, loadAverage: 41.3, cores: 10, memory: null });

describe('words and order', () => {
  it('the tooltip names what a session runs, without what weighs nothing', () => {
    expect(rowTip(session(10, 243)).split('\n')).toEqual([
      'This session and all it started: 9 processes. 100% is one core.',
      'vitest ×8: 240%, 2.5 GB',
      'claude itself: 3%, 300 MB (pid 10)',
    ]);
    expect(rowTip(session(10, 243, { adopted: 2 }))).toContain('2 of them no longer hang on the session');
  });

  it('the program that makes it heavy, unless that is claude itself', () => {
    expect(mainProgram(session(10, 243))).toBe('vitest ×8');
    expect(mainProgram(session(10, 5, { programs: [{ name: 'claude', processes: 1, cpu: 5, rssKb: 1 }] }))).toBeNull();
  });

  it('a slow Mac is asked less often', () => {
    expect(nextReadIn(200)).toBe(READ_EVERY_MS);
    expect(nextReadIn(2000)).toBe(14_000);
    expect(nextReadIn(60_000)).toBe(30_000);
  });

  it('rows by the pids given; a row that is not among them keeps its place behind', () => {
    const rows = [{ id: 'a', pid: 1 }, { id: 'none' }, { id: 'b', pid: 2 }, { id: 'new', pid: 9 }] as { id: string; pid?: number }[];
    expect(orderRows(rows, [2, 1], (r) => r.pid).map((r) => r.id)).toEqual(['b', 'a', 'none', 'new']);
    expect(orderRows(rows, null, (r) => r.pid)).toBe(rows);
  });

  it('the tooltip of the rest does not say that no session started what runs in a shared service', () => {
    const vitest = { name: 'vitest', processes: 41, cpu: 300, rssKb: 900 * MB };
    const tip = (programs: object[]) => restTip(report({ rest: { cpu: 300, rssKb: 900 * MB, processes: 41, programs: programs as never } }));
    expect(tip([{ ...vitest, within: 'tmux' }])).toBe(
      [
        'Processes of no session, as far as can be told',
        'A session can have started what runs in tmux: nothing tells it from what others run there, so it cannot be paused from here',
        'vitest ×41 in tmux: 300%, 900 MB',
      ].join('\n'),
    );
    expect(tip([vitest])).toBe('Processes of no session, as far as can be told\nvitest ×41: 300%, 900 MB');
  });

  it('small helpers of closed sessions are not worth a line', () => {
    const left = (cpu: number, mb: number) => ({ cpu, rssKb: mb * MB, processes: 1, programs: [], sessionId: 'x', pids: [1] });
    expect(worthTelling(report({ leftBehind: [left(0, 1), left(0, 160), left(9, 1)] }))).toHaveLength(2);
    // Told once, it stays: a line that comes and goes moves the rows.
    expect(worthTelling(report({ leftBehind: [left(0, 1)] }), new Set(['x']))).toHaveLength(1);
  });
});

describe('RowLoad', () => {
  it('CPU, memory, uptime; a colour from one whole core on', () => {
    const at = (cpu: number) => RowLoad({ load: session(10, cpu), uptime: '3h', style: {} });
    expect(textOf(at(243))).toBe('243% · 2.8 GB · 3h');
    const colour = (cpu: number) => elementsOf(at(cpu))[1].props.style;
    expect(colour(243)).toBeDefined();
    expect(colour(99)).toBeUndefined();
  });
});

describe('LoadHeader', () => {
  const state = (over: Partial<SessionLoadState> = {}): SessionLoadState => ({
    looking: true, reading: answer() as SessionLoadState['reading'], error: null, byPid: null, leftBehind: [], newPrograms: null,
    heaviestFirst: false, order: null, setHeaviestFirst: vi.fn(), sortNow: vi.fn(), ...over,
  });
  const header = (over: Partial<SessionLoadState> = {}, onShow = vi.fn()) =>
    LoadHeader({ load: state(over), memory: undefined as never, titleOf: (id) => `title of ${id}`, onShow });
  /** The buttons are components: their text is in their children. */
  const button = (node: ReturnType<typeof header>, text: string) => elementsOf(node).find((e) => e.props.onClick && textOf(e.props.children) === text);

  it('the sums, the heaviest session by name and what it runs; a click goes to its row', () => {
    const onShow = vi.fn();
    const node = header({}, onShow);
    expect(textOf(node)).toContain('Sessions 255% · 5.7 GB');
    expect(textOf(node)).toContain('everything else 80%');
    expect(textOf(node)).toContain('load 41 on 10 cores');
    expect(textOf(node)).toContain('243%, vitest ×8');
    button(node, 'title of id-10')?.props.onClick();
    expect(onShow).toHaveBeenCalledWith(10);
  });

  it('many new programs have a line of their own; the usual few have none', () => {
    const say = (newPrograms: number | null) => textOf(header({ newPrograms }));
    expect(say(153)).toContain('about 150 new programs a second: their starts alone');
    expect(say(92)).toContain('about 90 new programs a second');
    expect(say(92)).not.toContain('slow the Mac');
    expect(say(null)).not.toContain('new programs');
  });

  it('names nobody while no session uses a whole core', () => {
    const node = header({ reading: answer(report({ sessions: [session(10, 40)] })) as SessionLoadState['reading'] });
    expect(textOf(node)).not.toContain('most:');
  });

  it('what a closed session left, with its pids', () => {
    const leftBehind = [{ cpu: 0, rssKb: 160 * MB, processes: 10, programs: [{ name: 'A Browser', processes: 10, cpu: 0, rssKb: 160 * MB }], sessionId: 'gone', pids: [7, 8] }];
    const node = header({ leftBehind });
    expect(textOf(node)).toContain('A Browser and 9 more · 0% · 160 MB · started by “title of gone”, which does not run now');
    expect(elementsOf(node).some((e) => String(e.props['data-tip']).includes('pid 7 8'))).toBe(true);
  });

  it('a failure is said, and that older figures are older', () => {
    expect(textOf(header({ error: 'ps was stopped' }))).toContain('Could not measure: ps was stopped. The figures are from the last time.');
    const none = textOf(header({ error: 'ps was stopped', reading: null }));
    expect(none).toContain('Could not measure: ps was stopped.');
    expect(none).not.toMatch(/Measuring|figures/);
  });
});

describe('useSessionLoad', () => {
  let hidden = false;
  let listeners: (() => void)[] = [];
  const store = new Map<string, string>();
  const read = vi.fn(async () => answer());
  const seen = async (h: { run: (f: () => void) => Promise<void> }, on: boolean) => {
    hidden = !on;
    await h.run(() => listeners.forEach((l) => l()));
  };
  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    listeners = [];
    store.clear();
    read.mockReset().mockImplementation(async () => answer());
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
    vi.stubGlobal('document', {
      get hidden() { return hidden; },
      addEventListener: (_: string, l: () => void) => listeners.push(l),
      removeEventListener: (_: string, l: () => void) => { listeners = listeners.filter((x) => x !== l); },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mount = (looking: boolean) => renderHook((p: { looking: boolean }) => useSessionLoad(read, p.looking), { looking });

  it('reads nothing while something lies over the list, and goes on afterwards', async () => {
    let covered = false;
    const h = await renderHook(() => useSessionLoad(read, true, () => covered), {});
    await h.run(() => vi.advanceTimersByTimeAsync(0));
    expect(read).toHaveBeenCalledTimes(1);
    covered = true;
    await h.run(() => vi.advanceTimersByTimeAsync(60_000));
    expect(read).toHaveBeenCalledTimes(1);
    expect(h.current.byPid?.get(10)?.cpu).toBe(243);
    covered = false;
    await h.run(() => vi.advanceTimersByTimeAsync(READ_EVERY_MS));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('reads nothing until somebody looks, then again every few seconds, and stops when they leave', async () => {
    const h = await mount(false);
    await h.run(() => vi.advanceTimersByTimeAsync(60_000));
    expect(read).not.toHaveBeenCalled();
    await h.rerender({ looking: true });
    await h.run(() => vi.advanceTimersByTimeAsync(0));
    expect(read).toHaveBeenCalledTimes(1);
    expect(h.current.byPid?.get(10)?.cpu).toBe(243);
    await h.run(() => vi.advanceTimersByTimeAsync(READ_EVERY_MS));
    expect(read).toHaveBeenCalledTimes(2);
    await h.rerender({ looking: false });
    await h.run(() => vi.advanceTimersByTimeAsync(60_000));
    expect(read).toHaveBeenCalledTimes(2);
    expect(h.current.byPid).toBeNull();
    expect(listeners).toEqual([]);
  });

  it('a hidden window reads nothing; one that comes back reads at once', async () => {
    const h = await mount(true);
    await h.run(() => vi.advanceTimersByTimeAsync(0));
    hidden = true;
    await h.run(() => vi.advanceTimersByTimeAsync(60_000));
    expect(read).toHaveBeenCalledTimes(1);
    await seen(h, true);
    await h.run(() => vi.advanceTimersByTimeAsync(0));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('heaviest first: the order stays while the figures change, until it is asked for again', async () => {
    const h = await mount(true);
    await h.run(() => vi.advanceTimersByTimeAsync(0));
    expect(h.current.order).toBeNull();
    await h.run(() => h.current.setHeaviestFirst(true));
    expect(h.current.order).toEqual([10, 20]);
    expect(store.get(LOAD_ORDER_KEY)).toBe('1');
    read.mockImplementation(async () => answer(report({ sessions: [session(20, 300), session(10, 5)] })));
    await h.run(() => vi.advanceTimersByTimeAsync(READ_EVERY_MS));
    expect(h.current.byPid?.get(20)?.cpu).toBe(300);
    expect(h.current.order).toEqual([10, 20]);
    await h.run(() => h.current.sortNow());
    expect(h.current.order).toEqual([20, 10]);
    await h.run(() => h.current.setHeaviestFirst(false));
    expect(h.current.order).toBeNull();
  });

  it('with the order remembered, the first figures sort, and those after the window comes back', async () => {
    store.set(LOAD_ORDER_KEY, '1');
    const h = await mount(true);
    await h.run(() => vi.advanceTimersByTimeAsync(0));
    expect(h.current.order).toEqual([10, 20]);
    read.mockImplementation(async () => answer(report({ sessions: [session(20, 300), session(10, 5)] })));
    await h.run(() => vi.advanceTimersByTimeAsync(READ_EVERY_MS));
    expect(h.current.order).toEqual([10, 20]);
    await seen(h, false);
    await seen(h, true);
    await h.run(() => vi.advanceTimersByTimeAsync(0));
    expect(h.current.order).toEqual([20, 10]);
  });

  it('new programs are told once there were many, and then stay on screen', async () => {
    const h = await mount(true);
    const next = async (newPerSecond: number) => {
      read.mockImplementation(async () => answer(report({ newPerSecond })));
      await h.run(() => vi.advanceTimersByTimeAsync(READ_EVERY_MS));
      return h.current.newPrograms;
    };
    // A busy Mac has around a hundred without any trouble.
    expect([await next(149), await next(150), await next(60)]).toEqual([null, 150, 60]);
  });

  it('where ps takes long, it waits longer', async () => {
    read.mockImplementation(async () => answer(report(), 2000));
    const h = await mount(true);
    await h.run(() => vi.advanceTimersByTimeAsync(13_000));
    expect(read).toHaveBeenCalledTimes(1);
    await h.run(() => vi.advanceTimersByTimeAsync(1500));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('what closed sessions left stays on screen once it was there', async () => {
    const left = (cpu: number) => [{ cpu, rssKb: 1, processes: 1, programs: [{ name: 'server', processes: 1, cpu, rssKb: 1 }], sessionId: 'gone', pids: [7] }];
    read.mockImplementation(async () => answer(report({ leftBehind: left(9) })));
    const h = await mount(true);
    await h.run(() => vi.advanceTimersByTimeAsync(0));
    read.mockImplementation(async () => answer(report({ leftBehind: left(0) })));
    await h.run(() => vi.advanceTimersByTimeAsync(READ_EVERY_MS));
    expect(h.current.leftBehind).toHaveLength(1);
  });

  it('a failed reading keeps the last figures and says so; the next good one clears it', async () => {
    const h = await mount(true);
    await h.run(() => vi.advanceTimersByTimeAsync(0));
    read.mockImplementationOnce(async () => ({ ok: false, message: 'ps was stopped' }));
    await h.run(() => vi.advanceTimersByTimeAsync(READ_EVERY_MS));
    expect(h.current.error).toBe('ps was stopped');
    expect(h.current.byPid?.size).toBe(2);
    await h.run(() => vi.advanceTimersByTimeAsync(2 * READ_EVERY_MS));
    expect(h.current.error).toBeNull();
  });
});
