import { beforeEach, describe, expect, it } from 'vitest';

import { createKeptReport } from './kept-report';

let now: number;
let looks: { resolve: (report: string) => void; reject: (err: Error) => void }[];
let ask: () => Promise<string | null>;
const settle = () => new Promise((done) => setImmediate(done));

beforeEach(() => {
  now = 0;
  looks = [];
  ask = createKeptReport({
    collect: () => new Promise<string>((resolve, reject) => looks.push({ resolve, reject })),
    ttlMs: 8_000,
    keepMs: 60_000,
    now: () => now,
  });
});
const first = async () => {
  const answer = ask();
  looks[0].resolve('one');
  expect(await answer).toBe('one');
};

describe('createKeptReport', () => {
  it('one look for everybody within the time, and nobody waits for the next', async () => {
    await first();
    now = 7_999;
    expect(await ask()).toBe('one');
    expect(looks).toHaveLength(1);
    now = 8_000;
    expect(await ask()).toBe('one');
    expect(looks).toHaveLength(2);
    looks[1].resolve('two');
    await settle();
    expect(await ask()).toBe('two');
  });

  it('after a night the first answer is a new one, not that of the evening', async () => {
    await first();
    now = 8 * 3_600_000;
    const answer = ask();
    looks[1].resolve('morning');
    expect(await answer).toBe('morning');
  });

  it('looks that fail keep the last answer for a minute, and then it is not known', async () => {
    await first();
    for (now = 10_000; now < 60_000; now += 10_000) {
      expect(await ask()).toBe('one');
      looks[looks.length - 1].reject(new Error('ps timed out'));
      await settle();
    }
    now = 70_000;
    const answer = ask();
    looks[looks.length - 1].reject(new Error('ps timed out'));
    expect(await answer).toBeNull();
  });
});
