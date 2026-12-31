import { describe, expect, it } from 'vitest';

import type { ListViewSession, LiveRowInfo } from '../session-list-view';
import type { WaitingItem } from '../waiting-view/waiting-view';
import { chairOrder, daysOf, lookOf, onlyRunning, PeopleFacts, personKey, roomPeople, stoppedButAsking, whoIsHere } from './room-people';
import { awaitsRead, hasNew, stoppedSince, stopsOf } from './use-session-room';

const NOW = Date.parse('2026-12-25T10:00:00Z');
const sec = (minutesAgo: number) => NOW / 1000 - minutesAgo * 60;
const live = (pid: number, over: Partial<LiveRowInfo> = {}): LiveRowInfo => ({ pid, rssKb: 1, tty: 'ttys001', uptimeSec: 100, registered: true, ...over });
const row = (sessionId: string, over: Partial<ListViewSession> = {}): ListViewSession => ({ sessionId, projectName: 'acme-shop', accountLabel: 'main', isActive: true, ...over });
const facts = (over: Partial<PeopleFacts> = {}): PeopleFacts => ({
  titles: {}, statuses: {}, entries: {}, registered: {}, registeredAt: NOW, liveBySession: {}, terminalGone: new Set(), items: [], lookedAt: NOW, ...over,
});
const asks = (sessionId: string, account: string): WaitingItem => ({
  kind: 'question', text: 'Shall I?', context: '', since: new Date(NOW - 60_000).toISOString(), putAway: false,
  session: { sessionId, title: '', account, projectPath: '/work/acme-shop' },
});
const one = (s: ListViewSession, f: Partial<PeopleFacts>) => roomPeople([s], facts(f), NOW)[0];

describe('roomPeople', () => {
  const reg = (status: string, minutesAgo: number) => ({ name: '', startedAt: NOW - 1e8, status, statusAt: NOW - minutesAgo * 60_000 });

  it('Claude Code’s own word first, then the dot', () => {
    const entries = { a: { status: 'working', timestamp: sec(25) } };
    // A long turn: the dot says idle because its entry is old.
    expect(one(row('a'), { statuses: { a: 'idle' }, entries, registered: { a: reg('busy', 25) } }).is.pose).toBe('typing');
    expect(one(row('a'), { statuses: { a: 'idle' }, entries, registered: { a: reg('idle', 12) } }).is).toMatchObject({ pose: 'done', words: 'its turn ended 12 min ago' });
    // No status in the registration (VS Code): the old entry is no news.
    expect(one(row('a'), { statuses: { a: 'idle' }, entries, registered: { a: { name: '', startedAt: 1 } } }).is.pose).toBe('reading');
  });

  it('the end of a turn that a hook wrote gives the mug, an entry of a scan does not', () => {
    // The registration was read in the same second: it still says how it was hours ago.
    const at = (entry: object) =>
      one(row('a'), {
        statuses: { a: 'idle' },
        entries: { a: { status: 'idle', timestamp: sec(0), ...entry } },
        registered: { a: reg('idle', 180) },
      }).is.pose;
    expect([at({}), at({ scanned: true })]).toEqual(['done', 'asleep']);
    // VS Code: its registration says no status, but when the process started.
    // One that crashed has left its entry to the one that resumes the session.
    const vscode = (startedSecondsAgo: number) =>
      one(row('a'), {
        statuses: { a: 'idle' },
        entries: { a: { status: 'idle', timestamp: sec(5) } },
        registered: {
          a: { name: '', startedAt: NOW - startedSecondsAgo * 1000 },
        },
      }).is.pose;
    expect([vscode(3600), vscode(60)]).toEqual(['done', 'asleep']);
    // The program in the Term tab: ready for its first prompt, or done with a turn.
    expect([at({ state: 'idle' }), at({ state: 'done' })]).toEqual([
      'asleep',
      'done',
    ]);
  });

  it('a second process of a session here already gets no pose from the first one', () => {
    const second = row('a', { __live: live(77), __liveExtra: true });
    const f = { statuses: { a: 'working' }, entries: { a: { status: 'working', timestamp: sec(1) } } };
    expect(one(row('a'), f).is.pose).toBe('typing');
    expect(one(second, f).is.pose).toBe('reading');
    expect(personKey(second)).toBe('live:77');
    expect(personKey(row('a'))).toBe('a');
    // Two processes of a session the list does not know.
    expect(new Set([personKey(row('z', { __live: live(1) })), personKey(row('z', { __live: live(2) }))]).size).toBe(2);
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

describe('who is in the room', () => {
  const rows = [row('a'), row('ended'), row('t', { __codex: { sessionId: 't' } }), row('old', { isActive: false })];

  it('only what runs now: a row that is still lit from the last read is not enough', () => {
    const now = onlyRunning(rows, { a: live(1) });
    expect(now.filter((s) => s.isActive).map((s) => s.sessionId)).toEqual(['a', 't']);
    expect(now.find((s) => s.sessionId === 'ended')).toMatchObject({ isActive: false, activePid: undefined });
  });

  it('is another set when somebody comes or goes, and the same in another order', () => {
    const [a, b] = [row('a'), row('b', { __live: live(7) })];
    expect(whoIsHere([a, b])).toBe(whoIsHere([b, a]));
    expect(whoIsHere([a])).not.toBe(whoIsHere([a, b]));
  });

  it('and a background session that waits for an answer, although its process was stopped', () => {
    const job = (id: string, over: Partial<WaitingItem['session']> = {}, putAway = false): WaitingItem => ({
      ...asks(id, 'main'), putAway, session: { ...asks(id, 'main').session, live: false, background: true, ...over },
    });
    const forgotten = { ...job('forgotten'), since: new Date(NOW - 3 * 86_400_000).toISOString() };
    const found = stoppedButAsking([job('old'), job('a'), job('away', {}, true), job('closed', { background: false }), job('runs', { live: true }), job('unknown'), forgotten], rows, { a: live(1) }, NOW);
    expect(found.map((s) => s.sessionId)).toEqual(['old', 'unknown']);
    expect(found.every((s) => !s.isActive && !s.__waiting)).toBe(true);
    expect(roomPeople(found, facts({ items: [job('old')] }), NOW)[0].is.pose).toBe('hand-up');
  });
});

describe('when the room looks, and when it closes', () => {
  const stops = (dots: Record<string, [string, number]>, regs: Record<string, [string, number]> = {}) =>
    stopsOf(
      Object.fromEntries(Object.entries(dots).map(([id, [s]]) => [id, s])),
      Object.fromEntries(Object.entries(dots).map(([id, [, timestamp]]) => [id, { timestamp }])),
      Object.fromEntries(Object.entries(regs).map(([id, [status, statusAt]]) => [id, { name: '', startedAt: 1, status, statusAt }])),
    );

  it('a session that begins to work starts no look; one that stops does', () => {
    const idle = stops({ a: ['idle', 5], b: ['idle', 6] });
    expect(hasNew(idle, stops({ a: ['idle', 5], b: ['working', 9] }))).toBe(false);
    expect(hasNew(stops({ a: ['idle', 5], b: ['working', 9] }), stops({ a: ['idle', 5], b: ['idle', 12] }))).toBe(true);
    // The same dot, but a turn passed in between.
    expect(hasNew(idle, stops({ a: ['idle', 8], b: ['idle', 6] }))).toBe(true);
  });

  it('a turn that ends at a usage limit starts one, although the dot still says working', () => {
    const during = stops({ a: ['working', 5] }, { a: ['busy', 5] });
    expect(during).toEqual([]);
    expect(hasNew(during, stops({ a: ['working', 5] }, { a: ['idle', 9] }))).toBe(true);
  });

  it('the next read is drawn when a dot is newer than the last one, also when it says the same', () => {
    const names = { a: { name: '', startedAt: 1, status: 'idle', statusAt: 1 } };
    expect(awaitsRead({ a: { timestamp: 100 } }, names, 100_500)).toBe(true);
    expect(awaitsRead({ a: { timestamp: 100 } }, names, 101_000)).toBe(false);
    expect(awaitsRead({ a: {}, b: { timestamp: 999 } }, names, 100_500)).toBe(false);
  });

  it('a look says nothing about a session that stopped after it began', () => {
    const names = (status: string, statusAt: number) => ({ a: { name: '', startedAt: 1, status, statusAt } });
    expect(stoppedSince({}, {}, names('idle', 5000), 6000)).toBe(false);
    expect(stoppedSince({}, {}, names('idle', 7000), 6000)).toBe(true);
    // One that began to work since asks nothing yet.
    expect(stoppedSince({}, {}, names('busy', 7000), 6000)).toBe(false);
    expect(stoppedSince({ b: 'idle' }, { b: { timestamp: 7 } }, {}, 6000)).toBe(true);
    // The registration speaks where there is one: the entry may be from a scan.
    expect(stoppedSince({ a: 'idle' }, { a: { timestamp: 9 } }, names('idle', 5000), 6000)).toBe(false);
  });

  it('one stop is one look, not one for each source', () => {
    expect(stops({ a: ['idle', 5] }, { a: ['idle', 5000] })).toHaveLength(1);
  });

  it('a scope that is turned on or off leads out of the room; leaving a saved list does not', () => {
    const at = (pinned: boolean, list: boolean) => [`pinned ${pinned}`, list && 'saved list'].filter(Boolean) as string[];
    expect(hasNew(at(false, false), at(true, false))).toBe(true);
    expect(hasNew(at(true, false), at(false, false))).toBe(true);
    expect(hasNew(at(false, false), at(false, true))).toBe(true);
    expect(hasNew(at(false, true), at(false, false))).toBe(false);
  });
});
