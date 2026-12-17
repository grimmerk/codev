import { describe, expect, it } from 'vitest';

import { buildRemoteRows, clip, RemoteSessionInput } from './session-rows';

const s = (id: string, t: number, over: Partial<RemoteSessionInput> = {}): RemoteSessionInput => ({
  sessionId: id,
  project: `/work/${id}`,
  projectName: id,
  firstUserMessage: `first ${id}`,
  lastUserMessage: `last ${id}`,
  lastTimestamp: t,
  accountLabel: 'main',
  accountIsAnchor: true,
  ...over,
});

describe('buildRemoteRows', () => {
  it('orders needs-attention, then live, then the rest, newest first in each', () => {
    const rows = buildRemoteRows({
      sessions: [s('a', 500), s('b', 400), s('c', 300), s('d', 200), s('e', 100)],
      titles: new Map(),
      liveIds: new Set(['b', 'd', 'e']),
      statuses: new Map([
        ['e', { status: 'needs-attention', timestamp: 0 }],
        ['d', { status: 'working', timestamp: 0 }],
      ]),
    });
    expect(rows.map((r) => r.id)).toEqual(['e', 'b', 'd', 'a', 'c']);
  });

  it('ignores a leftover status file of a session that is not running', () => {
    const [row] = buildRemoteRows({
      sessions: [s('a', 1)],
      titles: new Map(),
      liveIds: new Set(),
      statuses: new Map([['a', { status: 'needs-attention', timestamp: 5 }]]),
    });
    expect(row.status).toBeNull();
    expect(row.live).toBe(false);
    expect(row.lastActivity).toBe(1);
  });

  it('keeps hook statuses when the process list is unknown', () => {
    const [row] = buildRemoteRows({
      sessions: [s('a', 1)],
      titles: {},
      liveIds: null,
      statuses: new Map([['a', { status: 'working', timestamp: 5 }]]),
    });
    expect(row.live).toBeNull();
    expect(row.status).toBe('working');
    expect(row.lastActivity).toBe(5000);
  });

  it('uses the custom title, else the first prompt; shows non-anchor accounts', () => {
    const rows = buildRemoteRows({
      sessions: [s('a', 2), s('b', 1, { accountLabel: 'work', accountIsAnchor: false })],
      titles: new Map([['a', 'Renamed']]),
      liveIds: new Set(),
      statuses: new Map(),
    });
    expect(rows[0]).toMatchObject({ title: 'Renamed', titled: true, account: '' });
    expect(rows[1]).toMatchObject({ title: 'first b', titled: false, account: 'work' });
  });

  it('one row per session id', () => {
    const rows = buildRemoteRows({
      sessions: [s('a', 2), s('a', 1)],
      titles: new Map(),
      liveIds: null,
      statuses: new Map(),
    });
    expect(rows).toHaveLength(1);
  });
});

describe('clip', () => {
  it('collapses whitespace and caps length', () => {
    expect(clip('a\n\n  b')).toBe('a b');
    expect(clip('x'.repeat(10), 5)).toBe('xxxx…');
  });
});
