import { describe, expect, it } from 'vitest';

import { limitReset } from './usage-limit';

// The sentences are Claude Code's, read in transcripts of 2026-12.
const spend = (reset: string) => `You've hit your individual spend limit · run /usage-credits to ask your admin for a higher limit · your ${reset}`;
const at = (iso: string) => Date.parse(iso);
const iso = (text: string, since: string) => {
  const r = limitReset(text, at(since));
  return r?.at == null ? null : new Date(r.at).toISOString();
};

describe('limitReset', () => {
  it('a date and an hour, in the zone named', () => {
    expect(iso("You've hit your weekly limit · resets Nov 19 at 3pm (Asia/Taipei)", '2026-11-17T01:00:00Z')).toBe('2026-11-19T07:00:00.000Z');
    expect(iso(spend('weekly limit resets Dec 23 at 6am (Asia/Taipei)'), '2026-12-18T01:00:00Z')).toBe('2026-12-22T22:00:00.000Z');
    expect(iso("You've hit your weekly limit · resets Jan 2 at 12am (UTC)", '2026-12-30T01:00:00Z')).toBe('2027-01-02T00:00:00.000Z');
  });

  it('a date with a year, should Claude Code write one', () => {
    expect(iso("You've hit your weekly limit · resets Jan 2, 2027 at 3am (UTC)", '2026-12-30T01:00:00Z')).toBe('2027-01-02T03:00:00.000Z');
  });

  it('without a date, the next such time after the message', () => {
    expect(iso(spend('5-hour limit resets 9:10pm (Asia/Taipei)'), '2026-12-20T10:00:00Z')).toBe('2026-12-20T13:10:00.000Z');
    expect(iso(spend('5-hour limit resets 2:10am (Asia/Taipei)'), '2026-12-20T15:00:00Z')).toBe('2026-12-20T18:10:00.000Z');
    expect(iso("You've hit your weekly limit · resets 3pm (America/New_York)", '2026-12-20T21:00:00Z')).toBe('2026-12-21T20:00:00.000Z');
    // Over the night the clocks change in New York (Nov 1, 2026).
    expect(iso("You've hit your weekly limit · resets 3pm (America/New_York)", '2026-10-31T20:00:00Z')).toBe('2026-11-01T20:00:00.000Z');
  });

  it('gives the words to show first', () => {
    expect(limitReset(spend('weekly limit resets Dec 23 at 6am (Asia/Taipei)'), 1)?.phrase).toBe('weekly limit resets Dec 23 at 6am');
    expect(limitReset("You've hit your weekly limit · resets 3pm (Asia/Taipei)", 1)?.phrase).toBe('resets 3pm');
    expect(limitReset('limit reached', 1)).toBeNull();
  });

  it('an hour that a clock change makes twice, or skips, is not certain', () => {
    expect(iso('limit · resets Nov 1 at 1:30am (America/New_York)', '2026-10-31T12:00:00Z')).toBeNull();
    expect(iso('limit · resets Mar 14 at 2:30am (America/New_York)', '2027-03-12T12:00:00Z')).toBeNull();
    expect(iso('limit · resets Nov 1 at 3:30am (America/New_York)', '2026-10-31T12:00:00Z')).toBe('2026-11-01T08:30:00.000Z');
  });

  it('is not certain: no time given back', () => {
    const t = '2026-12-20T10:00:00Z';
    for (const text of [
      'limit · resets 3pm (Mars/Base)', 'limit · resets 13pm (UTC)', 'limit · resets Foo 3 at 3pm (UTC)',
      'limit · resets Dec 10 at 3pm (UTC)', // before the message, and the next one is a year away
      'a resets 3pm (UTC) and b resets 4pm (UTC)',
    ]) {
      expect(limitReset(text, at(t))).toMatchObject({ at: null });
    }
    expect(limitReset('limit · resets 3pm (UTC)', null)?.at).toBeNull();
  });
});
