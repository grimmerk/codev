import { describe, expect, it } from 'vitest';

import type { WaitingItem } from '../waiting-view/waiting-view';
import { DONE_MS, headline, itemFor, poseOf, PoseFacts, span, standOf } from './room-facts';

const NOW = Date.parse('2026-12-25T10:00:00Z');
const MIN = 60_000;
const item = (kind: string, minutesAgo: number, text = 'Shall I open the pull request?', putAway = false): WaitingItem => ({
  kind,
  text,
  context: '',
  since: new Date(NOW - minutesAgo * MIN).toISOString(),
  putAway,
  session: { sessionId: 's1', title: 'cart badge', account: 'main', projectPath: '/work/acme-shop' },
});
const facts = (over: Partial<PoseFacts>): PoseFacts => ({ status: 'idle', statusAt: NOW - 5 * MIN, lookedAt: NOW, terminalGone: false, ...over });
const pose = (over: Partial<PoseFacts>) => poseOf(facts(over), NOW).pose;

describe('poseOf: the pose is true', () => {
  it('a running turn types, and a prompt raises the hand', () => {
    expect(pose({ status: 'working' })).toBe('typing');
    expect(pose({ status: 'needs-attention' })).toBe('hand-up');
  });

  it('an idle session that asks something in plain text raises its hand, with the question', () => {
    const r = poseOf(facts({ item: item('question', 5) }), NOW);
    expect(r).toMatchObject({ pose: 'hand-up', ask: 'Shall I open the pull request?', words: 'asks, for 5 min' });
  });

  it('a look that began before the last change of the session says nothing about it', () => {
    // Answered and finished again: the question was found before that.
    expect(pose({ statusAt: NOW - MIN, lookedAt: NOW - 2 * MIN, item: item('question', 9) })).toBe('done');
    expect(pose({ statusAt: NOW - 2 * MIN, lookedAt: NOW - MIN, item: item('question', 9) })).toBe('hand-up');
  });

  it('an answered session types, although the question is still in the last look', () => {
    expect(pose({ status: 'working', statusAt: NOW - MIN, lookedAt: NOW, item: item('question', 9) })).toBe('typing');
  });

  it('a turn that ended at a usage limit without a word from its hook does not type', () => {
    const limit = item('usage-limit', 2, "You've hit your weekly limit · resets Dec 26 at 6am (UTC)");
    const r = poseOf(facts({ status: 'working', statusAt: NOW - 8 * MIN, item: limit }), NOW);
    expect(r).toMatchObject({ pose: 'stopped', words: 'resets Dec 26 at 6am' });
    expect(r.until).toBe(Date.parse('2026-12-26T06:00:00Z'));
  });

  it('a usage limit that is over does not keep anybody at the hatch', () => {
    const over = item('usage-limit', 600, "You've hit your weekly limit · resets Dec 25 at 6am (UTC)");
    expect(pose({ statusAt: NOW - 600 * MIN, item: over })).toBe('asleep');
  });

  it('a question that was put away does not raise the hand again', () => {
    expect(pose({ item: item('question', 5, 'Shall I?', true) })).toBe('done');
  });

  it('claims nothing where nothing is certain', () => {
    expect(pose({ status: undefined, statusAt: 0 })).toBe('reading');
    expect(pose({ item: item('unsure', 5) })).toBe('reading');
    expect(poseOf(facts({ status: undefined, statusAt: 0, terminalGone: true }), NOW).words).toContain('terminal is closed');
    // A kind of a later version: as if it were not there.
    expect(pose({ item: item('something-new', 5) })).toBe('done');
  });

  it('is asleep half an hour after its turn, or when nobody knows when that was', () => {
    expect(pose({ statusAt: NOW - DONE_MS + MIN })).toBe('done');
    expect(pose({ statusAt: NOW - DONE_MS })).toBe('asleep');
    expect(pose({ statusAt: 0 })).toBe('asleep');
  });
});

describe('words', () => {
  it('spans', () => {
    expect([10_000, 5 * MIN, 59 * MIN, 60 * MIN, 47 * 60 * MIN, 50 * 60 * MIN].map(span)).toEqual(['less than a minute', '5 min', '59 min', '1 h', '47 h', '2 days']);
  });

  it('those that need the user come first, and none is said too', () => {
    expect(headline(['asleep', 'hand-up', 'typing', 'typing'])).toBe('1 needs you · 2 working · 1 idle');
    expect(headline(['stopped'])).toBe('nobody needs you · 1 at a usage limit');
  });

  it('places: a raised hand at the desk, a usage limit at the hatch', () => {
    expect([standOf('hand-up'), standOf('stopped'), standOf('done')]).toEqual(['front', 'hatch', 'seat']);
  });
});

describe('itemFor', () => {
  it('two accounts with one session id: the row’s own account', () => {
    const other = { ...item('question', 1), session: { ...item('question', 1).session, account: 'work' } };
    expect(itemFor([other, item('error', 1)], 's1', 'main')?.kind).toBe('error');
    expect(itemFor([other], 's1', 'main')).toBeUndefined();
    expect(itemFor([other], 's1', undefined)).toBe(other);
  });
});
