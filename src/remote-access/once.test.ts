import { describe, expect, it, vi } from 'vitest';

import { createOnce } from './once';

describe('createOnce', () => {
  it('runs a named try once, and gives its answer again, also while it is on its way', async () => {
    const once = createOnce<number>();
    let done: (n: number) => void;
    const run = vi.fn(() => new Promise<number>((r) => (done = r)));
    const both = [once('attempt-1', run), once('attempt-1', run)];
    done!(7);
    expect(await Promise.all(both)).toEqual([7, 7]);
    expect(await once('attempt-1', run)).toBe(7);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs another try, one without a usable name, and one that broke', async () => {
    const once = createOnce<number>();
    const run = vi.fn(async () => 1);
    await once('attempt-1', run);
    for (const name of ['attempt-2', undefined, undefined, 'short', 'a b c d e f', { a: 1 }]) await once(name, run);
    expect(run).toHaveBeenCalledTimes(7);
    await expect(once('attempt-3', async () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await once('attempt-3', run)).toBe(1);
  });

  it('forgets the oldest', async () => {
    const once = createOnce<number>(2);
    const run = vi.fn(async () => 1);
    for (const n of [1, 2, 3, 3, 1]) await once(`attempt-${n}`, run);
    expect(run).toHaveBeenCalledTimes(4);
  });
});
