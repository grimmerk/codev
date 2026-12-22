import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from './render-hook';

beforeEach(() => {
  vi.stubGlobal('window', {});
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('renderHook', () => {
  it('shows a stale closure: a mount-once listener keeps the first render', async () => {
    let fire = () => undefined as void;
    const seen: number[][] = [];
    const h = await renderHook(
      ({ step }: { step: number }) => {
        const [count, setCount] = useState(0);
        const latest = useRef(count);
        useEffect(() => {
          latest.current = count;
        }, [count]);
        useEffect(() => {
          fire = () => {
            seen.push([step, count, latest.current]);
          };
        }, []);
        return { count, add: () => setCount((c) => c + step) };
      },
      { step: 2 },
    );
    await h.run(() => h.current.add());
    await h.rerender({ step: 5 });
    await h.run(() => h.current.add());
    expect(h.current.count).toBe(7);
    fire();
    // Props and state of the first render; the ref is read when it fires.
    expect(seen).toEqual([[2, 0, 7]]);
  });

  it('a handler of an old render sees that render', async () => {
    const h = await renderHook(() => {
      const [n, setN] = useState(0);
      return { n, next: () => setN(n + 1) };
    }, undefined);
    await h.run(() => h.renders[0].next());
    await h.run(() => h.renders[0].next());
    expect(h.current.n).toBe(1);
  });

  it('runs cleanups when dependencies change and on unmount, once each', async () => {
    const log: string[] = [];
    const h = await renderHook(
      ({ id }: { id: string }) => {
        useEffect(() => {
          log.push(`on ${id}`);
          return () => {
            log.push(`off ${id}`);
          };
        }, [id]);
      },
      { id: 'a' },
    );
    await h.rerender({ id: 'a' });
    await h.rerender({ id: 'b' });
    expect(log).toEqual(['on a', 'off a', 'on b']);
    await h.unmount();
    expect(log).toEqual(['on a', 'off a', 'on b', 'off b']);
  });

  it('waits for a promise started in an effect', async () => {
    const h = await renderHook(() => {
      const [v, setV] = useState('');
      useEffect(() => {
        void Promise.resolve('loaded').then(setV);
      }, []);
      return v;
    }, undefined);
    expect(h.renders[0]).toBe('');
    expect(h.current).toBe('loaded');
  });
});
