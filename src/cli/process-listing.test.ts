/**
 * The shared process listing (session-self.ts): one `ps` for every caller
 * within its time to live, one run for every caller while it is in flight,
 * and never a failed listing kept as the answer.
 */
import { describe, expect, it } from 'vitest';

import {
  createSharedListing,
  ListingRun,
  readProcessesAsync,
} from './session-self';

const LINE_A = '  800     1 Sun Nov  1 10:00:00 2026     /usr/local/bin/claude';
const LINE_B = '  801   800 Sun Nov  1 10:05:00 2026     /bin/zsh';
const OK: ListingRun = { stdout: `${LINE_A}\n${LINE_B}\n`, error: null };

/** A runner whose runs the test settles by hand, with the clock it controls. */
const harness = () => {
  let clock = 1000;
  const pending: ((r: ListingRun) => void)[] = [];
  const timeouts: number[] = [];
  const run = (timeoutMs: number) =>
    new Promise<ListingRun>((resolve) => {
      timeouts.push(timeoutMs);
      pending.push(resolve);
    });
  const listing = createSharedListing(run, 2000, () => clock);
  return {
    listing,
    timeouts,
    runs: () => timeouts.length,
    settle: (r: ListingRun) => (pending.shift() as (r: ListingRun) => void)(r),
    advance: (ms: number) => {
      clock += ms;
    },
  };
};

const flush = () => new Promise((r) => setImmediate(r));

describe('createSharedListing', () => {
  it('answers every caller within the time to live from one run', async () => {
    const h = harness();
    const first = h.listing(10000);
    h.settle(OK);
    expect(await first).toBe(OK);
    await flush();
    h.advance(1999);
    expect(await h.listing(10000)).toBe(OK);
    expect(h.runs()).toBe(1);
  });

  it('runs again once the listing is older than the time to live', async () => {
    const h = harness();
    const first = h.listing(10000);
    h.settle(OK);
    await first;
    await flush();
    h.advance(2000);
    const second = h.listing(5000);
    expect(h.runs()).toBe(2);
    expect(h.timeouts).toEqual([10000, 5000]);
    h.settle(OK);
    await second;
  });

  it('ages a listing from when its run started, not when it ended', async () => {
    const h = harness();
    const first = h.listing(10000);
    h.advance(1500); // the run itself took 1.5 s
    h.settle(OK);
    await first;
    await flush();
    h.advance(600); // 2.1 s after it started, 0.6 s after it ended
    void h.listing(10000);
    expect(h.runs()).toBe(2);
  });

  it('joins a run in flight instead of starting another', async () => {
    const h = harness();
    const a = h.listing(10000);
    const b = h.listing(2000);
    const c = h.listing(10000, { maxAgeMs: 0 });
    expect(h.runs()).toBe(1);
    h.settle(OK);
    expect(await Promise.all([a, b, c])).toEqual([OK, OK, OK]);
  });

  it('never keeps a failed or empty listing', async () => {
    const h = harness();
    const failed: ListingRun = { stdout: '', error: { killed: true } };
    const empty: ListingRun = { stdout: '\n', error: null };
    const a = h.listing(10000);
    h.settle(failed);
    expect(await a).toBe(failed);
    await flush();
    const b = h.listing(10000);
    expect(h.runs()).toBe(2);
    h.settle(empty);
    await b;
    await flush();
    const c = h.listing(10000);
    expect(h.runs()).toBe(3);
    h.settle(OK);
    await c;
  });

  it('maxAgeMs 0 skips the kept listing', async () => {
    const h = harness();
    const a = h.listing(10000);
    h.settle(OK);
    await a;
    await flush();
    const fresh = h.listing(10000, { maxAgeMs: 0 });
    expect(h.runs()).toBe(2);
    h.settle(OK);
    await fresh;
  });

  it('a run that rejects is a failed listing, not a rejection', async () => {
    const listing = createSharedListing(() => Promise.reject(new Error('boom')), 2000);
    const got = await listing(1000);
    expect(got.stdout).toBe('');
    expect(got.error).not.toBeNull();
  });

  it('clear drops the kept listing and a run still in flight', async () => {
    const h = harness();
    const a = h.listing(10000);
    h.listing.clear();
    h.settle(OK); // the run from before the clear ends after it
    await a;
    await flush();
    void h.listing(10000);
    expect(h.runs()).toBe(2);
  });
});

describe('readProcessesAsync on a shared listing', () => {
  const with_ = (run: ListingRun) => createSharedListing(async () => run, 2000);

  it('returns only the asked pids, parsed as readProcesses parses them', async () => {
    const got = await readProcessesAsync([801, 999], 1000, { listing: with_(OK) });
    expect(got.failed).toBe(false);
    expect([...got.processes.keys()]).toEqual([801]);
    expect(got.processes.get(801)).toEqual({
      pid: 801,
      ppid: 800,
      startUtc: 'Sun Nov 1 10:05:00 2026',
      command: '/bin/zsh',
    });
  });

  it('a listing that failed or listed nothing is a failure, never "none is running"', async () => {
    for (const run of [
      { stdout: LINE_A, error: { killed: true } },
      { stdout: '', error: null },
    ] as ListingRun[]) {
      const got = await readProcessesAsync([800], 1000, { listing: with_(run) });
      expect(got.failed).toBe(true);
    }
  });

  it('asks nothing for no pids', async () => {
    let asked = 0;
    const listing = createSharedListing(async () => {
      asked++;
      return OK;
    }, 2000);
    expect(await readProcessesAsync([], 1000, { listing })).toEqual({
      processes: new Map(),
      failed: false,
    });
    expect(asked).toBe(0);
  });
});
