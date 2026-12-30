import { describe, expect, it } from 'vitest';

import {
  buildSessionListView,
  BuildListViewArgs,
  mergeSessionsById,
  searchesEverySession,
} from './session-list-view';

// Recency-sorted, like the real list. `old` sits outside the loaded window on
// purpose (see `outOfWindowPin`), and `junk` satisfies the minor predicate.
const recent = { sessionId: 'recent', lastTimestamp: 500, messageCount: 40 };
const middle = { sessionId: 'middle', lastTimestamp: 300, messageCount: 20 };
const junk = { sessionId: 'junk', lastTimestamp: 200, messageCount: 1 };
const outOfWindowPin = {
  sessionId: 'old',
  lastTimestamp: 10,
  messageCount: 90,
};

const at = (iso: string) => ({ pinnedAt: iso, cwd: '/tmp/proj' });

const build = (over: Partial<BuildListViewArgs> = {}) =>
  buildSessionListView({
    sessions: [recent, middle, junk],
    allSessions: [recent, middle, junk],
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
    ...over,
  });

const ids = (rows: { sessionId: string }[]) => rows.map((r) => r.sessionId);

describe('buildSessionListView — grouping', () => {
  it('grouped: pins render in the zone and leave no duplicate in the timeline', () => {
    const v = build({ pins: { middle: at('2026-01-01T00:00:00Z') } });
    expect(ids(v.visiblePinnedRows)).toEqual(['middle']);
    expect(ids(v.majorSessions)).toEqual(['recent']); // junk folded
    expect(ids(v.displayedSessions)).toEqual(['middle', 'recent']);
    expect(v.groupPinned).toBe(true);
  });

  it('ungrouped: pins fall back into the timeline instead of disappearing', () => {
    const v = build({
      pins: { middle: at('2026-01-01T00:00:00Z') },
      pinnedCollapsed: true,
    });
    expect(v.visiblePinnedRows).toEqual([]);
    // Still exactly once, and back in its chronological slot.
    expect(ids(v.displayedSessions)).toEqual(['recent', 'middle']);
    expect(v.groupPinned).toBe(false);
  });

  it('orders the zone by recency, newest pin first among unresolved rows', () => {
    const v = build({
      pins: {
        middle: at('2026-01-01T00:00:00Z'), // pinned first, but older activity
        recent: at('2026-06-01T00:00:00Z'),
        ghostA: at('2026-02-01T00:00:00Z'), // unresolvable -> lastTimestamp 0
        ghostB: at('2026-03-01T00:00:00Z'),
      },
    });
    expect(ids(v.pinnedRows)).toEqual(['recent', 'middle', 'ghostB', 'ghostA']);
    // An unresolved pin still renders as a row, with no misleading msg count.
    expect(v.pinnedRows[3].messageCount).toBeUndefined();
  });
});

describe('buildSessionListView — pinned-only scope', () => {
  it('drops every non-pinned row while browsing', () => {
    const v = build({
      pins: { middle: at('2026-01-01T00:00:00Z') },
      pinnedOnly: true,
    });
    expect(ids(v.displayedSessions)).toEqual(['middle']);
    expect(v.pinnedOnlyActive).toBe(true);
    expect(v.canGroupPins).toBe(false); // grouping is meaningless in this scope
  });

  it('scopes search results to pins too', () => {
    const v = build({
      sessions: [recent, middle], // as if both matched the query
      pins: { middle: at('2026-01-01T00:00:00Z') },
      pinnedOnly: true,
      isSearching: true,
    });
    expect(ids(v.displayedSessions)).toEqual(['middle']);
  });

  it('is inert with no pins, so the scope can never blank the list', () => {
    const v = build({ pinnedOnly: true });
    expect(v.pinnedOnlyActive).toBe(false);
    expect(ids(v.displayedSessions)).toEqual(['recent', 'middle']);
  });
});

describe('buildSessionListView — invariants across the whole matrix', () => {
  const pins = { old: at('2026-01-01T00:00:00Z') };
  const args = {
    pins,
    // `old` is outside the loaded list; only the by-id fetch resolves it.
    extraPinnedSessions: [outOfWindowPin],
  };

  it('a pin outside the loaded window appears exactly once in every mode', () => {
    const modes: Partial<BuildListViewArgs>[] = [
      {},
      { pinnedCollapsed: true },
      { pinnedOnly: true },
      { minorsExpanded: true },
      { pinnedCollapsed: true, minorsExpanded: true },
    ];
    for (const mode of modes) {
      const shown = ids(build({ ...args, ...mode }).displayedSessions);
      expect(shown.filter((id) => id === 'old')).toEqual(['old']);
    }
  });

  it('never folds a pinned session away as a minor session', () => {
    // `junk` would fold on its own stats (1 msg, untitled, no PR, closed).
    const v = build({
      pins: { junk: at('2026-01-01T00:00:00Z') },
      pinnedCollapsed: true,
    });
    expect(ids(v.minorSessions)).toEqual([]);
    expect(ids(v.displayedSessions)).toContain('junk');
  });

  it('places the minor-fold header directly after the last timeline row', () => {
    const v = build({ ...args, pinnedCollapsed: true, minorsExpanded: true });
    // recent, middle, then the out-of-window pin, then the fold header.
    expect(ids(v.displayedSessions)).toEqual([
      'recent',
      'middle',
      'old',
      'junk',
    ]);
    expect(v.minorFoldHeaderIndex).toBe(3);
    expect(v.displayedSessions[v.minorFoldHeaderIndex].sessionId).toEqual(
      v.minorSessions[0].sessionId,
    );
  });

  it('counts explicitly hidden rows separately from junk-predicate ones', () => {
    const v = build({ hidden: ['middle'] });
    expect(ids(v.minorSessions)).toEqual(['middle', 'junk']);
    expect(v.hiddenMinorCount).toBe(1);
  });

  it('shows an out-of-window pin that only the widened search set could match', () => {
    // The renderer widens its search candidates with mergeSessionsById, so a
    // hit on such a pin's title/branch arrives here inside `sessions`.
    const v = build({
      ...args,
      sessions: [outOfWindowPin],
      isSearching: true,
      pinnedOnly: true,
    });
    expect(ids(v.displayedSessions)).toEqual(['old']);
  });
});

describe('buildSessionListView — live scope', () => {
  const active = {
    sessionId: 'active',
    lastTimestamp: 400,
    messageCount: 3,
    isActive: true,
  };
  const orphan = {
    sessionId: 'pid:4242',
    projectName: 'orphan',
    lastTimestamp: 0,
    __liveOrphan: true,
  };

  it('keeps only running sessions, appends orphans, and never folds a running one', () => {
    const v = build({
      // `junk` has 1 msg and no title — it would fold while browsing.
      sessions: [recent, active, junk],
      activePids: { junk: 77 },
      liveOnly: true,
      liveOrphans: [orphan],
    });
    expect(v.liveOnlyActive).toBe(true);
    expect(ids(v.displayedSessions)).toEqual(['active', 'junk', 'pid:4242']);
    expect(v.minorSessions).toEqual([]);
    expect(v.canGroupPins).toBe(false);
  });

  it('puts sessions waiting for you first, keeping each half in order', () => {
    // Two of each, interleaved. In each half the second is the newer one, so a
    // half sorted by recency cannot pass.
    const running2 = { ...active, sessionId: 'running2', lastTimestamp: 450 };
    const waiting2 = { ...active, sessionId: 'waiting2', lastTimestamp: 250 };
    const v = build({
      sessions: [recent, active, junk, running2, waiting2],
      activePids: { junk: 77 },
      liveOnly: true,
      liveOrphans: [orphan],
      isWaiting: (id) => id === 'junk' || id === 'waiting2',
    });
    expect(ids(v.displayedSessions)).toEqual(['junk', 'waiting2', 'active', 'running2', 'pid:4242']);
  });

  describe('a search while Settings keeps the list to the running sessions', () => {
    // Interleaved, and in each half the second is the newer one, so neither
    // "by time" nor a half sorted again can pass.
    const running2 = { ...active, sessionId: 'running2', lastTimestamp: 450 };
    const found = [middle, active, recent, running2];
    const search = (over: Partial<BuildListViewArgs> = {}) =>
      build({
        sessions: found,
        isSearching: true,
        liveOnly: true,
        liveFromSetting: true,
        liveOrphans: [orphan],
        ...over,
      });

    it('finds every session, the running ones first, and says that the scope is off', () => {
      const v = search();
      expect(ids(v.displayedSessions)).toEqual(['active', 'running2', 'middle', 'recent']);
      expect(v.searchesAll).toBe(true);
      expect(v.liveOnlyActive).toBe(false);
    });

    it('knows a running session by the live report and the active map too', () => {
      const live = { pid: 1, rssKb: 1, tty: null, uptimeSec: 1, registered: true };
      const v = search({ sessions: [middle, junk, recent], activePids: { junk: 7 }, liveBySession: { recent: live } });
      expect(ids(v.displayedSessions)).toEqual(['junk', 'recent', 'middle']);
    });

    it('keeps an order the search has of its own: by match, text:', () => {
      const v = search({ searchOrdered: true });
      expect(ids(v.displayedSessions)).toEqual(['middle', 'active', 'recent', 'running2']);
      expect(v.searchesAll).toBe(true);
    });

    it('is not narrowed by a pinned-only choice the live scope had hidden', () => {
      const v = search({ pinnedOnly: true, pins: { middle: at('2026-01-01T00:00:00Z') } });
      expect(v.pinnedOnlyActive).toBe(false);
      expect(v.displayedSessions).toHaveLength(4);
    });

    it('without a search the running sessions only, as before', () => {
      const v = search({ isSearching: false });
      expect(ids(v.displayedSessions)).toEqual(['active', 'running2', 'pid:4242']);
      expect(v.searchesAll).toBe(false);
      expect(v.liveOnlyActive).toBe(true);
    });

    it('a click on the chip still narrows a search', () => {
      const v = search({ liveFromSetting: false });
      expect(ids(v.displayedSessions)).toEqual(['active', 'running2']);
      expect(v.searchesAll).toBe(false);
      expect(v.liveOnlyActive).toBe(true);
    });

    it('a list on screen is a scope of its own', () => {
      const v = search({ waitingRows: [middle, active] });
      expect(ids(v.displayedSessions)).toEqual(['middle', 'active']);
      expect(v.searchesAll).toBe(false);
    });

    it('answers the one who measures the running sessions the same way', () => {
      for (const liveOnly of [true, false])
        for (const liveFromSetting of [true, false])
          for (const isSearching of [true, false]) {
            const s = { liveOnly, liveFromSetting, isSearching };
            expect(searchesEverySession(s)).toBe(liveOnly && liveFromSetting && isSearching);
            expect(search(s).searchesAll).toBe(searchesEverySession(s));
          }
    });

    it('a search with no live scope keeps its order', () => {
      const v = search({ liveOnly: false });
      expect(ids(v.displayedSessions)).toEqual(['middle', 'active', 'recent', 'running2']);
      expect(v.searchesAll).toBe(false);
    });
  });

  it('never shows a synthetic row for a session a real row already covers', () => {
    // The renderer synthesizes a row for a live id the list did not know;
    // one render later the by-id fetch may have produced the real row.
    // Same id AND same pid as the real row: the same process, twice.
    const real = { ...active, activePid: 1 };
    const synthetic = {
      sessionId: 'active',
      lastTimestamp: 0,
      __live: { pid: 1, rssKb: 1, tty: null, uptimeSec: 1, registered: true },
    };
    const v = build({
      sessions: [real, recent],
      liveOnly: true,
      liveOrphans: [synthetic, orphan],
    });
    expect(ids(v.displayedSessions)).toEqual(['active', 'pid:4242']);
    expect(v.displayedSessions[0].messageCount).toBe(3); // the real row won
  });

  it('keeps a synthetic row for a SECOND process on a session a real row shows', () => {
    // Same id, different pid: a resumed copy, or a /branch parent and child.
    // The chip counts both; the list must show both.
    const real = { ...active, activePid: 1 };
    const second = {
      sessionId: 'active',
      lastTimestamp: 0,
      activePid: 2,
      __live: {
        pid: 2,
        rssKb: 1,
        tty: 'ttys002',
        uptimeSec: 1,
        registered: true,
      },
      __liveExtra: true,
    };
    const v = build({
      sessions: [real],
      liveOnly: true,
      liveOrphans: [second],
    });
    expect(v.displayedSessions.map((s) => s.activePid)).toEqual([1, 2]);
  });

  it('gives a timeline row its running state from the ps join, and the join pid wins over a stale map', () => {
    // `middle` is not in the active map at all; `recent` is, but the map's
    // pid is stale — the join says the session now runs under pid 9.
    const v = build({
      sessions: [recent, middle],
      activePids: { recent: 1 },
      liveOnly: true,
      liveBySession: {
        middle: {
          pid: 5,
          rssKb: 1,
          tty: 'ttys005',
          uptimeSec: 1,
          registered: true,
        },
        recent: {
          pid: 9,
          rssKb: 1,
          tty: 'ttys009',
          uptimeSec: 1,
          registered: true,
        },
      },
    });
    expect(
      v.displayedSessions.map((s) => [s.sessionId, s.isActive, s.activePid]),
    ).toEqual([
      ['recent', true, 9],
      ['middle', true, 5],
    ]);
    // …and a synthetic row for the SAME process as such a row is dropped.
    const dup = {
      sessionId: 'middle',
      lastTimestamp: 0,
      __live: {
        pid: 5,
        rssKb: 1,
        tty: 'ttys005',
        uptimeSec: 1,
        registered: true,
      },
    };
    const w = build({
      sessions: [middle],
      liveOnly: true,
      liveBySession: { middle: dup.__live },
      liveOrphans: [dup],
    });
    expect(ids(w.displayedSessions)).toEqual(['middle']);
  });

  it('does not fold junk under a saved list', () => {
    // `junk` is in the browse list and would fold; the list scope renders
    // members, so the fold must be empty there.
    const v = build({
      viewingList: {
        id: 'L',
        name: 'l',
        createdAt: '2026-09-05T00:00:00Z',
        members: [],
      },
    });
    expect(v.listViewActive).toBe(true);
    expect(v.minorSessions).toEqual([]);
    expect(v.displayedSessions).toEqual([]);
  });

  it('recognises liveness from the live report, not only from the active map', () => {
    const v = build({
      sessions: [recent, middle],
      liveOnly: true,
      liveBySession: {
        middle: {
          pid: 1,
          rssKb: 1,
          tty: 'ttys001',
          uptimeSec: 1,
          registered: false,
        },
      },
    });
    expect(ids(v.displayedSessions)).toEqual(['middle']);
  });

  it('drops orphans while searching and outranks the pinned scope', () => {
    const v = build({
      sessions: [active, middle],
      pins: { middle: at('2026-01-01T00:00:00Z') },
      pinnedOnly: true,
      liveOnly: true,
      liveOrphans: [orphan],
      isSearching: true,
    });
    expect(v.pinnedOnlyActive).toBe(false);
    expect(ids(v.displayedSessions)).toEqual(['active']);
  });
});

describe('buildSessionListView — saved-list scope', () => {
  const memberOf = (sessionId: string, over: Record<string, unknown> = {}) => ({
    sessionId,
    project: '/p/' + sessionId,
    projectName: sessionId + '-proj',
    pinned: false,
    lastTimestamp: 1,
    ...over,
  });
  const list = {
    id: 'L1',
    name: 'tuesday',
    createdAt: '2026-09-05T00:00:00Z',
    // Captured order is deliberately NOT recency order.
    members: [
      memberOf('middle'),
      memberOf('gone', { lastUserMessage: 'last words' }),
      memberOf('old'),
    ],
  };

  it('renders members in captured order, resolving rows from the list, the by-id fetch, or the capture itself', () => {
    const v = build({
      viewingList: list,
      extraListSessions: [outOfWindowPin],
    });
    expect(v.listViewActive).toBe(true);
    expect(ids(v.displayedSessions)).toEqual(['middle', 'gone', 'old']);
    const [m, g, o] = v.displayedSessions;
    expect(m.messageCount).toBe(20); // the loaded row
    expect(o.messageCount).toBe(90); // the by-id row
    // The placeholder carries what was captured, with no fake message count.
    expect(g.messageCount).toBeUndefined();
    expect(g.projectName).toBe('gone-proj');
    expect(g.lastUserMessage).toBe('last words');
    expect(g.__listMember?.sessionId).toBe('gone');
  });

  it('narrows to the matched members while searching but keeps captured order', () => {
    const v = build({
      viewingList: list,
      sessions: [outOfWindowPin, middle], // as if the query matched these two
      isSearching: true,
    });
    expect(ids(v.displayedSessions)).toEqual(['middle', 'old']);
  });

  it('outranks both the live and the pinned scope', () => {
    const v = build({
      viewingList: list,
      liveOnly: true,
      pinnedOnly: true,
      pins: { recent: at('2026-01-01T00:00:00Z') },
    });
    expect(v.liveOnlyActive).toBe(false);
    expect(v.pinnedOnlyActive).toBe(false);
    expect(ids(v.displayedSessions)).toEqual(['middle', 'gone', 'old']);
  });

  it('marks a member as active from the active map even for a placeholder', () => {
    const v = build({ viewingList: list, activePids: { gone: 99 } });
    const g = v.displayedSessions.find((s) => s.sessionId === 'gone');
    expect(g?.isActive).toBe(true);
    expect(g?.activePid).toBe(99);
  });

  it('marks a member as active from the ps join when the active map missed it', () => {
    // A running session with no history row is invisible to the
    // registration-based detection; a click on it would RESUME (a second
    // process) instead of switching. The live report knows better.
    const live = {
      pid: 4242,
      rssKb: 1,
      tty: 'ttys009',
      uptimeSec: 5,
      registered: true,
    };
    const v = build({ viewingList: list, liveBySession: { gone: live } });
    const g = v.displayedSessions.find((s) => s.sessionId === 'gone');
    expect(g?.isActive).toBe(true);
    expect(g?.activePid).toBe(4242);
    // Same rule for a pinned placeholder.
    const p = build({
      pins: { ghost: at('2026-01-01T00:00:00Z') },
      liveBySession: { ghost: live },
    });
    expect(p.pinnedRows[0]).toMatchObject({
      sessionId: 'ghost',
      isActive: true,
      activePid: 4242,
    });
  });
});

describe('mergeSessionsById', () => {
  it('appends only rows the primary list does not already have', () => {
    const merged = mergeSessionsById(
      [recent, middle],
      [middle, outOfWindowPin],
    );
    expect(ids(merged)).toEqual(['recent', 'middle', 'old']);
  });

  it('returns the primary list unchanged when there is nothing to add', () => {
    const primary = [recent, middle];
    // Identity, not just equality: a keystroke must not churn array identity.
    expect(mergeSessionsById(primary, [])).toBe(primary);
    expect(mergeSessionsById(primary, [recent])).toBe(primary);
  });
});
