import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLatestGate } from '../latest-gate';
import type { ListViewSession } from '../session-list-view';
import { renderHook } from '../test-utils/render-hook';
import { createSessionLoader } from './session-loader';
import { useSessionEnrichment } from './use-session-enrichment';
import { useDeepSearch, useSessionSearchState } from './use-session-search';
import { useSessionStatuses } from './use-session-statuses';

const session = (sessionId: string, over = {}): ListViewSession => ({
  sessionId,
  project: `/w/${sessionId}`,
  projectName: sessionId,
  ...over,
});

const api = {
  searchClaudeSessions: vi.fn(),
  searchTranscripts: vi.fn(),
  loadSessionEnrichment: vi.fn(async () => ({})),
  loadLastAssistantResponses: vi.fn(async () => ({})),
  getClaudeSessions: vi.fn(),
  detectActiveSessions: vi.fn(),
  detectTerminalApps: vi.fn(async () => ({})),
  scanClosedVSCodeSessions: vi.fn(async (): Promise<any[]> => []),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal('window', { electronAPI: api });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useSessionEnrichment', () => {
  it('keeps what earlier answers said, and skips empty parts', async () => {
    const h = await renderHook(() => useSessionEnrichment(), undefined);
    await h.run(() => h.current.applyEnrichment({ titles: { a: 'A' } }));
    await h.run(() =>
      h.current.applyEnrichment({ titles: { b: 'B' }, branches: {} }),
    );
    expect(h.current.customTitles).toEqual({ a: 'A', b: 'B' });
    const before = h.renders.length;
    await h.run(() => h.current.applyEnrichment({ titles: {}, recaps: {} }));
    expect(h.renders.length).toBe(before);
  });

  it('drops the link and the recap of a session that was asked for and has none now, and of no other', async () => {
    const h = await renderHook(() => useSessionEnrichment(), undefined);
    const pr = (prNumber: number) => ({ prNumber, prUrl: `https://github.com/acme/shop/pull/${prNumber}` });
    const said = { text: 'Two tests left.', at: '' };
    await h.run(() => h.current.applyEnrichment({ prLinks: { a: pr(1), b: pr(2) }, recaps: { a: said, b: said } }));
    await h.run(() => h.current.applyEnrichment({ prLinks: {}, recaps: {}, expired: { a: false } }));
    expect(h.current.prLinks).toEqual({ b: pr(2) });
    expect(h.current.recaps).toEqual({ b: said });
  });

  it('two answers in one tick, through the first render’s function, both land', async () => {
    const h = await renderHook(() => useSessionEnrichment(), undefined);
    const first = h.renders[0].applyEnrichment;
    await h.run(() => {
      first({ titles: { a: 'A' } });
      first({ titles: { b: 'B' }, expired: { a: true } });
    });
    expect(h.current.customTitles).toEqual({ a: 'A', b: 'B' });
    expect(h.current.expiredSessions).toEqual({ a: true });
  });
});

describe('useSessionStatuses', () => {
  it('the timer set at mount derives the dots from the latest entries', async () => {
    vi.setSystemTime(1_000_000_000);
    const h = await renderHook(() => useSessionStatuses(), undefined);
    const entry = { status: 'working', timestamp: Date.now() / 1000 };
    // Through the first render's function, as the listener at mount calls it.
    await h.run(() => h.renders[0].applyStatuses({ a: entry }));
    expect(h.current.sessionStatuses).toEqual({ a: 'working' });
    expect(h.current.sessionStatusesRef.current).toEqual({ a: 'working' });
    // Long past the stale-working limit, with no push from main.
    await h.run(() => vi.advanceTimersByTime(3 * 60 * 60_000));
    expect(h.current.sessionStatuses.a).not.toBe('working');
  });

  it('an unchanged minute keeps the same object, and unmounting stops the timer', async () => {
    const h = await renderHook(() => useSessionStatuses(), undefined);
    const entry = { status: 'idle', timestamp: Date.now() / 1000 };
    await h.run(() => h.current.applyStatuses({ a: entry }));
    const before = h.current.sessionStatuses;
    await h.run(() => vi.advanceTimersByTime(60_000));
    expect(h.current.sessionStatuses).toBe(before);
    await h.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('useDeepSearch', () => {
  const rows = [session('a'), session('b')];
  const useSearch = (p: { titles: Record<string, string> }) => {
    const state = useSessionSearchState();
    const filter = vi.fn((all: any[], q: string) =>
      all.filter((s) => (p.titles[s.sessionId] ?? '').includes(q)),
    );
    const setSessions = seen.setSessions;
    return {
      ...state,
      filter,
      ...useDeepSearch({
        ...state,
        setSessions,
        allSessionsRef: seen.allSessionsRef,
        applyEnrichment: seen.applyEnrichment,
        setAssistantResponses: seen.setAssistantResponses,
        applySearchFilter: filter,
        customTitles: p.titles,
        branches: seen.empty,
        prLinks: seen.empty as any,
        recaps: seen.empty as any,
        assistantResponses: seen.empty,
        terminalApps: seen.empty,
        extraPinnedSessions: seen.none,
        extraScopeSessions: seen.none,
        liveReport: null,
        sessionMarks: seen.marks,
        sessionStatuses: seen.empty,
      }),
    };
  };
  // The same objects in every render, as SwitcherApp's state is.
  const seen = {
    setSessions: vi.fn(),
    applyEnrichment: vi.fn(),
    setAssistantResponses: vi.fn(),
    allSessionsRef: { current: rows },
    empty: {} as Record<string, string>,
    none: [] as ListViewSession[],
    marks: { pins: {}, hidden: [] as string[] },
  };
  const answer = (id: string) => ({
    sessions: [session(id)],
    snippets: { [id]: { hits: [] as unknown[] } },
  });
  const type = (h: any, q: string, via = h.current) =>
    h.run(() => {
      via.sessionSearchRef2.current = q;
      via.scheduleDeepSearch(q);
    });

  it('asks once per pause, for the last query typed', async () => {
    api.searchClaudeSessions.mockImplementation(async (q) => answer(q));
    const h = await renderHook(useSearch, { titles: {} });
    await type(h, 'gi');
    await type(h, 'giz');
    await h.run(() => vi.advanceTimersByTime(180));
    expect(api.searchClaudeSessions.mock.calls).toEqual([['giz']]);
    expect(h.current.deepMatchesRef.current[0].sessionId).toBe('giz');
    expect(h.current.searchSnippetsQueryRef.current).toBe('giz');
  });

  it('drops an answer that a newer query overtook', async () => {
    const pending: Record<string, (v: unknown) => void> = {};
    api.searchClaudeSessions.mockImplementation(
      (q) => new Promise((res) => (pending[q] = res)),
    );
    const h = await renderHook(useSearch, { titles: {} });
    await type(h, 'one');
    await h.run(() => vi.advanceTimersByTime(180));
    await type(h, 'two');
    await h.run(() => vi.advanceTimersByTime(180));
    await h.run(() => pending.two(answer('two')));
    await h.run(() => pending.one(answer('one')));
    expect(h.current.deepMatchesRef.current[0].sessionId).toBe('two');
  });

  it('a late title filters with the current render, also after a search started long ago', async () => {
    api.searchClaudeSessions.mockResolvedValue(answer('z'));
    const h = await renderHook(useSearch, { titles: {} });
    // Started through the first render's function, like the focus listener.
    await type(h, 'gizmo', h.renders[0]);
    seen.setSessions.mockClear();
    await h.rerender({ titles: { b: 'the gizmo' } });
    // The title alone brings its row in, before main has answered.
    const onTitle = seen.setSessions.mock.lastCall![0];
    expect(onTitle([]).map((s: any) => s.sessionId)).toEqual(['b']);
    seen.setSessions.mockClear();
    await h.run(() => vi.advanceTimersByTime(180));
    const update = seen.setSessions.mock.lastCall![0];
    expect(update([]).map((s: any) => s.sessionId)).toEqual(['b']);
    // The same rows again: the old array stays, so nothing renders.
    const prev = [rows[1]];
    expect(update(prev)).toBe(prev);
  });

  it('an empty box filters nothing', async () => {
    seen.setSessions.mockClear();
    const h = await renderHook(useSearch, { titles: {} });
    await h.rerender({ titles: { a: 'new' } });
    expect(seen.setSessions).not.toHaveBeenCalled();
  });

  it('a text: query asks the transcript index, and clearing drops its answer', async () => {
    api.searchTranscripts.mockResolvedValue({ ok: true, sessions: [] });
    const h = await renderHook(useSearch, { titles: {} });
    await type(h, 'text:gizmo');
    expect(h.current.fullText?.pending).toBe(true);
    await h.run(() => vi.advanceTimersByTime(250));
    expect(api.searchClaudeSessions).not.toHaveBeenCalled();
    expect(h.current.fullText?.pending).toBe(false);
    await type(h, '');
    expect(h.current.fullText).toBeNull();
    expect(h.current.fullTextRef.current).toBeNull();
  });
});

describe('createSessionLoader', () => {
  /** A setter that behaves like React's, over a plain variable. */
  const cell = <T>(value: T) => {
    const c = {
      value,
      set: (u: any) => {
        c.value = typeof u === 'function' ? u(c.value) : u;
      },
    };
    return c;
  };
  const setup = () => {
    const all = cell<ListViewSession[]>([]);
    const shown = cell<ListViewSession[]>([]);
    const ctx = {
      detectGateRef: { current: createLatestGate() },
      activeStateRef: { current: {} as Record<string, number> },
      allSessionsRef: { current: [] as ListViewSession[] },
      setAllSessions: all.set,
      setSessionsLoaded: vi.fn(),
      sessionSearchRef2: { current: '' },
      setSessions: shown.set,
      applySearchFilter: vi.fn((rows: any[], q: string) =>
        rows.filter((s) => s.sessionId.includes(q)),
      ),
      setAssistantResponses: vi.fn(),
      setActiveDetectionReady: vi.fn(),
      setTerminalApps: vi.fn(),
      applyEnrichment: vi.fn(),
      refreshLiveReport: vi.fn(async () => undefined),
    };
    return { all, shown, ctx, ...createSessionLoader(ctx) };
  };
  const active = (activeMap: Record<string, number>, vscode: any[] = []) => ({
    activeMap,
    vscodeSessions: vscode,
    entrypoints: {},
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const ids = (rows: ListViewSession[]) => rows.map((s) => s.sessionId);

  it('shows history at once, with the running state of the last detection', async () => {
    const t = setup();
    t.ctx.activeStateRef.current = { a: 7 };
    api.getClaudeSessions.mockResolvedValue([session('a'), session('b')]);
    api.detectActiveSessions.mockReturnValue(new Promise(() => undefined));
    await t.fetchClaudeSessions();
    expect(t.shown.value.map((s) => !!s.isActive)).toEqual([true, false]);
    expect(t.ctx.allSessionsRef.current).toBe(t.all.value);
    expect(t.ctx.refreshLiveReport).toHaveBeenCalledTimes(1);
  });

  it('filters by the text in the box when the answer lands, not when it was asked', async () => {
    const t = setup();
    let answer: (v: unknown) => void;
    api.getClaudeSessions.mockReturnValue(new Promise((r) => (answer = r)));
    api.detectActiveSessions.mockReturnValue(new Promise(() => undefined));
    const done = t.fetchClaudeSessions();
    t.ctx.sessionSearchRef2.current = 'b';
    answer!([session('a'), session('b')]);
    await done;
    expect(ids(t.shown.value)).toEqual(['b']);
    expect(ids(t.all.value)).toEqual(['a', 'b']);
  });

  it('a refresh that a newer one overtook changes nothing', async () => {
    const t = setup();
    const answers: ((v: unknown) => void)[] = [];
    api.getClaudeSessions.mockImplementation(
      () => new Promise((r) => answers.push(r)),
    );
    api.detectActiveSessions.mockResolvedValue(active({ new: 1 }));
    const older = t.fetchClaudeSessions();
    const newer = t.fetchClaudeSessions();
    answers[1]([session('new')]);
    await newer;
    answers[0]([session('old')]);
    await older;
    await settle();
    expect(ids(t.all.value)).toEqual(['new']);
    expect(t.ctx.activeStateRef.current).toEqual({ new: 1 });
  });

  it('adds the VS Code rows detection found, newest first', async () => {
    const t = setup();
    api.getClaudeSessions.mockResolvedValue([
      session('a', { lastTimestamp: 1 }),
    ]);
    api.detectActiveSessions.mockResolvedValue(
      active({}, [session('vs', { lastTimestamp: 2 })]),
    );
    await t.fetchClaudeSessions();
    await settle();
    expect(ids(t.all.value)).toEqual(['vs', 'a']);
    expect(t.all.value[0].entrypoint).toBe('claude-vscode');
    expect(t.ctx.allSessionsRef.current).toBe(t.all.value);
  });
});
