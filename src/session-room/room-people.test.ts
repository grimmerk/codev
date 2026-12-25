import { describe, expect, it } from 'vitest';

import type { ListViewSession, LiveRowInfo } from '../session-list-view';
import type { WaitingItem } from '../waiting-view/waiting-view';
import { chairOrder, daysOf, lookOf, PeopleFacts, personKey, roomPeople } from './room-people';
import { lookKey, wentElsewhere } from './use-session-room';

const NOW = Date.parse('2026-12-25T10:00:00Z');
const sec = (minutesAgo: number) => NOW / 1000 - minutesAgo * 60;
const live = (pid: number, over: Partial<LiveRowInfo> = {}): LiveRowInfo => ({ pid, rssKb: 1, tty: 'ttys001', uptimeSec: 100, registered: true, ...over });
const row = (sessionId: string, over: Partial<ListViewSession> = {}): ListViewSession => ({ sessionId, projectName: 'acme-shop', accountLabel: 'main', isActive: true, ...over });
const facts = (over: Partial<PeopleFacts> = {}): PeopleFacts => ({
  titles: {}, statuses: {}, entries: {}, liveBySession: {}, terminalGone: new Set(), items: [], lookedAt: NOW, ...over,
});
const asks = (sessionId: string, account: string): WaitingItem => ({
  kind: 'question', text: 'Shall I?', context: '', since: new Date(NOW - 60_000).toISOString(), putAway: false,
  session: { sessionId, title: '', account, projectPath: '/work/acme-shop' },
});
const one = (s: ListViewSession, f: Partial<PeopleFacts>) => roomPeople([s], facts(f), NOW)[0];

describe('roomPeople', () => {
  it('says what the dot says, with the time of the entry it comes from', () => {
    expect(one(row('a'), { statuses: { a: 'idle' }, entries: { a: { status: 'idle', timestamp: sec(12) } } }).is).toMatchObject({ pose: 'done', words: 'its turn ended 12 min ago' });
  });

  it('a dot that is idle only because nothing was heard: no time is claimed', () => {
    // The entry still says working, from 25 minutes ago (session-dot-status.ts).
    expect(one(row('a'), { statuses: { a: 'idle' }, entries: { a: { status: 'working', timestamp: sec(25) } } }).is).toMatchObject({ pose: 'asleep', words: 'idle' });
  });

  it('a second process of a session here already gets no pose from the first one', () => {
    const second = row('a', { __live: live(77), __liveExtra: true });
    const f = { statuses: { a: 'working' }, entries: { a: { status: 'working', timestamp: sec(1) } } };
    expect(one(row('a'), f).is.pose).toBe('typing');
    expect(one(second, f).is.pose).toBe('reading');
    expect(personKey(second)).toBe('live:77');
    expect(personKey(row('a'))).toBe('a');
  });

  it('two accounts, one session id: the question goes to the one that asked', () => {
    const f = { statuses: { a: 'idle' }, items: [asks('a', 'work')] };
    expect(one(row('a', { accountLabel: 'work' }), f).is.pose).toBe('hand-up');
    expect(one(row('a', { accountLabel: 'main' }), f).is.pose).not.toBe('hand-up');
  });

  it('a session whose terminal is closed is a ghost, and its status is not repeated', () => {
    const p = one(row('a'), { statuses: { a: 'needs-attention' }, terminalGone: new Set(['a']) });
    expect(p).toMatchObject({ ghost: true, is: { pose: 'reading' } });
  });

  it('a Codex thread wears dungarees, in a colour of its own account', () => {
    const codex = row('t', { accountLabel: undefined, __codex: { sessionId: 't', account: 'main', lastActivityMs: NOW - 60_000 } });
    const [p, q] = roomPeople([codex, row('a')], facts({ statuses: { t: 'idle', a: 'idle' } }), NOW);
    expect([p.account, q.account]).toEqual(['main (Codex)', 'main']);
    const looks = { sessions: { t: 3, a: 15 }, accounts: { 'main (Codex)': 1, main: 0 } };
    expect(lookOf(p, looks)).toMatchObject({ species: 'bear', coat: 0, dungarees: true });
    expect(lookOf(q, looks)).toMatchObject({ species: 'bear', coat: 1, dungarees: false });
    expect(p.is).toMatchObject({ pose: 'done' });
  });

  it('whole days only', () => {
    expect([daysOf({ uptime: 86_399 }), daysOf({ uptime: 3 * 86_400 })]).toEqual([0, 3]);
  });
});

describe('chairOrder', () => {
  const p = (id: string, uptimeSec: number) => roomPeople([row(id)], facts({ liveBySession: { [id]: live(1, { uptimeSec }) } }), NOW)[0];

  it('whoever has a chair keeps it; new ones sit down after them', () => {
    const first = chairOrder([], [p('b', 50), p('a', 900), p('c', 300)]);
    expect(first).toEqual(['a', 'c', 'b']);
    // The list has another order now, one left, and an older one was found.
    expect(chairOrder(first, [p('d', 9000), p('b', 60), p('a', 910)])).toEqual(['a', 'b', 'd']);
  });
});

describe('when the room looks, and when it closes', () => {
  it('a session that begins to work starts no look; one that stops does', () => {
    const idle = lookKey({ a: 'idle', b: 'working' }, { a: { timestamp: 5 }, b: { timestamp: 6 } });
    expect(lookKey({ a: 'idle', b: 'working' }, { a: { timestamp: 5 }, b: { timestamp: 9 } })).toBe(idle);
    expect(lookKey({ a: 'idle', b: 'idle' }, { a: { timestamp: 5 }, b: { timestamp: 9 } })).not.toBe(idle);
    // The same dot, but a turn passed in between.
    expect(lookKey({ a: 'idle', b: 'working' }, { a: { timestamp: 8 }, b: { timestamp: 6 } })).not.toBe(idle);
  });

  it('another scope turned on closes it, one turned off does not', () => {
    expect(wentElsewhere([], ['pinned'])).toBe(true);
    expect(wentElsewhere(['saved list', 'pinned'], ['pinned'])).toBe(false);
    expect(wentElsewhere(['pinned'], ['pinned'])).toBe(false);
  });
});
