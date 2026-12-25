import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readAwayPulls, readAwaySessions } from '../away-service';
import { composeNow, nowJson, NowInputs, NowSession } from '../cli/now';
import type { PullState } from '../cli/pr-state';
import type { SessionFacts } from '../cli/session-facts';
import { isClaudeRow, ListViewSession } from '../session-list-view';
import { textOf } from '../switcher/test-elements';
import { renderHook } from '../test-utils/render-hook';
import {
  awayDots, AwayItem, awayMatches, AwayPull, awayRows, AwaySession, AwaySessions, changeWords, composeAway, headingAt, isGood, isTrouble, rowFacts, standWords, summaryWords,
} from './away-view';
import { AwayRowLines } from './AwayRowLines';
import { AwayApi, awayEmptyMessage, CHOOSE_MS, FRESH_MS, KEEP_PULLS_MS, useAwayView } from './use-away-view';

const NOW = Date.parse('2026-12-25T08:00:00Z');
const HOUR = 3600_000;
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

const facts = (over: Partial<NonNullable<AwaySession['facts']>> = {}): NonNullable<AwaySession['facts']> => ({
  tests: null, commits: [], prs: [], files: 0, lastTurnEnd: iso(1), says: null, ...over,
});
const session = (sessionId: string, over: Partial<AwaySession> = {}): AwaySession => ({
  agent: 'claude', sessionId, title: `Title ${sessionId}`, account: 'home', projectPath: '/w/shop', live: true, lastActivity: iso(1),
  asks: null, limitResetsAt: null, seen: false, facts: facts(), ...over,
});
const asks = (hoursAgo: number, kind = 'question') => ({ kind, text: 'Shall I publish it?', since: iso(hoursAgo) });
const report = (sessions: AwaySessions['sessions'], over: Partial<AwaySessions> = {}): AwaySessions => ({
  at: iso(0), since: iso(4), sinceWhy: 'last-break', sessions, warnings: [], ...over,
});
const pull = (number: number, over: Partial<AwayPull> = {}): AwayPull => ({
  repo: 'acme/shop', number, title: `Change ${number}`, url: `https://github.com/acme/shop/pull/${number}`, state: 'open', draft: false, mergeable: 'yes',
  decision: null, openThreads: 0, bots: [], ci: { state: 'passed', failed: [] }, changes: [], ...over,
});
const shape = (v: ReturnType<typeof composeAway>) => v.sections.map((s) => [s.name, s.items.map((i) => i.sessionId)]);
const none = () => ({ isActive: false });

describe('composeAway', () => {
  it('begins with what needs the user, and leaves out sessions where nothing happened', () => {
    const v = composeAway(report({ working: [session('w')], finished: [session('f')], waiting: [session('q', { asks: asks(1) })], idle: [session('i')], ended: [session('e')], stopped: [session('s', { asks: asks(2, 'error') })] }), null, false);
    expect(shape(v)).toEqual([['waiting', ['q']], ['stopped', ['s']], ['finished', ['f']], ['ended', ['e']], ['working', ['w']]]);
  });

  it('counts a question from before the time instead of listing it as new', () => {
    const v = composeAway(report({ waiting: [session('new', { asks: asks(1) }), session('old', { asks: asks(5) }), session('no time', { asks: { ...asks(1), since: null }, facts: null, lastActivity: null })] }), null, false);
    expect(shape(v)).toEqual([['waiting', ['new', 'no time']]]);
    expect(v.earlier).toBe(1);
  });

  it('folds what the user has answered since, never a session that works', () => {
    const r = report({ finished: [session('a', { seen: true }), session('b')], working: [session('w', { seen: true })] });
    expect(shape(composeAway(r, null, false))).toEqual([['finished', ['b']], ['working', ['w']]]);
    expect(composeAway(r, null, false).seen).toBe(1);
    expect(shape(composeAway(r, null, true))[0]).toEqual(['finished', ['a', 'b']]);
  });

  it('lists the pull requests something happened to; not known is null, not none', () => {
    const changed = pull(1, { state: 'merged', changes: [{ what: 'merged', at: iso(1) }] });
    expect(composeAway(report({}), null, false).pulls).toBeNull();
    expect(composeAway(report({}), [changed, pull(2)], false)).toMatchObject({ pulls: [{ number: 1 }], openPulls: 1 });
  });

  it('has the pull requests without the sessions, and only what happened since the time', () => {
    const merged = pull(1, { state: 'merged', changes: [{ what: 'merged', at: iso(5) }] });
    const red = pull(2, { changes: [{ what: 'red', at: iso(1) }, { what: 'commented', at: iso(6), by: 'ana' }] });
    expect(composeAway(null, [merged, red], false)).toMatchObject({ sections: [], pulls: [{ number: 1 }, { number: 2 }] });
    // An older answer under a newer time: what lies before it is no news.
    const v = composeAway(report({}), [merged, red], false);
    expect(v.pulls?.map((p) => [p.number, p.changes.map((c) => c.what)])).toEqual([[2, ['red']]]);
    expect(summaryWords(null, v)).toBe('1 went red');
  });

  it('reads what the command prints', () => {
    const f: SessionFacts = { turns: 1, lastTurnEnd: NOW - HOUR, commits: [{ sha: 'a1', branch: 'x', at: NOW - HOUR }], pushes: 1, prs: [{ url: pull(7).url, number: 7, actions: ['created'], at: NOW - HOUR }], tests: { runner: 'vitest', result: 'passed', summary: '3 passed (3)', at: NOW - HOUR, editedAfter: false }, files: 2, wroteAt: 0, didAt: NOW - HOUR, says: { text: 'Done.', recap: true, at: NOW - HOUR }, partial: false };
    const s: NowSession = { agent: 'claude', sessionId: 'a', title: 'A', account: 'home', projectPath: '/p', live: true, background: false, status: 'idle', lastActivity: NOW - HOUR, sendTo: null, facts: f };
    const p: PullState = { ...pull(7), changes: undefined, ci: { state: 'failed', failed: ['test'], at: NOW - HOUR }, reviews: [], headSha: 'h', mergedAt: 0, closedAt: 0, updatedAt: NOW } as unknown as PullState;
    const input: NowInputs = { at: NOW, since: NOW - 4 * HOUR, sinceWhy: 'asked', back: 0, sessions: [s], waiting: [], prs: [p], allPrs: true, usage: null, machine: null, skipped: [], warnings: [] };
    const printed = JSON.parse(JSON.stringify(nowJson(composeNow(input))));
    const v = composeAway(printed, printed.prs, false);
    expect(shape(v)).toEqual([['finished', ['a']]]);
    expect(rowFacts(v.sections[0].items[0], printed.prs)).toEqual(['3 tests passed', '1 commit', '2 files edited', '#7 red: test']);
    expect(summaryWords(printed, v)).toBe('1 commit · 1 went red');
  });
});

describe('rows', () => {
  const v = composeAway(report({ waiting: [session('q', { asks: asks(1) })], finished: [session('f'), session('f', { account: 'office' })] }), null, false);
  const loaded = [{ sessionId: 'f', accountLabel: 'home', projectName: 'mine', project: '/w/shop' }] as ListViewSession[];

  it('uses the row the list has, of the same account, and makes one for the rest', () => {
    const rows = awayRows(v, loaded, none);
    expect(rows.map((r) => [r.sessionId, r.accountLabel, r.projectName])).toEqual([['q', 'home', 'shop'], ['f', 'home', 'mine'], ['f', 'office', 'shop']]);
    // Not a row of "Waiting for you": `d` and ✓ must not act on it.
    expect(rows.every((r) => !r.__waiting && r.__away)).toBe(true);
  });
  it('a Codex thread is a Codex row, which no Claude action takes, and is not sent away to a list without it', () => {
    const codex = session('c', { agent: 'codex', codexHome: '/h/.codex', status: 'active', facts: null, asks: { kind: 'prompt', text: 'waits for your approval', since: iso(9) } });
    const composed = composeAway(report({ waiting: [codex] }), null, false);
    expect([shape(composed), composed.earlier]).toEqual([[['waiting', ['c']]], 0]);
    // Also when the list has a Claude row with that id.
    const [row] = awayRows(composed, [{ sessionId: 'c', accountLabel: 'home', projectName: 'x', project: '/x' }] as ListViewSession[], none);
    expect(row.__codex).toMatchObject({ sessionId: 'c', home: '/h/.codex', running: 'yes', status: 'needs-attention' });
    expect([isClaudeRow(row), row.isActive, !!row.__away]).toEqual([false, true, true]);
    expect(awayDots([row, ...awayRows(v, [], none)])).toEqual({ c: 'needs-attention' });
    const item = composed.sections[0].items[0];
    expect([awayMatches(item, 'is:codex', { isLive: true }), awayMatches(v.sections[1].items[0], 'is:codex', { isLive: true })]).toEqual([true, false]);
  });
  it('has a heading over the first row of each section only', () => {
    const rows = awayRows(v, [], none);
    expect(rows.map((_, n) => headingAt(rows, n))).toEqual([{ label: 'Ask you something', count: 1 }, { label: 'Finished', count: 2 }, null]);
    expect(headingAt(loaded, 0)).toBeNull();
  });
  it('is found by its title, its question and its own words', () => {
    const [q] = v.sections[0].items;
    const is = { isLive: true };
    expect([awayMatches(q, 'publish', is), awayMatches(q, 'title', is), awayMatches(q, 'nowhere', is)]).toEqual([true, true, false]);
  });
});

describe('the words on a row', () => {
  it('a Codex thread whose state could not be told does not read as finished', () => {
    const [i] = composeAway(report({ finished: [session('c', { agent: 'codex', live: null, facts: null })] }), null, false).sections[0].items;
    expect(rowFacts(i, null)).toEqual(['not known whether it still runs']);
  });
  const item = (over: Partial<AwaySession> = {}): AwayItem => ({ ...session('a', over), section: 'finished', time: NOW - HOUR });
  const opened = { url: pull(7).url, number: 7, actions: ['created'] };

  it('says what the session did to a pull request until GitHub has said how it stands', () => {
    const i = item({ facts: facts({ prs: [opened, { url: pull(8).url, number: 8, actions: [] }] }) });
    expect(rowFacts(i, null)).toEqual(['#7 opened']);
    // Recorded with a number only: what it did, never the state of another repository's #7.
    expect(rowFacts(item({ facts: facts({ prs: [{ url: null, number: 7, actions: ['merged'] }] }) }), [pull(7, { state: 'open' })])).toEqual(['#7 merged']);
    expect(rowFacts(i, [pull(7, { state: 'merged' }), pull(8, { ci: { state: 'failed', failed: ['lint'] }, openThreads: 2 })])).toEqual(['#7 merged', '#8 red: lint, 2 open threads']);
  });
  it('marks trouble only for what went wrong', () => {
    for (const bad of ['tests FAILED (1 failed)', '#8 red: lint', '#9 conflicts, draft', 'went red: test', 'ana asks for changes']) expect([bad, isTrouble(bad), isGood(bad)]).toEqual([bad, true, false]);
    for (const fine of ['3 tests passed', '#7 merged', '2 commits', 'merged', 'approved by ana']) expect([fine, isTrouble(fine)]).toEqual([fine, false]);
    // Passed, but not as the files are now: no green.
    expect([isGood('3 tests passed'), isGood('3 tests passed, files edited since')]).toEqual([true, false]);
  });
  it('keeps the words of the session apart from what was recorded', () => {
    const text = textOf(AwayRowLines({ item: item({ facts: facts({ commits: [{}, {}], says: { text: 'Everything works.', recap: true } }) }), pulls: null, now: NOW }));
    expect(text).toBe('1 h ago · 2 commitsrecap, its own words: Everything works.');
  });
  it('shows the question instead of the last words', () => {
    const asking = { ...item({ asks: asks(1), facts: facts({ says: { text: 'Shall I publish it?', recap: false } }) }), section: 'waiting' as const };
    expect(textOf(AwayRowLines({ item: asking, pulls: null, now: NOW }))).toBe('asks  Shall I publish it?1 h ago');
  });
  it('a merged pull request is merged, whatever was said on the way', () => {
    const changes = [{ what: 'red', at: iso(2) }, { what: 'commented', at: iso(1), by: 'bot' }];
    const red = { ci: { state: 'failed' as const, failed: ['test'] }, openThreads: 2, changes };
    expect(changeWords(pull(1, red))).toEqual(['went red: test', 'review by bot']);
    // How it stands is not said twice.
    expect(standWords(pull(1, red))).toEqual(['2 open threads']);
    const merged = pull(1, { ...red, state: 'merged', changes: [...changes, { what: 'merged', at: iso(0) }] });
    expect([changeWords(merged), standWords(merged)]).toEqual([['merged'], []]);
  });
});

describe('the service', () => {
  it('asks for one half at a time, and hands a time on as it is', async () => {
    const run = vi.fn(async () => JSON.stringify({ sessions: {}, prs: [], warnings: [] }));
    await readAwaySessions(run, null);
    await readAwayPulls(run, '4h');
    expect(run.mock.calls).toEqual([[['now', '--only', 'sessions']], [['now', '--only', 'prs', '--since', '4h']]]);
  });
  it('null is a failure with its reason, never an empty list', async () => {
    expect(await readAwayPulls(async () => JSON.stringify({ prs: null, warnings: ['pull requests: not logged in'] }), null)).toEqual({ ok: false, message: 'pull requests: not logged in' });
    expect(await readAwaySessions(async () => '{"error":"x"}', null)).toMatchObject({ ok: false });
    expect(await readAwaySessions(async () => Promise.reject(new Error('no codev command\nstack')), null)).toEqual({ ok: false, message: 'no codev command' });
  });
});

describe('useAwayView', () => {
  let stored: string | null;
  beforeEach(() => {
    stored = null;
    vi.useFakeTimers({ now: NOW });
    vi.stubGlobal('window', { localStorage: { getItem: () => stored }, addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('document', { hidden: false });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mount = async (api: Partial<AwayApi> = {}) => {
    const sessions = vi.fn(async (_since: string | null) => ({ ok: true as const, value: report({ finished: [session('a')] }) }));
    const pulls = vi.fn(async (_since: string | null) => ({ ok: true as const, value: { prs: [pull(1)], warnings: [] as string[] } }));
    let props = { onSessionsTab: true, shownKey: 0, scopeKey: 'all', searching: false };
    const h = await renderHook((p: typeof props) => useAwayView({ sessions, pulls, ...api }, p), props);
    const set = async (over: Partial<typeof props>) => {
      props = { ...props, ...over };
      await h.rerender(props);
    };
    return { h, sessions, pulls, set };
  };

  it('is off until it is turned on, and then only a chip: nothing is read before it is opened', async () => {
    const { h, sessions, set } = await mount();
    expect(h.current.showChip).toBe(false);
    await set({ shownKey: 1 });
    expect(sessions).not.toHaveBeenCalled();
    stored = 'on';
    expect((await mount()).h.current.showChip).toBe(true);
  });

  it('reads when it opens; again when the window comes back after a while, not at once', async () => {
    const { h, sessions, set } = await mount();
    await h.run(() => h.current.show());
    expect(sessions).toHaveBeenCalledTimes(1);
    expect(shape(h.current.view!)).toEqual([['finished', ['a']]]);
    await set({ shownKey: 1 });
    await h.run(() => vi.advanceTimersByTimeAsync(10 * FRESH_MS));
    expect(sessions).toHaveBeenCalledTimes(1); // no timer
    vi.stubGlobal('document', { hidden: true });
    await set({ shownKey: 2 });
    expect(sessions).toHaveBeenCalledTimes(1);
    vi.stubGlobal('document', { hidden: false });
    await set({ shownKey: 3 });
    expect(sessions).toHaveBeenCalledTimes(2);
  });

  it('shows the sessions while GitHub still thinks', async () => {
    let answer: (a: any) => void = () => undefined;
    const { h } = await mount({ pulls: () => new Promise((r) => (answer = r)) });
    await h.run(() => h.current.show());
    expect(shape(h.current.view!)).toEqual([['finished', ['a']]]);
    expect([h.current.pulls, h.current.scanning]).toEqual([null, true]);
    await h.run(() => answer({ ok: false, message: 'not logged in' }));
    expect([h.current.pulls, h.current.pullsError, h.current.scanning]).toEqual([null, 'not logged in', false]);
  });

  it('never shows the answer for another time, and does not wait for it', async () => {
    const answers: [string | null, (a: any) => void][] = [];
    const sessions = vi.fn((since: string | null) => new Promise<any>((r) => answers.push([since, r])));
    const { h } = await mount({ sessions });
    await h.run(() => h.current.show());
    await h.run(() => h.current.choose('4h'));
    await h.run(() => h.current.choose('24h'));
    // "Look again" meanwhile is the same look.
    await h.run(() => h.current.refresh());
    await h.run(() => vi.advanceTimersByTimeAsync(CHOOSE_MS));
    // At once, not after the slow one; and only the last time clicked.
    expect(answers.map(([since]) => since)).toEqual([null, '24h']);
    await h.run(() => answers[1][1]({ ok: true, value: report({ finished: [session('right')] }) }));
    await h.run(() => answers[0][1]({ ok: true, value: report({ finished: [session('wrong')] }) }));
    expect(shape(h.current.view!)).toEqual([['finished', ['right']]]);
    expect(h.current.scanning).toBe(false);
  });

  it('a time chosen and the view left at once: nobody is asked, and the next opening asks', async () => {
    const { h, sessions, pulls } = await mount();
    await h.run(() => h.current.show());
    await h.run(() => h.current.choose('4h'));
    await h.run(() => h.current.leave());
    await h.run(() => vi.advanceTimersByTimeAsync(2 * CHOOSE_MS));
    expect([sessions.mock.calls.length, pulls.mock.calls.length, h.current.scanning]).toEqual([1, 1, false]);
    await h.run(() => h.current.show());
    expect(sessions.mock.calls.map(([since]) => since)).toEqual([null, '4h']);
  });

  it('nobody is asked for a chosen time while the window is hidden', async () => {
    const { h, sessions, set } = await mount();
    await h.run(() => h.current.show());
    await h.run(() => h.current.choose('4h'));
    vi.stubGlobal('document', { hidden: true });
    await h.run(() => vi.advanceTimersByTimeAsync(2 * CHOOSE_MS));
    expect(sessions).toHaveBeenCalledTimes(1);
    vi.stubGlobal('document', { hidden: false });
    await set({ shownKey: 1 });
    expect(sessions).toHaveBeenLastCalledWith('4h');
  });

  it('shows the pull requests when only the sessions could not be read', async () => {
    const changed = pull(1, { changes: [{ what: 'red', at: iso(1) }] });
    const { h } = await mount({ sessions: async () => ({ ok: false, message: 'timed out' }), pulls: async () => ({ ok: true, value: { prs: [changed], warnings: [] } }) });
    await h.run(() => h.current.show());
    expect(h.current).toMatchObject({ error: 'timed out', view: { sections: [], pulls: [{ number: 1 }] } });
    expect(awayEmptyMessage(h.current, false)).toMatch(/could not be read/);
  });

  it('drops an answer of the old time that comes right after the click', async () => {
    let answer: (a: any) => void = () => undefined;
    const { h } = await mount({ sessions: (since) => new Promise((r) => (since === null ? (answer = r) : undefined)) });
    await h.run(() => h.current.show());
    await h.run(() => h.current.choose('24h'));
    await h.run(() => answer({ ok: true, value: report({ finished: [session('old time')] }) }));
    expect([h.current.report, h.current.scanning]).toEqual([null, true]);
  });

  it('a window that comes back during a look starts no second one', async () => {
    const answers: ((a: any) => void)[] = [];
    const sessions = vi.fn(() => new Promise<any>((r) => answers.push(r)));
    const { h, set } = await mount({ sessions });
    await h.run(() => h.current.show());
    vi.setSystemTime(NOW + 2 * FRESH_MS);
    await set({ shownKey: 1 });
    await h.run(() => h.current.refresh());
    await h.run(() => answers[0]({ ok: true, value: report({ finished: [session('a')] }) }));
    expect(sessions).toHaveBeenCalledTimes(1);
  });

  it('old pull requests say so when GitHub fails, and go after an hour', async () => {
    let fail = false;
    const { h } = await mount({ pulls: async () => (fail ? { ok: false, message: 'offline' } : { ok: true, value: { prs: [pull(1)], warnings: [] } }) });
    await h.run(() => h.current.show());
    expect([h.current.pulls?.length, h.current.pullsFrom]).toEqual([1, 0]);
    fail = true;
    vi.setSystemTime(NOW + KEEP_PULLS_MS / 2);
    await h.run(() => h.current.refresh());
    expect([h.current.pulls?.length, h.current.pullsFrom, h.current.pullsError]).toEqual([1, NOW, 'offline']);
    vi.setSystemTime(NOW + KEEP_PULLS_MS + 1);
    await h.run(() => h.current.refresh());
    expect([h.current.pulls, h.current.view?.pulls, h.current.pullsFrom]).toEqual([null, null, 0]);
  });

  it('a look that fails keeps the last list and says so', async () => {
    let fail = false;
    const { h } = await mount({ sessions: async () => (fail ? { ok: false, message: 'no answer' } : { ok: true, value: report({ finished: [session('a')] }) }) });
    await h.run(() => h.current.show());
    fail = true;
    await h.run(() => h.current.refresh());
    expect(h.current.error).toBe('no answer');
    expect(shape(h.current.view!)).toEqual([['finished', ['a']]]);
  });

  it('another scope leaves it, and an empty list says why it is empty', async () => {
    const { h, set } = await mount({ sessions: async () => ({ ok: true, value: report({ finished: [session('a', { seen: true })] }) }) });
    await h.run(() => h.current.show());
    expect(awayEmptyMessage(h.current, false)).toMatch(/you have been/);
    await set({ searching: true });
    expect(shape(h.current.view!)).toEqual([['finished', ['a']]]);
    await set({ scopeKey: 'live' });
    expect(h.current.active).toBe(false);
  });
});
