import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UsageAnswer, UsageReading } from '../cli/usage-reading';
import { elementsOf, textOf } from '../switcher/test-elements';
import { renderHook } from '../test-utils/render-hook';
import { limitNotices, stoppedByLimit, whenText } from './usage-line';
import { LOOK_EVERY_MS, UsageLine, useUsageReadings } from './UsageLine';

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
  });
});

describe('stoppedByLimit', () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const said = (reset: string) => `You've hit your weekly limit · resets ${reset} (${zone})`;

  it('until when it is stopped; after that, that it only waits for a word', () => {
    expect(stoppedByLimit(said('2:20pm'), at(23, 11), NOW)).toMatchObject({ over: false, text: 'limit until 14:20' });
    expect(stoppedByLimit(said('Dec 24 at 3pm'), at(23, 11), NOW)?.text).toBe(`limit until ${whenText(at(24, 15), NOW)}`);
    const over = stoppedByLimit(said('11am'), at(23, 9), NOW);
    expect(over).toMatchObject({ over: true, text: 'limit over since 11:00' });
    expect(over?.tip).toContain('waits for a word from you');
  });

  it('a stop of last week is no news', () => {
    expect(stoppedByLimit(said('11am'), at(20, 9), NOW)).toBeNull();
  });

  it('without a time that is certain it claims none', () => {
    expect(stoppedByLimit("You've hit your spend limit · resets soon", at(23, 11), NOW)?.text).toBe('stopped by a limit');
    expect(stoppedByLimit(said('2:20pm'), 0, NOW)?.text).toBe('stopped by a limit');
  });

  it('only Claude Code’s own sentence, not a reply about limits', () => {
    expect(stoppedByLimit('The message says "You\'ve hit your weekly limit".', at(23, 11), NOW)).toBeNull();
    expect(stoppedByLimit(undefined, at(23, 11), NOW)).toBeNull();
  });
});

describe('UsageLine', () => {
  it('is not there while no account is near a limit', () => {
    expect(UsageLine({ readings: [reading({ percent: 10 })], now: NOW })).toBeNull();
    const node = UsageLine({ readings: [reading()], now: NOW });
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
});
