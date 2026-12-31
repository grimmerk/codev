import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PausedLook } from '../cli/session-pause';
import { elementsOf, textOf } from '../switcher/test-elements';
import { renderHook } from '../test-utils/render-hook';
import type { MemoryNow, MemoryUser } from './memory';
import { PausedLines, TightLine } from './MemoryLines';
import { pauseMenuItems } from './pause-menu';
import { LOOK_AGAIN_MS, LOOK_SOON_MS, MemoryApi, MemoryState, useMemory, UsersAnswer } from './use-memory';

const GB = 1024 * 1024;
const at = (share: number, level = 2): MemoryNow => ({ swapUsedMb: 32 * 1024 * share, level, physicalMb: 32 * 1024 });
const record = (over: Partial<PausedLook> = {}): PausedLook => ({
  sessionId: 'id-1', sessionNow: 'id-1', stopping: 0, queueWaits: null, sessionPid: 100, sessionStart: 's', pausedAt: 0,
  processes: [5, 6].map((pid) => ({ pid, start: '', name: 'vitest', at: 0 })), ...over,
});
const user: MemoryUser = { kind: 'session', sessionId: 'id-1', pid: 100, rssKb: 19 * GB, processes: 63, programs: [], pausable: { programs: 40, rssKb: 18 * GB } };
const titleOf = (id: string) => (id === 'id-1' ? 'api tests' : id);
const users: UsersAnswer = { ok: true, users: [user], memoryIs: 'footprint', incomplete: false };

describe('useMemory', () => {
  let visible: Set<() => void>;
  let hidden = false;
  beforeEach(() => {
    vi.useFakeTimers();
    visible = new Set();
    hidden = false;
    vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('document', {
      get hidden() { return hidden; },
      addEventListener: (_t: string, f: () => void) => visible.add(f),
      removeEventListener: (_t: string, f: () => void) => visible.delete(f),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const setup = async (over: Partial<MemoryApi> = {}, first: { onSessionsTab?: boolean; memory?: MemoryNow | null } = {}) => {
    let changed: () => void = () => undefined;
    let warned: () => void = () => undefined;
    const api = {
      users: vi.fn(async () => users),
      paused: vi.fn(async () => ({ ok: true as const, paused: [] as PausedLook[] })),
      pause: vi.fn(async () => ({ ok: true as const, programs: 40, names: 'vitest ×40' })),
      unpause: vi.fn(async () => ({ ok: true as const, programs: 40, names: 'vitest ×40' })),
      onPausedChanged: (f: () => void) => { changed = f; },
      onUsersChanged: (f: () => void) => { warned = f; },
      ...over,
    };
    const said: string[] = [];
    const ctx = (c: typeof first) => ({ onSessionsTab: true, memory: null as MemoryNow | null, titleOf, say: (m: string) => void said.push(m), ...c });
    const h = await renderHook((c: ReturnType<typeof ctx>) => useMemory(api, c), ctx(first));
    return { h, api, said, set: (c: typeof first) => h.rerender(ctx(c)), change: () => h.run(() => changed()), warn: () => h.run(() => warned()) };
  };

  it('asks who uses the memory once while it is tight, not with every reading', async () => {
    const { h, api, set } = await setup();
    expect(h.current.memory).toBeNull();
    await set({ memory: at(0.45) });
    await set({ memory: at(0.5) });
    await set({ memory: at(0.35) });
    expect(api.users).toHaveBeenCalledTimes(1);
    expect(h.current.memory).toEqual(at(0.35));
    expect(h.current.users?.users).toEqual([user]);
    await set({ memory: at(0.2) });
    expect(h.current).toMatchObject({ memory: null, users: null });
    await h.unmount();
  });

  it('a new warning names who it is now, and the button is that one’s', async () => {
    const api = { users: vi.fn(async () => users) };
    const { h, warn } = await setup(api, { memory: at(0.45) });
    expect(h.current.users?.users[0].pid).toBe(100);
    api.users.mockResolvedValue({ ...users, users: [{ ...user, sessionId: 'id-2', pid: 200 }] } as typeof users);
    await warn();
    expect(h.current.users?.users[0]).toMatchObject({ sessionId: 'id-2', pid: 200 });
    await h.unmount();
  });

  it('asks for nothing while the window is hidden or another tab is shown; coming back asks', async () => {
    const paused = vi.fn<MemoryApi['paused']>(async () => ({ ok: true, paused: [record()] }));
    const { h, set, change } = await setup({ paused }, { onSessionsTab: false });
    await change();
    expect(paused).not.toHaveBeenCalled();
    await set({ onSessionsTab: true });
    const before = paused.mock.calls.length;
    hidden = true;
    await change();
    await h.run(() => vi.advanceTimersByTime(3 * LOOK_AGAIN_MS));
    expect(paused.mock.calls.length).toBe(before);
    hidden = false;
    await h.run(() => visible.forEach((f) => f()));
    expect(paused.mock.calls.length).toBe(before + 1);
    // Main can know that it is hidden when the page does not: what was known stays.
    paused.mockResolvedValue({ ok: false, message: '', unseen: true });
    await change();
    expect(h.current).toMatchObject({ paused: [record()], problem: null });
    await h.unmount();
  });

  it('looks again soon while a program has not stopped yet, and says so', async () => {
    const paused = vi.fn<MemoryApi['paused']>(async () => ({ ok: true, paused: [record({ stopping: 1 })] }));
    const { h, said } = await setup({ paused, pause: async () => ({ ok: true, programs: 0, names: '', stopping: 1 }) });
    await h.run(() => h.current.pause(100, 'id-1'));
    expect(said).toEqual(['“api tests”: 1 program will stop as soon as the system lets it']);
    paused.mockResolvedValue({ ok: true, paused: [record()] });
    await h.run(() => vi.advanceTimersByTime(LOOK_SOON_MS));
    expect(h.current.paused[0].stopping).toBe(0);
    await h.unmount();
  });

  it('what is paused: asked when the tab is opened, when the file changes, and again while there is something', async () => {
    const paused = vi.fn(async () => ({ ok: true as const, paused: [] as PausedLook[] }));
    const { h, set, change } = await setup({ paused }, { onSessionsTab: false });
    expect(paused).toHaveBeenCalledTimes(0);
    await set({ onSessionsTab: true });
    expect(paused).toHaveBeenCalledTimes(1);
    await h.run(() => vi.advanceTimersByTime(3 * LOOK_AGAIN_MS));
    expect(paused).toHaveBeenCalledTimes(1);
    paused.mockResolvedValue({ ok: true, paused: [record()] });
    await change();
    expect(h.current.paused).toHaveLength(1);
    const before = paused.mock.calls.length;
    await h.run(() => vi.advanceTimersByTime(LOOK_AGAIN_MS));
    expect(paused.mock.calls.length).toBe(before + 1);
    await h.unmount();
  });

  it('an answer that could not be read is said, and what was known stays', async () => {
    const paused = vi.fn<MemoryApi['paused']>(async () => ({ ok: true, paused: [record()] }));
    const { h, change } = await setup({ paused });
    paused.mockResolvedValue({ ok: false, message: 'cannot understand the file' });
    await change();
    expect(h.current.problem).toBe('cannot understand the file');
    expect(h.current.paused).toHaveLength(1);
    await h.unmount();
  });

  it('says what a pause did, also when it did nothing or failed', async () => {
    const pause = vi.fn<MemoryApi['pause']>(async () => ({ ok: true, programs: 40, names: 'vitest ×40' }));
    const { h, said } = await setup({ pause });
    await h.run(() => h.current.pause(100, 'id-1'));
    pause.mockResolvedValue({ ok: true, programs: 0, names: '' });
    await h.run(() => h.current.pause(100, 'id-1'));
    pause.mockRejectedValue(new Error('gone'));
    await h.run(() => h.current.pause(100, 'id-1'));
    expect(said).toEqual([
      'Paused 40 programs of “api tests” (vitest ×40)',
      'Nothing of “api tests” is worth pausing: no part of it uses 300 MB or a whole core',
      'Not paused: the request failed',
    ]);
    expect(h.current.busy).toBeNull();
    await h.unmount();
  });
});

describe('the lines', () => {
  const state = (over: Partial<MemoryState> = {}): MemoryState => {
    const paused = over.paused ?? [];
    return {
      memory: at(0.7), users: users as MemoryState['users'], paused, problem: null, now: 12 * 60_000, busy: null,
      isPaused: (pid) => paused.some((r) => r.sessionPid === pid && r.sessionNow !== null), pause: vi.fn(), unpause: vi.fn(), ...over,
    };
  };
  const button = (node: unknown, text: string) => elementsOf(node as never).find((e) => e.props.onClick && textOf(e.props.children) === text);

  it('memory runs short: who it is, and one click pauses it', () => {
    const s = state();
    const onShow = vi.fn();
    const node = TightLine({ state: s, titleOf, onShow });
    expect(textOf(node)).toContain('Memory nearly full: 22 GB swapped out.');
    expect(textOf(node)).toContain('uses 19 GB');
    button(node, '“api tests”')?.props.onClick();
    expect(onShow).toHaveBeenCalledWith(100);
    button(node, 'pause its 40 programs')?.props.onClick();
    expect(s.pause).toHaveBeenCalledWith(100, 'id-1');
    expect(TightLine({ state: state({ memory: null }), titleOf, onShow })).toBeNull();
  });

  it('no pause for what is paused already, for an app, or for nothing heavy', () => {
    const none = (over: Partial<MemoryState>) => textOf(TightLine({ state: state(over), titleOf, onShow: vi.fn() })).includes('pause its');
    const one = (u: Partial<MemoryUser>) => ({ users: { ok: true as const, memoryIs: 'footprint' as const, incomplete: false, users: [{ ...user, ...u }] } });
    expect(none({ paused: [record()] })).toBe(false);
    expect(none(one({ pausable: { programs: 0, rssKb: 0 } }))).toBe(false);
    expect(none(one({ kind: 'app', name: 'A Browser', sessionId: undefined, pid: undefined, pausable: undefined }))).toBe(false);
  });

  it('what runs in a shared service: where, and that it cannot be paused, in the line and in its tooltip', () => {
    const inTmux: MemoryUser = { kind: 'app', name: 'vitest', within: 'tmux', rssKb: 19 * GB, processes: 41, programs: [] };
    const node = TightLine({ state: state({ users: { ok: true, memoryIs: 'footprint', incomplete: false, users: [inTmux] } }), titleOf, onShow: vi.fn() });
    expect(textOf(node)).toContain('In tmux: vitestuses 19 GB· cannot be paused from here');
    expect(elementsOf(node as never).map((e) => e.props['data-tip']).join('\n')).toContain('A session can have started it, or you: in tmux nothing tells them apart');
  });

  it('what is paused is there with its time, and one click continues it', () => {
    const s = state({ paused: [record()], memory: null });
    const node = PausedLines({ state: s, titleOf });
    expect(textOf(node)).toContain('Paused for 12 min:2 programs of “api tests”');
    button(node, 'continue')?.props.onClick();
    expect(s.unpause).toHaveBeenCalledWith(record());
    expect(textOf(PausedLines({ state: state({ problem: 'cannot read the file' }), titleOf }))).toContain('cannot read the file');
  });

  it('the right-click menu: pause for a running session, continue for a paused one, also when it is closed', () => {
    const labels = (live: { pid: number; sessionId: string }[], paused: PausedLook[]) =>
      pauseMenuItems('id-1', live, state({ paused })).flatMap((i) => (i.kind === 'action' ? [i.label] : []));
    const running = [{ pid: 100, sessionId: 'id-1' }, { pid: 200, sessionId: 'id-2' }];
    expect(labels(running, [])).toEqual(['Pause its heavy programs']);
    expect(labels(running, [record()])).toEqual(['Continue its paused programs']);
    expect(labels([], [record()])).toEqual(['Continue its paused programs']);
    // `/clear` gave the session another id since.
    expect(labels(running, [record({ sessionId: 'old' })])).toEqual(['Continue its paused programs']);
    // Another session that ended had the number that this one's process has now.
    expect(labels(running, [record({ sessionId: 'ended', sessionNow: null })])).toEqual(['Pause its heavy programs']);
    expect(labels([], [])).toEqual([]);
  });
});
