import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UsageAnswer, UsageReading } from '../cli/usage-reading';
import { elementsOf, textOf } from '../switcher/test-elements';
import { renderHook } from '../test-utils/render-hook';
import type { TurnEnd } from '../cli/turn-end';
import { limitNotices, LimitStop, limitStopOf, saysLimit, stopNotice, whenText } from './usage-line';
import { LOOK_EVERY_MS, StopMark, UsageNotices, useLimitStops, useNow, useUsageReadings } from './UsageLine';

// Local wall time, as the person reads it.
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
const NOW = at(23, 12);
const MIN = 60_000;
const reading = (over: Partial<UsageReading> = {}): UsageReading => ({
  account: 'main', kind: 'seven_day', percent: 93, resetsAt: at(24, 16), at: NOW - 2 * MIN, ageMs: 2 * MIN, stale: false, ...over,
});
const texts = (...r: UsageReading[]) => limitNotices(r, NOW).map((n) => n.text);

describe('limitNotices', () => {
  it('says nothing of an account that is not near, or of which nothing is known', () => {
    expect(texts(reading({ percent: 79.9 }))).toEqual([]);
    expect(limitNotices(null, NOW)).toEqual([]);
  });

  it('near: how much, which limit, when it ends', () => {
    expect(texts(reading())).toEqual(['main: weekly limit 93% used, resets Thu, Dec 24 16:00']);
    expect(texts(reading({ kind: 'five_hour', percent: 80, resetsAt: at(23, 14, 20) }))).toEqual(['main: 5-hour limit 80% used, resets 14:20']);
    expect(texts(reading({ kind: 'seven_day_opus', resetsAt: null }))).toEqual(['main: seven day opus limit 93% used']);
  });

  it('99.7% is not "100%", which would read as reached', () => {
    expect(texts(reading({ percent: 99.7 }))[0]).toContain('99% used');
  });

  it('one line per account: a reached limit before a near one; of two reached ones the one that ends last', () => {
    const five = reading({ kind: 'five_hour', percent: 100, resetsAt: at(23, 14, 20) });
    expect(texts(reading({ percent: 99 }), five)).toEqual(['main: 5-hour limit reached, resets 14:20']);
    expect(texts(five, reading({ percent: 100 }))).toEqual(['main: weekly limit reached, resets Thu, Dec 24 16:00']);
    expect(texts(five, reading({ account: 'work' }))).toHaveLength(2);
  });

  it('an old reading is a lower bound, and says so; one past its reset says nothing', () => {
    expect(texts(reading({ stale: true, at: NOW - 180 * MIN }))[0]).toContain('at least 93% used');
    expect(limitNotices([reading({ stale: true, at: NOW - 180 * MIN })], NOW)[0].tip).toContain('read 3 h ago');
    expect(texts(reading({ resetsAt: NOW - 1 }))).toEqual([]);
    // One that does not say when it ends: at the latest after its length.
    const old = (hours: number, kind: string) => texts(reading({ kind, resetsAt: null, at: NOW - hours * 60 * MIN, stale: true }));
    expect([old(4, 'five_hour').length, old(6, 'five_hour').length, old(100, 'seven_day').length, old(25, 'other').length]).toEqual([1, 0, 1, 0]);
  });
});

describe('a session stopped by a limit', () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const end = (reset: string, when: number): TurnEnd => ({ kind: 'error', entrypoint: 'cli', limit: true, at: when, text: `You've hit your weekly limit · resets ${reset} (${zone})\nmore` });
  const notice = (reset: string, when: number) => stopNotice(limitStopOf(end(reset, when)) as LimitStop, NOW);

  it('until when it is stopped; after that, that it only waits for a word', () => {
    expect(notice('2:20pm', at(23, 11))).toMatchObject({ over: false, text: 'limit until 14:20' });
    expect(notice('Dec 24 at 3pm', at(23, 11))?.text).toBe(`limit until ${whenText(at(24, 15), NOW)}`);
    const over = notice('11am', at(23, 9));
    expect(over).toMatchObject({ over: true, text: 'limit over since 11:00' });
    expect(over?.tip).toContain('waits for a word from you');
    expect(over?.tip).not.toContain('more');
  });

  it('counts from when Claude Code said it: "2:20pm" of yesterday is not today’s', () => {
    expect(notice('2:20pm', at(22, 11))?.text).toBe(`limit over since ${whenText(at(22, 14, 20), NOW)}`);
  });

  it('a stop of last week is no news, with a time and without one', () => {
    expect(notice('11am', at(20, 9))).toBeNull();
    const unsure = (when: number) => stopNotice({ text: "You've hit your spend limit", at: when, resetAt: null }, NOW);
    expect(unsure(at(22, 13))?.text).toBe('stopped by a limit');
    expect(unsure(at(20, 9))).toBeNull();
  });

  it('only when the transcript ends with it', () => {
    expect(limitStopOf({ kind: 'text', entrypoint: 'cli', at: NOW, text: "You've hit your weekly limit" })).toBeNull();
    expect(limitStopOf({ kind: 'tool', entrypoint: 'cli', at: NOW, name: 'Bash', input: {} })).toBeNull();
    expect(limitStopOf({ ...end('2pm', NOW), limit: false } as TurnEnd)).toBeNull();
    expect(limitStopOf(null)).toBeNull();
  });

  it('which rows are asked about', () => {
    expect(saysLimit("You've hit your 5-hour limit · resets 9pm (UTC)")).toBe(true);
    expect(saysLimit('It says "You\'ve hit your weekly limit".')).toBe(false);
    expect(saysLimit(undefined)).toBe(false);
  });
});

describe('UsageNotices', () => {
  it('is not there while no account is near a limit', () => {
    expect(UsageNotices({ readings: [reading({ percent: 10 })], now: NOW })).toBeNull();
    const node = UsageNotices({ readings: [reading()], now: NOW });
    expect(textOf(node)).toContain('main: weekly limit 93% used');
    expect(elementsOf(node).some((e) => String(e.props['data-tip']).includes('by every session together'))).toBe(true);
  });
});

describe('useUsageReadings', () => {
  let hidden = false;
  let listeners: (() => void)[] = [];
  const read = vi.fn(async (): Promise<UsageAnswer> => ({ readings: [reading()], warnings: [] }));
  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    listeners = [];
    read.mockClear();
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {
      get hidden() { return hidden; },
      addEventListener: (_: string, l: () => void) => listeners.push(l),
      removeEventListener: (_: string, l: () => void) => { listeners = listeners.filter((x) => x !== l); },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const tick = (h: { run: (f: () => unknown) => Promise<void> }, ms: number) => h.run(() => vi.advanceTimersByTimeAsync(ms));

  it('looks when the list is seen and once a minute, not in a hidden window or another tab', async () => {
    const h = await renderHook((p: { on: boolean }) => useUsageReadings(read, p.on), { on: false });
    await tick(h, 3 * LOOK_EVERY_MS);
    expect(read).not.toHaveBeenCalled();
    await h.rerender({ on: true });
    await tick(h, LOOK_EVERY_MS);
    expect(read).toHaveBeenCalledTimes(2);
    expect(h.current).toHaveLength(1);
    hidden = true;
    await tick(h, 3 * LOOK_EVERY_MS);
    expect(read).toHaveBeenCalledTimes(2);
    hidden = false;
    await h.run(() => listeners.forEach((l) => l()));
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('a look that failed changes nothing', async () => {
    const h = await renderHook((p: { on: boolean }) => useUsageReadings(read, p.on), { on: true });
    read.mockRejectedValueOnce(new Error('gone'));
    await tick(h, LOOK_EVERY_MS);
    expect(h.current).toHaveLength(1);
  });

  it('the time moves on by itself', async () => {
    vi.setSystemTime(NOW);
    const h = await renderHook(() => useNow(), undefined);
    await tick(h, LOOK_EVERY_MS);
    expect(h.current).toBe(NOW + LOOK_EVERY_MS);
  });

  it('asks main about the rows whose last reply is that sentence, and again when one of them changes', async () => {
    const stop: LimitStop = { text: 'x', at: NOW, resetAt: null };
    const ask = vi.fn(async (l: { sessionId: string }[]) => Object.fromEntries(l.map((x) => [x.sessionId, stop])));
    const rows = [{ sessionId: 'a', project: '/w/a' }, { sessionId: 'b', project: '/w/b', accountLabel: 'work' }];
    const said = "You've hit your weekly limit · resets 9pm (UTC)";
    type P = { replies: Record<string, string>; status?: string; fetches?: number };
    const h = await renderHook((p: P) => useLimitStops(ask, rows, p.replies, p.status ? { b: p.status } : {}, p.fetches ?? 0), { replies: { a: 'done' } } as P);
    expect(ask).not.toHaveBeenCalled();
    await h.rerender({ replies: { a: 'done', b: said } });
    expect(ask).toHaveBeenCalledWith([{ sessionId: 'b', project: '/w/b', accountLabel: 'work' }]);
    expect(h.current).toEqual({ b: stop });
    await h.rerender({ replies: { a: 'done!', b: said } });
    expect(ask).toHaveBeenCalledTimes(1);
    ask.mockResolvedValue({});
    await h.rerender({ replies: { a: 'done!', b: said }, status: 'idle' });
    expect(h.current).toEqual({});
    await h.rerender({ replies: { a: 'done!', b: said }, status: 'idle', fetches: 1 });
    expect(ask).toHaveBeenCalledTimes(3);
  });
});
