import { describe, expect, it } from 'vitest';

import { dotStatus } from '../session-dot-status';
import { buildRemoteRows, clip, RemoteSessionInput, remoteStatus } from './session-rows';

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
      statuses: { e: { status: 'needs-attention', timestamp: 0 }, d: { status: 'working', timestamp: 0 } },
    });
    expect(rows.map((r) => r.id)).toEqual(['e', 'b', 'd', 'a', 'c']);
  });

  it('ignores a leftover status file of a session that is not running', () => {
    const [row] = buildRemoteRows({
      sessions: [s('a', 1)],
      titles: new Map(),
      liveIds: new Set(),
      statuses: { a: { status: 'needs-attention', timestamp: 5 } },
    });
    expect(row.status).toBeNull();
    expect(row.live).toBe(false);
    expect(row.lastActivity).toBe(1);
  });

  it('keeps hook statuses when the process list is unknown', () => {
    const at = Math.floor(Date.now() / 1000) - 5;
    const [row] = buildRemoteRows({
      sessions: [s('a', 1)],
      titles: {},
      liveIds: null,
      statuses: { a: { status: 'working', timestamp: at } },
    });
    expect(row.live).toBeNull();
    expect(row.status).toBe('working');
    expect(row.lastActivity).toBe(at * 1000);
  });

  it('uses the custom title, else the first prompt; shows non-anchor accounts', () => {
    const rows = buildRemoteRows({
      sessions: [s('a', 2), s('b', 1, { accountLabel: 'work', accountIsAnchor: false })],
      titles: new Map([['a', 'Renamed']]),
      liveIds: new Set(),
      statuses: {},
    });
    expect(rows[0]).toMatchObject({ title: 'Renamed', titled: true, account: '' });
    expect(rows[1]).toMatchObject({ title: 'first b', titled: false, account: 'work' });
  });

  it('one row per session id', () => {
    const rows = buildRemoteRows({
      sessions: [s('a', 2), s('a', 1)],
      titles: new Map(),
      liveIds: null,
      statuses: {},
    });
    expect(rows).toHaveLength(1);
  });
});

describe('remoteStatus', () => {
  const now = Date.parse('2026-12-31T08:00:00Z');
  const ago = (minutes: number) => now / 1000 - minutes * 60;

  it('says what the dot in the window says, for the row and the conversation alike', () => {
    const entries = {
      fresh: { status: 'working', timestamp: ago(1) },
      // A usage limit stopped it at one in the morning, and no hook told.
      stopped: { status: 'working', timestamp: ago(7 * 60) },
      long: { status: 'working', timestamp: ago(40), busy: true },
      asks: { status: 'needs-attention', timestamp: ago(7 * 60) },
      rests: { status: 'idle', timestamp: ago(3) },
    };
    const phone = Object.fromEntries(Object.keys(entries).map((id) => [id, remoteStatus(entries, id, true, now)]));
    expect(phone).toEqual({ fresh: 'working', stopped: 'idle', long: 'working', asks: 'needs-attention', rests: 'idle' });
    expect(phone).toEqual(Object.fromEntries(Object.entries(entries).map(([id, e]) => [id, dotStatus(e, now / 1000)])));
  });

  it('nothing for a session without an entry, or one that does not run', () => {
    expect(remoteStatus({}, 'a', true, now)).toBeNull();
    expect(remoteStatus({ a: { status: 'working', timestamp: ago(1) } }, 'a', false, now)).toBeNull();
  });
});

describe('clip', () => {
  it('collapses whitespace and caps length', () => {
    expect(clip('a\n\n  b')).toBe('a b');
    expect(clip('x'.repeat(10), 5)).toBe('xxxx…');
  });
});
