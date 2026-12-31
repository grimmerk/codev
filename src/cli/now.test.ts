import { describe, expect, it } from 'vitest';

import {
  composeNow, factPhrases, lastBreak, nowJson, NowInputs, NowSession, parseSince, pullPhrases, renderNow,
} from './now';
import type { PullState } from './pr-state';
import type { SessionFacts } from './session-facts';

const NOW = new Date(2026, 11, 25, 11, 30).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const SINCE = NOW - 4 * HOUR;

const facts = (over: Partial<SessionFacts> = {}): SessionFacts => ({
  turns: 1, lastTurnEnd: NOW - HOUR, commits: [], pushes: 0, prs: [], tests: null, files: 0, wroteAt: 0, didAt: NOW - HOUR, says: null, partial: false, ...over,
});
const session = (id: string, over: Partial<NowSession> = {}): NowSession => ({
  agent: 'claude', sessionId: id, title: id, account: 'home', projectPath: '/p', live: true, background: false, status: 'idle',
  lastActivity: NOW - HOUR, sendTo: null, facts: null, ...over,
});
const pull = (number: number, over: Partial<PullState> = {}): PullState => ({
  repo: 'acme/shop', number, title: `Change ${number}`, url: `https://github.com/acme/shop/pull/${number}`, state: 'open', draft: false,
  mergeable: 'yes', openThreads: 0, ci: { state: 'passed', failed: [], at: NOW - HOUR }, bots: [], decision: null, reviews: [], headSha: 'a',
  mergedAt: 0, closedAt: 0, updatedAt: NOW - HOUR, ...over,
});
const inputs = (over: Partial<NowInputs> = {}): NowInputs => ({
  at: NOW, since: SINCE, sinceWhy: 'last-break', back: 0, sessions: [], waiting: [], prs: [], allPrs: true, usage: null, machine: null, skipped: [], warnings: [], ...over,
});
const asks = (id: string, kind: string, text = 'Shall I publish it?', since = NOW - 20 * MIN) => ({ kind, text, since, sessionId: id, account: 'home' });
const groups = (i: Partial<NowInputs>) =>
  Object.fromEntries(Object.entries(composeNow(inputs(i)).sessions ?? {}).map(([g, l]) => [g, l.map((s) => s.sessionId)]));

describe('composeNow', () => {
  it('puts every session in one group, by what the user would want to know first', () => {
    const sessions = [
      session('asking', { facts: facts() }),
      session('limited', { facts: facts() }),
      session('broken'),
      session('busy', { status: 'busy', facts: facts() }),
      session('done', { facts: facts() }),
      session('quiet'),
      session('old turn', { facts: facts({ turns: 0, lastTurnEnd: 0, didAt: 0 }) }),
      session('interrupted', { facts: facts({ turns: 0, lastTurnEnd: 0 }) }),
      session('cut off'),
      session('gone', { live: false, status: null, facts: facts() }),
      session('only renamed', { live: false, status: null, facts: facts({ turns: 0, lastTurnEnd: 0, didAt: 0 }) }),
      session('gone, unread', { live: false, status: null }),
      session('codex', { agent: 'codex', status: 'active' }),
      session('codex done', { agent: 'codex' }),
      session('codex quiet', { agent: 'codex', lastActivity: SINCE - 1 }),
      session('codex unsure', { agent: 'codex', live: null, status: null }),
    ];
    const waiting = [asks('asking', 'question'), asks('limited', 'usage-limit'), asks('broken', 'error'), asks('cut off', 'cut-off')];
    expect(groups({ sessions, waiting })).toEqual({
      waiting: ['asking'], stopped: ['limited', 'broken', 'cut off'], working: ['busy', 'codex'], 
      finished: ['done', 'interrupted', 'codex done', 'codex unsure'], idle: ['quiet', 'old turn', 'codex quiet'], ended: ['gone', 'gone, unread'],
    });
  });

  it('a kind of waiting it does not know is still shown as waiting', () => {
    expect(groups({ sessions: [session('a')], waiting: [asks('a', 'something-new')] }).waiting).toEqual(['a']);
  });

  it('does not give one account the question of another with the same session id', () => {
    const two = [session('a'), session('a', { account: 'office' })];
    const r = composeNow(inputs({ sessions: two, waiting: [asks('a', 'question')] }));
    expect(r.sessions?.waiting.map((s) => s.account)).toEqual(['home']);
    expect(r.sessions?.idle.map((s) => s.account)).toEqual(['office']);
  });

  it('keeps null for what is not known, and says so', () => {
    const failed = composeNow(inputs({ sessions: null, waiting: null, prs: null, warnings: ['pull requests: not logged in'] }));
    expect(failed).toMatchObject({ sessions: null, prs: null, usage: null, warnings: ['pull requests: not logged in'] });
    // The list is there, who waits is not: that must not read as "nobody waits".
    expect(composeNow(inputs({ sessions: [session('a')], waiting: null })).warnings).toEqual([expect.stringContaining('could not be told')]);
  });

  it('knows what the user has seen already', () => {
    const seen = (f: SessionFacts, over: Partial<NowInputs> = {}) =>
      Object.values(composeNow(inputs({ sessions: [session('a', { facts: f })], ...over })).sessions ?? {}).flat()[0].seen;
    // They wrote, and it did nothing after it.
    expect(seen(facts({ wroteAt: NOW - MIN }))).toBe(true);
    // They wrote before the break, and it went on alone.
    expect(seen(facts({ wroteAt: NOW - 2 * HOUR }))).toBe(false);
    // They are back and wrote there: what it does now happens before their eyes.
    const back = NOW - 90 * MIN;
    expect(seen(facts({ wroteAt: NOW - 80 * MIN, didAt: NOW }), { back })).toBe(true);
    expect(seen(facts({ wroteAt: NOW - 2 * HOUR, didAt: NOW }), { back })).toBe(false);
    // But a question it asked since then is a new one.
    expect(seen(facts({ wroteAt: NOW - MIN }), { back, waiting: [asks('a', 'question', 'And now?', NOW)] })).toBe(false);
    expect(seen(facts())).toBe(false);
  });

  it('marks as old what was asked over two days ago and a limit that ended over a day ago', () => {
    const old = (kind: string, text: string, since: number) => {
      const s = composeNow(inputs({ sessions: [session('a')], waiting: [asks('a', kind, text, since)] })).sessions;
      return [...(s?.waiting ?? []), ...(s?.stopped ?? [])][0].old;
    };
    expect(old('question', 'Shall I?', NOW - 47 * HOUR)).toBe(false);
    expect(old('question', 'Shall I?', NOW - 49 * HOUR)).toBe(true);
    const at = Date.UTC(2026, 11, 24, 10);
    const limit = "You've hit your weekly limit · resets Dec 25 at";
    const zone = '(UTC)';
    const now = Date.UTC(2026, 11, 25, 3);
    const holds = (hour: string, later = 0) => composeNow(inputs({ at: now + later, sessions: [session('a')], waiting: [asks('a', 'usage-limit', `${limit} ${hour} ${zone}`, at)] })).sessions?.stopped[0];
    // Over for an hour: it stands still until he writes to it, and he may not know yet.
    expect(holds('2am')).toMatchObject({ old: false, limitResetsAt: Date.UTC(2026, 11, 25, 2) });
    expect(holds('2am', 24 * HOUR)).toMatchObject({ old: true });
    expect(holds('4am')).toMatchObject({ old: false });
  });

  it('joins a pull request to the sessions that touched it', () => {
    const f = facts({ prs: [{ url: pull(7).url, number: 7, actions: ['created'], at: NOW - HOUR }] });
    const r = composeNow(inputs({ sessions: [session('maker', { facts: f }), session('other', { facts: facts() })], prs: [pull(7), pull(8)] }));
    expect(r.prs?.map((p) => p.sessions.map((s) => s.sessionId))).toEqual([['maker'], []]);
  });
});

describe('lastBreak', () => {
  const at = (...minutesAgo: number[]) => minutesAgo.map((m) => NOW - m * MIN);
  it('is the last message when the user is away now', () => {
    expect(lastBreak(at(200, 45, 300), NOW)).toEqual({ since: NOW - 45 * MIN, back: 0, why: 'last-break' });
  });
  it('stays the same while they work through the list after coming back', () => {
    const before = at(500, 480);
    const back = NOW - 12 * MIN;
    expect(lastBreak([...before, back], NOW).since).toBe(NOW - 480 * MIN);
    expect(lastBreak([...before, back, NOW - 5 * MIN, NOW - MIN], NOW)).toEqual({ since: NOW - 480 * MIN, back, why: 'last-break' });
  });
  it('falls back to half a day without any break, and looks no further than a week', () => {
    expect(lastBreak([], NOW)).toEqual({ since: NOW - 12 * HOUR, back: 0, why: 'default' });
    expect(lastBreak([NOW - 9 * 24 * HOUR], NOW).why).toBe('default');
    expect(lastBreak([NOW + HOUR, NOW - 40 * MIN], NOW).since).toBe(NOW - 40 * MIN);
  });
});

describe('parseSince', () => {
  it.each([
    ['90m', 90 * MIN],
    ['8h', 8 * HOUR],
    ['1.5h', 90 * MIN],
    ['2d', 48 * HOUR],
    ['11:00', 30 * MIN],
    ['23:00', 12.5 * HOUR],
  ])('%s', (text, ago) => expect(parseSince(text, NOW)).toBe(NOW - ago));
  it('takes a date, and nothing it would have to guess', () => {
    expect(parseSince('2026-12-25', NOW)).toBe(new Date(2026, 11, 25).getTime()); // midnight here, not in Greenwich
    expect(parseSince('2026-12-25T09:30', NOW)).toBe(new Date(2026, 11, 25, 9, 30).getTime());
    expect(parseSince('2026-12-25T00:00:00Z', NOW)).toBe(Date.UTC(2026, 11, 25));
    for (const bad of ['5', 'yesterday', '25:00', '-3h', '2030-01-01', '']) expect(parseSince(bad, NOW)).toBeNull();
  });
});

describe('the words', () => {
  it('says a test run failed or passed only when that is known', () => {
    const run = { runner: 'vitest', summary: '12 passed (12)', at: NOW, editedAfter: false };
    expect(factPhrases(facts({ tests: { ...run, result: 'passed' } }))).toEqual(['12 tests passed']);
    expect(factPhrases(facts({ tests: { ...run, summary: 'ok. 9 passed; 0 failed', result: 'passed' } }))).toEqual(['9 tests passed']);
    expect(factPhrases(facts({ tests: { ...run, summary: '2 failed | 10 passed (12)', result: 'failed' } }))).toEqual(['tests FAILED (2 failed | 10 passed)']);
    expect(factPhrases(facts({ tests: { ...run, result: 'passed', editedAfter: true } }))[0]).toContain('files edited since');
    expect(factPhrases(facts({ tests: { ...run, summary: '', result: 'unknown' } }))).toEqual([]);
    expect(factPhrases(null)).toEqual([]);
  });
  it('puts what needs a look first in a pull request, and never calls a bot that did not look a reviewer', () => {
    const red = pull(1, {
      ci: { state: 'failed', failed: ['test'], at: NOW }, openThreads: 2, draft: true,
      bots: [{ name: 'CodeRabbit', verdict: 'rate-limited', text: '' }, { name: 'cubic · AI code reviewer', verdict: 'reviewed', text: '' }],
    });
    expect(pullPhrases(red)).toEqual(['red: test', '2 open threads', 'draft', 'CodeRabbit: rate-limited']);
    expect(pullPhrases(pull(2, { ci: { state: 'unknown', failed: [], at: 0 } }))).toEqual(['checks not known']);
    expect(pullPhrases(pull(3, { state: 'merged', ci: { state: 'failed', failed: ['x'], at: 0 } }))).toEqual(['merged']);
  });
});

describe('renderNow', () => {
  it('stays within 40 lines on a very full day, and keeps what needs the user', () => {
    const many = (n: number, prefix: string, over: Partial<NowSession>) => Array.from({ length: n }, (_, k) => session(`${prefix}${k}`, over));
    const f = facts({ says: { text: 'All done.', recap: true, at: NOW } });
    const sessions = [
      ...many(12, 'ask', {}), ...many(9, 'stop', {}), ...many(12, 'work', { status: 'busy' }), ...many(12, 'fin', { facts: f }),
      ...many(9, 'end', { live: false, facts: f }), ...many(9, 'idle', {}),
    ];
    const waiting = [...many(12, 'ask', {}).map((s) => asks(s.sessionId, 'question')), ...many(9, 'stop', {}).map((s) => asks(s.sessionId, 'error'))];
    const red = { state: 'failed' as const, failed: ['test'], at: NOW };
    const lines = renderNow(composeNow(inputs({ sessions, waiting, prs: Array.from({ length: 30 }, (_, k) => pull(k, { ci: red })), warnings: ['a', 'b', 'c', 'd', 'e'] })));
    expect(lines.length).toBeLessThanOrEqual(40);
    expect(lines.join('\n')).toContain('WAITS FOR YOU 12');
    expect(lines.join('\n')).toContain('▸ Shall I publish it?');
    expect(lines.join('\n')).toMatch(/PULL REQUESTS 30 open[\s\S]*\+ \d+ more/);
  });
  it('says of a Codex thread whose state is not known that it is not known', () => {
    const out = renderNow(composeNow(inputs({ sessions: [session('t', { agent: 'codex', live: null, status: null, facts: null })] })));
    expect(out.find((l) => l.includes('codex'))).toContain('not known whether it still runs');
  });
  it('lists the pull requests with news or trouble, news first, and only counts the rest', () => {
    const merged = { state: 'merged' as const, mergedAt: NOW - HOUR };
    const out = renderNow(composeNow(inputs({
      prs: [pull(1), pull(2, { mergeable: 'conflicts' }), pull(3, merged), pull(4, { ci: { state: 'failed', failed: ['test'], at: NOW - HOUR } }), pull(5), pull(6, { ...merged, mergedAt: SINCE - 1 })],
    })));
    expect(out.slice(out.findIndex((l) => l.startsWith('PULL')), -1).map((l) => /#(\d)|^PULL|more/.exec(l)?.[0])).toEqual(['PULL', '#4', '#3', '#2', 'more']);
    expect(out.join('\n')).toContain('2 more open, nothing new');
  });
  it('says "at least" when there are more pull requests than were read', () => {
    expect(renderNow(composeNow(inputs({ prs: [pull(1)], allPrs: false }))).join('\n')).toContain('PULL REQUESTS at least 1 open');
  });
  it('says "not known" for a part that failed and nothing for one that was left out', () => {
    const failed = renderNow(composeNow(inputs({ sessions: null, waiting: null, prs: null, warnings: ['pull requests: x'] }))).join('\n');
    expect(failed).toContain('SESSIONS not known');
    expect(failed).toContain('PULL REQUESTS not known');
    const left = renderNow(composeNow(inputs({ sessions: null, waiting: null, prs: null, skipped: ['sessions', 'prs', 'usage', 'machine'] })));
    expect(left).toHaveLength(1);
  });
  it('prints no control characters out of a title or a question', () => {
    const esc = '\u001b]0;t\u0007';
    const tests = { runner: 'jest', result: 'passed' as const, summary: `3 passed${esc}`, at: NOW, editedAfter: false };
    const r = composeNow(inputs({
      sessions: [session('a', { title: 'x\u001b[31mred' }), session('b', { facts: facts({ tests }) })],
      waiting: [asks('a', 'question', `ok?${esc}`)], prs: [pull(1, { ci: { state: 'failed', failed: [`lint${esc}`], at: NOW } })], warnings: [`x${esc}`],
    }));
    // eslint-disable-next-line no-control-regex
    expect(renderNow(r).join('\n')).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/);
  });
});

describe('nowJson', () => {
  it('writes times as ISO 8601 and an unknown one as null', () => {
    const r = composeNow(inputs({ sessions: [session('a', { lastActivity: 0, facts: facts() })], prs: [pull(1)] }));
    const j = JSON.parse(JSON.stringify(nowJson(r)));
    expect(j.since).toBe(new Date(SINCE).toISOString());
    expect(j.sessions.finished[0]).toMatchObject({ lastActivity: null, facts: { lastTurnEnd: new Date(NOW - HOUR).toISOString(), wroteAt: null } });
    expect(j.prs[0]).toMatchObject({ mergedAt: null, updatedAt: new Date(NOW - HOUR).toISOString() });
  });
});
