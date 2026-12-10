import { describe, expect, it } from 'vitest';

import { buildSessionListView, BuildListViewArgs, ListViewSession } from './session-list-view';
import { collapsedGroupAbove, groupAtRow, groupRowsBy, projectGroupKey } from './row-groups';

// Recency order, projects interleaved the way the measured list is (#153).
const row = (sessionId: string, projectName: string, lastTimestamp: number, extra: Partial<ListViewSession> = {}) => ({
  sessionId,
  projectName,
  project: `/work/${projectName}`,
  lastTimestamp,
  messageCount: 30,
  ...extra,
});
const a1 = row('a1', 'app', 900);
const b1 = row('b1', 'billing', 800, { isActive: true });
const a2 = row('a2', 'app', 700, { isActive: true });
const c1 = row('c1', 'cli', 600);
const b2 = row('b2', 'billing', 500);
const junk = row('junk', 'app', 400, { messageCount: 1 });
const LIST = [a1, b1, a2, c1, b2, junk];

const ids = (rows: { sessionId: string }[]) => rows.map((r) => r.sessionId);

describe('groupRowsBy', () => {
  it('groups in order of each group\'s first row, keeping the order inside', () => {
    const g = groupRowsBy([a1, b1, a2, c1, b2], projectGroupKey, { isLive: (r) => !!r.isActive });
    expect(ids(g.rows)).toEqual(['a1', 'a2', 'b1', 'b2', 'c1']);
    expect(g.groups.map((x) => [x.key, x.count, x.headerIndex, x.lastTimestamp, x.liveCount])).toEqual([
      ['app', 2, 0, 900, 1],
      ['billing', 2, 2, 800, 1],
      ['cli', 1, 4, 600, 0],
    ]);
  });

  it('a folded group keeps its header and count, and its rows leave the list', () => {
    const g = groupRowsBy([a1, b1, a2, c1, b2], projectGroupKey, { collapsed: new Set(['billing']) });
    expect(ids(g.rows)).toEqual(['a1', 'a2', 'c1']);
    expect(g.groups[1]).toMatchObject({ key: 'billing', collapsed: true, count: 2, headerIndex: 2 });
    expect(g.groups[2]).toMatchObject({ key: 'cli', headerIndex: 2 });
  });

  it('the outer order follows the list it is given — a by-match order puts that project first', () => {
    const g = groupRowsBy([c1, a1, b1], projectGroupKey);
    expect(g.groups.map((x) => x.key)).toEqual(['cli', 'app', 'billing']);
  });

  it('projectGroupKey: the folder name the row shows, else the path\'s last part', () => {
    expect(projectGroupKey({ projectName: 'app', project: '/x/app' })).toBe('app');
    expect(projectGroupKey({ project: '/Users/me/git/' })).toBe('git');
    expect(projectGroupKey({})).toBe('(no folder)');
  });
});

describe('← / → targets', () => {
  const open = groupRowsBy([a1, b1, a2, c1, b2], projectGroupKey).groups;
  it('groupAtRow names the open group a row is in', () => {
    expect(groupAtRow(open, 0)?.key).toBe('app');
    expect(groupAtRow(open, 3)?.key).toBe('billing');
    expect(groupAtRow(open, 4)?.key).toBe('cli');
    expect(groupAtRow(open, 9)).toBeNull();
  });

  it('collapsedGroupAbove finds the folded header right above the row, or after the last row', () => {
    const folded = groupRowsBy([a1, b1, a2, c1, b2], projectGroupKey, {
      collapsed: new Set(['billing', 'cli']),
    });
    // rows: a1 a2 — billing and cli headers both sit at index 2 (after the last row).
    expect(collapsedGroupAbove(folded.groups, 1, folded.rows.length)?.key).toBe('cli');
    expect(collapsedGroupAbove(folded.groups, 0, folded.rows.length)).toBeNull();
    const mid = groupRowsBy([a1, b1, a2, c1, b2], projectGroupKey, { collapsed: new Set(['app']) });
    // rows: b1 b2 c1 — app's header sits above b1.
    expect(collapsedGroupAbove(mid.groups, 0, mid.rows.length)?.key).toBe('app');
  });
});

const build = (over: Partial<BuildListViewArgs> = {}) =>
  buildSessionListView({
    sessions: LIST,
    allSessions: LIST,
    extraPinnedSessions: [],
    pins: {},
    hidden: [],
    activePids: {},
    hasCustomTitle: () => false,
    hasPrLink: () => false,
    isSearching: false,
    pinnedOnly: false,
    pinnedCollapsed: false,
    minorsExpanded: false,
    activeDetectionReady: true,
    groupByProject: true,
    ...over,
  });

describe('buildSessionListView — by project (#153)', () => {
  it('off: the list and the groups are exactly as before', () => {
    const v = build({ groupByProject: false });
    expect(ids(v.displayedSessions)).toEqual(['a1', 'b1', 'a2', 'c1', 'b2']);
    expect(v.projectGroups).toEqual([]);
  });

  it('browsing: the pinned zone stays on top and flat, the timeline is grouped under it', () => {
    const v = build({ pins: { c1: { pinnedAt: '2026-01-01T00:00:00Z', cwd: '/work/cli' } } });
    expect(ids(v.displayedSessions)).toEqual(['c1', 'a1', 'a2', 'b1', 'b2']);
    // Header indexes count the zone's row.
    expect(v.projectGroups.map((g) => [g.key, g.headerIndex])).toEqual([
      ['app', 1],
      ['billing', 3],
    ]);
  });

  it('the minor fold stays one fold after the groups, and is not grouped', () => {
    const v = build({ minorsExpanded: true });
    expect(ids(v.displayedSessions)).toEqual(['a1', 'a2', 'b1', 'b2', 'c1', 'junk']);
    expect(v.minorFoldHeaderIndex).toBe(5);
    expect(v.projectGroups.find((g) => g.key === 'app')?.count).toBe(2);
  });

  it('a folded project moves the minor fold up with it', () => {
    const v = build({ collapsedProjects: new Set(['app']), minorsExpanded: true });
    expect(ids(v.displayedSessions)).toEqual(['b1', 'b2', 'c1', 'junk']);
    expect(v.minorFoldHeaderIndex).toBe(3);
  });

  it('searching: results are grouped too (with by match, the order it is given decides the outer order)', () => {
    const v = build({ isSearching: true, sessions: [c1, a1, b2] });
    expect(ids(v.displayedSessions)).toEqual(['c1', 'a1', 'b2']);
    expect(v.projectGroups.map((g) => g.key)).toEqual(['cli', 'app', 'billing']);
  });

  it('the live scope is grouped, with each group\'s live count', () => {
    const v = build({ liveOnly: true });
    expect(ids(v.displayedSessions)).toEqual(['b1', 'a2']);
    expect(v.projectGroups.map((g) => [g.key, g.liveCount])).toEqual([
      ['billing', 1],
      ['app', 1],
    ]);
  });

  it('a saved list is grouped, its captured order kept inside each group', () => {
    const v = build({
      viewingList: {
        id: 'l1',
        name: 'list',
        createdAt: '2026-01-01T00:00:00Z',
        members: [c1, b2, a1, b1].map((s) => ({ sessionId: s.sessionId, project: s.project })),
      } as unknown as BuildListViewArgs['viewingList'],
    });
    expect(ids(v.displayedSessions)).toEqual(['c1', 'b2', 'b1', 'a1']);
  });

  it('a folded project still counts as listed: "N of M in list" means members, folded or not', () => {
    const viewingList = {
      id: 'l1',
      name: 'list',
      createdAt: '2026-01-01T00:00:00Z',
      members: [c1, b2, a1, b1].map((s) => ({ sessionId: s.sessionId, project: s.project })),
    } as unknown as BuildListViewArgs['viewingList'];
    const v = build({ viewingList, collapsedProjects: new Set(['billing']) });
    expect(ids(v.displayedSessions)).toEqual(['c1', 'a1']);
    expect(v.listedCount).toBe(4);
    expect(v.foldedCount).toBe(2);
    // The live scope, searched, with a fold: the same rule.
    const live = build({ liveOnly: true, isSearching: true, collapsedProjects: new Set(['app']) });
    expect(ids(live.displayedSessions)).toEqual(['b1']);
    expect([live.listedCount, live.foldedCount]).toEqual([2, 1]);
    // Nothing folded: the count is the rows.
    const open = build({ viewingList });
    expect([open.listedCount, open.foldedCount]).toEqual([4, 0]);
  });

  it('the pinned-only scope stays flat: pins are cross-project', () => {
    const v = build({
      pinnedOnly: true,
      pins: {
        a1: { pinnedAt: '2026-01-01T00:00:00Z', cwd: '/work/app' },
        b1: { pinnedAt: '2026-01-02T00:00:00Z', cwd: '/work/billing' },
        a2: { pinnedAt: '2026-01-03T00:00:00Z', cwd: '/work/app' },
      },
    });
    expect(ids(v.displayedSessions)).toEqual(['a1', 'b1', 'a2']);
    expect(v.projectGroups).toEqual([]);
  });

  it('…while searching inside it too', () => {
    const v = build({
      pinnedOnly: true,
      isSearching: true,
      sessions: [a1, b1, a2],
      pins: {
        a1: { pinnedAt: '2026-01-01T00:00:00Z', cwd: '/work/app' },
        b1: { pinnedAt: '2026-01-02T00:00:00Z', cwd: '/work/billing' },
        a2: { pinnedAt: '2026-01-03T00:00:00Z', cwd: '/work/app' },
      },
    });
    expect(ids(v.displayedSessions)).toEqual(['a1', 'b1', 'a2']);
    expect(v.projectGroups).toEqual([]);
  });
});
