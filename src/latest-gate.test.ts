import { describe, expect, it } from 'vitest';

import { createLatestGate } from './latest-gate';

/** A request whose answer arrives when `settle` is called, in any order. */
const deferred = <T>() => {
  let settle!: (v: T) => void;
  const promise = new Promise<T>((r) => (settle = r));
  return { promise, settle };
};

describe('createLatestGate', () => {
  it('applies only the latest of two overlapping answers, whatever order they arrive in', async () => {
    const gate = createLatestGate();
    const applied: string[] = [];
    const run = (p: Promise<string>) => {
      const isLatest = gate.next();
      return p.then((v) => {
        if (isLatest()) applied.push(v);
      });
    };
    const older = deferred<string>();
    const newer = deferred<string>();
    const a = run(older.promise);
    const b = run(newer.promise);
    newer.settle('new live set');
    older.settle('old live set'); // arrives last, must not win
    await Promise.all([a, b]);
    expect(applied).toEqual(['new live set']);
  });

  it('a lone request is the latest; each gate counts on its own', () => {
    const one = createLatestGate();
    const other = createLatestGate();
    const isLatest = one.next();
    other.next();
    expect(isLatest()).toBe(true);
    one.next();
    expect(isLatest()).toBe(false);
  });
});
