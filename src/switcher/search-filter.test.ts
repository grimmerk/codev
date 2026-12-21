import { describe, expect, it } from 'vitest';

import type { ListViewSession } from '../session-list-view';
import type { SessionList } from '../session-lists';
import { createSearchFilters, SearchFilterContext } from './search-filter';
import type { FullTextState, LiveReport } from './types';

type Proc = { pid: number; sessionId: string | null; terminalGone?: boolean };

const report = (procs: Proc[]): LiveReport =>
  ({
    live: procs.map((p) => ({
      cwd: '/w',
      rssKb: 1,
      tty: null,
      uptimeSec: 1,
      registered: true,
      ...p,
    })),
    staleRegistrations: [],
    measuredAt: 0,
  }) as unknown as LiveReport;

const row = (sessionId: string, extra: Partial<ListViewSession> = {}) =>
  ({
    sessionId,
    project: '/w/p',
    projectName: 'p',
    firstUserMessage: '',
    lastUserMessage: '',
    lastTimestamp: 0,
    ...extra,
  }) as ListViewSession;

const ref = <T>(current: T) => ({ current });

// A test helper may fill in what a case does not care about; the ctx type
// itself has no defaults, so the component must pass every field.
const ctx = (over: Partial<SearchFilterContext> = {}): SearchFilterContext => ({
  customTitles: {},
  branches: {},
  prLinks: {},
  assistantResponses: {},
  terminalApps: {},
  recaps: {},
  liveReport: null,
  sessionMarks: { pins: {} },
  sessionStatusesRef: ref({}),
  searchSnippetsRef: ref({}),
  fullTextRef: ref<FullTextState | null>(null),
  searchSnippetsQueryRef: ref(''),
  sortByMatchRef: ref(false),
  extraPinnedSessionsRef: ref<ListViewSession[]>([]),
  extraScopeSessionsRef: ref<ListViewSession[]>([]),
  viewingListRef: ref<SessionList | null>(null),
  activeStateRef: ref<Record<string, number>>({}),
  deepMatchesRef: ref<ListViewSession[]>([]),
  terminalGoneCacheRef: ref({
    report: null as unknown,
    ids: new Set<string>(),
  }),
  ...over,
});

const ids = (rows: ListViewSession[]) => rows.map((r) => r.sessionId);

describe('liveSessionIds / isRunning', () => {
  it('uses the live report once there is one, and ignores isActive then', () => {
    const f = createSearchFilters(
      ctx({
        liveReport: report([
          { pid: 1, sessionId: 'a' },
          { pid: 2, sessionId: null },
        ]),
        activeStateRef: ref({ b: 9 }),
      }),
    );
    expect([...f.liveSessionIds()]).toEqual(['a']);
    const live = f.liveSessionIds();
    expect(f.isRunning({ sessionId: 'a' }, live)).toBe(true);
    expect(f.isRunning({ sessionId: 'b', isActive: true }, live)).toBe(false);
  });

  it('falls back to the detection map and isActive before the first report', () => {
    const f = createSearchFilters(ctx({ activeStateRef: ref({ b: 9 }) }));
    const live = f.liveSessionIds();
    expect([...live]).toEqual(['b']);
    expect(f.isRunning({ sessionId: 'c', isActive: true }, live)).toBe(true);
    expect(f.isRunning({ sessionId: 'c' }, live)).toBe(false);
  });

  it('reads refs at call time, not when the filters are made', () => {
    const active = ref<Record<string, number>>({});
    const f = createSearchFilters(ctx({ activeStateRef: active }));
    active.current = { late: 1 };
    expect([...f.liveSessionIds()]).toEqual(['late']);
  });
});

describe('terminalGoneIds', () => {
  it('marks a session only when every one of its processes lost its terminal', () => {
    const f = createSearchFilters(
      ctx({
        liveReport: report([
          { pid: 1, sessionId: 'mixed', terminalGone: true },
          { pid: 2, sessionId: 'mixed' },
          { pid: 3, sessionId: 'gone', terminalGone: true },
        ]),
      }),
    );
    expect([...f.terminalGoneIds()]).toEqual(['gone']);
  });

  it('is cached per live report in the ref the component owns', () => {
    const cache = ref({ report: null as unknown, ids: new Set<string>() });
    const r1 = report([{ pid: 1, sessionId: 'x', terminalGone: true }]);
    const first = createSearchFilters(
      ctx({ liveReport: r1, terminalGoneCacheRef: cache }),
    );
    const set1 = first.terminalGoneIds();
    // A later render with the same report reuses the cached set...
    const again = createSearchFilters(
      ctx({ liveReport: r1, terminalGoneCacheRef: cache }),
    );
    expect(again.terminalGoneIds()).toBe(set1);
    // ...and a new report recomputes it.
    const r2 = report([{ pid: 1, sessionId: 'x' }]);
    const next = createSearchFilters(
      ctx({ liveReport: r2, terminalGoneCacheRef: cache }),
    );
    expect([...next.terminalGoneIds()]).toEqual([]);
  });
});

describe('applySearchFilter', () => {
  it('returns the rows unchanged for an empty query', () => {
    const rows = [row('a'), row('b')];
    expect(createSearchFilters(ctx()).applySearchFilter(rows, '  ')).toBe(rows);
  });

  it('is:live keeps the rows the live report has', () => {
    const f = createSearchFilters(
      ctx({ liveReport: report([{ pid: 1, sessionId: 'a' }]) }),
    );
    expect(ids(f.applySearchFilter([row('a'), row('b')], 'is:live'))).toEqual([
      'a',
    ]);
  });

  it('matches a title from enrichment and puts title hits first', () => {
    const f = createSearchFilters(
      ctx({ customTitles: { b: 'billing retry' } }),
    );
    const rows = [row('a', { firstUserMessage: 'fix billing' }), row('b')];
    expect(ids(f.applySearchFilter(rows, 'billing'))).toEqual(['b', 'a']);
  });

  it('finds a saved-list member that only exists as a captured record', () => {
    const list = {
      id: 'l1',
      name: 'l1',
      members: [
        {
          sessionId: 'gone',
          project: '/w/p',
          projectName: 'p',
          title: 'old work',
        },
      ],
    } as unknown as SessionList;
    const f = createSearchFilters(
      ctx({ viewingListRef: ref<SessionList | null>(list) }),
    );
    expect(ids(f.applySearchFilter([row('a')], 'old work'))).toEqual(['gone']);
  });

  it('appends a deep match only if it passes the is: terms this side judges', () => {
    const deep = ref<ListViewSession[]>([row('d')]);
    const notLive = createSearchFilters(ctx({ deepMatchesRef: deep }));
    expect(ids(notLive.applySearchFilter([row('a')], 'zzz is:live'))).toEqual(
      [],
    );
    const live = createSearchFilters(
      ctx({
        deepMatchesRef: deep,
        liveReport: report([{ pid: 1, sessionId: 'd' }]),
      }),
    );
    expect(ids(live.applySearchFilter([row('a')], 'zzz is:live'))).toEqual([
      'd',
    ]);
  });

  it('text: mode takes the index answer and its order, and applies is: on top', () => {
    const full = ref<FullTextState | null>(null);
    const f = createSearchFilters(
      ctx({
        fullTextRef: full,
        liveReport: report([{ pid: 1, sessionId: 'y' }]),
      }),
    );
    expect(f.applySearchFilter([row('x')], 'text:retry')).toEqual([]);
    full.current = {
      query: 'text:retry',
      pending: false,
      response: { ok: true, sessions: [row('y'), row('x')] },
    } as unknown as FullTextState;
    expect(ids(f.applySearchFilter([row('x')], 'text:retry'))).toEqual([
      'y',
      'x',
    ]);
    expect(ids(f.applySearchFilter([row('x')], 'text:retry is:live'))).toEqual([
      'y',
    ]);
  });

  it('re-sorts local rows and deep matches together, by match time when "by match" is on', () => {
    const rows = [
      row('a', { firstUserMessage: 'retry', lastTimestamp: 9 }),
      row('b', { firstUserMessage: 'retry', lastTimestamp: 2 }),
    ];
    const deep = ref<ListViewSession[]>([row('d', { lastTimestamp: 5 })]);
    const snippets = ref({
      a: { matchedAt: 1 },
      b: { matchedAt: 7 },
      d: { matchedAt: 3 },
    } as never);
    const byTime = createSearchFilters(
      ctx({ deepMatchesRef: deep, searchSnippetsRef: snippets }),
    );
    expect(ids(byTime.applySearchFilter(rows, 'retry'))).toEqual([
      'a',
      'd',
      'b',
    ]);
    const byMatch = createSearchFilters(
      ctx({
        deepMatchesRef: deep,
        searchSnippetsRef: snippets,
        sortByMatchRef: ref(true),
      }),
    );
    expect(ids(byMatch.applySearchFilter(rows, 'retry'))).toEqual([
      'b',
      'd',
      'a',
    ]);
  });
});
