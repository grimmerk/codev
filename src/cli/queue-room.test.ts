import { describe, expect, it } from 'vitest';

import {
  isReading,
  mostTogether,
  nextReadingIn,
  noRoomNow,
  Reading,
  ROOM,
  withReading,
} from './queue-room';

const NOW = 10_000_000;
const GB = 1024;
/** A Mac with 32 GB and 10 cores on which nothing is short: 7 of them idle. */
const reading = (more: Partial<Reading> = {}): Reading => {
  const at = more.at ?? NOW;
  return {
    at,
    swapUsedMb: 2 * GB,
    physicalMb: 32 * GB,
    level: 1,
    cores: 10,
    cpuIdleMs: 7 * at,
    cpuMs: 10 * at,
    ...more,
  };
};
const ran = (ms: number, name = 'shop') => ({
  name,
  program: 'yarn',
  runsSince: NOW - ms,
});
const long = [ran(10 * 60_000)];
/** With the look before them, unless they bring one. */
const why = (...readings: Reading[]) =>
  noRoomNow(
    readings.length > 1
      ? readings
      : [
          { ...readings[0], at: NOW - 15_000, ...cpuAt(NOW - 15_000) },
          ...readings,
        ],
    long,
    NOW,
  );
const cpuAt = (at: number) => ({ cpuIdleMs: 7 * at, cpuMs: 10 * at });

describe('noRoomNow: is there room for one more', () => {
  it('has room while little is swapped out, whatever macOS calls it', () => {
    expect(why(reading())).toBeUndefined();
    // Level 2 alone says nothing: it is there more than half of the time.
    expect(why(reading({ level: 2 }))).toBeUndefined();
  });

  it('has none from 40% of the memory on, or when macOS calls it critical', () => {
    expect(why(reading({ swapUsedMb: 14 * GB }))).toBe(
      'waits for memory: 14 GB swapped out',
    );
    expect(why(reading({ swapUsedMb: 12.9 * GB }))).toContain('13 GB');
    expect(why(reading({ level: 4 }))).toBe(
      'waits for memory: macOS calls it critical, 2.0 GB swapped out',
    );
  });

  it('between 25% and 40% wants a calm macOS and a swap that stays as it is', () => {
    const now = reading({ swapUsedMb: 9 * GB });
    expect(why(now)).toBeUndefined();
    expect(why({ ...now, level: 2 })).toBe(
      'waits for memory: 9.0 GB swapped out, and macOS warns',
    );
  });

  it('has none while swap grows, also when there is little of it', () => {
    const at = (ago: number, gb: number) =>
      reading({ at: NOW - ago, swapUsedMb: gb * GB });
    expect(why(at(45_000, 1), at(15_000, 2.8), at(0, 3))).toBe(
      'waits for memory: 3.0 GB swapped out, 2.0 GB of it in the last 45 s',
    );
    expect(why(at(45_000, 3), at(0, 3.1))).toBeUndefined(); // that is noise
    expect(why(at(90_000, 1), at(15_000, 3), at(0, 3))).toBeUndefined(); // that was before
    expect(why(at(45_000, 5), at(0, 3))).toBeUndefined(); // it shrinks
  });

  it('wants three idle cores between the two looks', () => {
    const before = reading({ at: NOW - 20_000 });
    const idle = (cores: number) => ({
      ...reading(),
      cpuIdleMs: before.cpuIdleMs + cores * 20_000,
    });
    expect(why(before, idle(3))).toBeUndefined();
    expect(why(before, idle(2.6))).toBe('waits for CPU: 2.6 of 10 cores idle');
    // A CPU that says nothing is not idle.
    expect(why(before, { ...before, at: NOW })).toContain('waits for CPU');
  });

  it('wants two looks, and not one right after the other', () => {
    const next = 'waits for the next look at memory and CPU';
    expect(noRoomNow([reading()], long, NOW)).toBe(next);
    expect(why(reading({ at: NOW - 1000 }), reading())).toBe(next);
    expect(why(reading({ at: NOW - 90_000 }), reading())).toBe(next);
  });

  it('waits until the newest command has shown its size, with a look taken after that', () => {
    const running = (ms: number) => [...long, ran(ms, 'new')];
    expect(noRoomNow([reading()], running(20_000), NOW)).toBe(
      'waits to see what new (yarn) needs, started 20 s ago',
    );
    const late = running(ROOM.settleMs + 1000);
    const early = [40_000, 20_000, 2000].map((ago) =>
      reading({ at: NOW - ago }),
    );
    expect(noRoomNow(early, late, NOW)).toBe(
      'waits for the next look at memory and CPU',
    );
    expect(noRoomNow([...early, reading()], late, NOW)).toBeUndefined();
    // Short is short: that is said at once.
    expect(
      noRoomNow([reading({ swapUsedMb: 14 * GB })], running(20_000), NOW),
    ).toContain('14 GB');
  });

  it('has none when it does not know: no reading, an old one, one from the future', () => {
    const at = (...agos: number[]) =>
      agos.map((ago) => reading({ at: NOW - ago }));
    for (const readings of [
      [],
      at(ROOM.freshMs + 20_000, ROOM.freshMs + 1),
      at(-1000, -20_000),
    ])
      expect(noRoomNow(readings, long, NOW)).toBe(
        'waits for the next look at memory and CPU',
      );
    expect(noRoomNow(at(40_000, 20_000), long, NOW)).toBeUndefined();
  });
});

describe('nextReadingIn: who looks, and when', () => {
  const next = (ahead: number, last: Reading[], running = long) =>
    nextReadingIn(last, running, ahead, NOW);

  it('is the first in line every 15 s; the others only when it does not', () => {
    expect(next(0, [])).toBe(0);
    expect(next(0, [reading({ at: NOW - 15_000 })])).toBe(0);
    expect(next(0, [reading({ at: NOW - 5000 })])).toBe(10_000);
    expect(next(1, [reading({ at: NOW - 15_000 })])).toBe(5000);
    expect(next(1, [reading({ at: NOW - 20_000 })])).toBe(0);
  });

  it('is due at once when the newest command has had its time', () => {
    const newest = (ms: number) => [ran(ROOM.settleMs - ms)];
    expect(next(0, [reading()], newest(4000))).toBe(4000);
    expect(next(0, [reading({ at: NOW - 1000 })], newest(0))).toBe(0);
    expect(next(0, [reading()], newest(0))).toBe(15_000);
  });
});

describe('the readings that are kept', () => {
  it('are those of two minutes, by time, without any from the future', () => {
    const at = [130_000, 30_000, 60_000, -5000].map((ago) =>
      reading({ at: NOW - ago }),
    );
    expect(withReading(at, reading()).map((r) => NOW - r.at)).toEqual([
      60_000, 30_000, 0,
    ]);
  });

  it('are whole', () => {
    expect(isReading(reading())).toBe(true);
    expect(isReading({ ...reading(), cpuMs: null })).toBe(false);
    expect(isReading({ at: 1 })).toBe(false);
    expect(isReading(null)).toBe(false);
  });
});

describe('mostTogether', () => {
  it('is a third of the cores, and two on a small Mac', () => {
    expect([4, 8, 10, 14, 24].map(mostTogether)).toEqual([2, 2, 3, 4, 8]);
  });
});
