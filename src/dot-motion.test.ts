import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DOT_TICK_MS, dotFrame, moveDots } from './dot-motion';

/** The parts of a page that `moveDots` uses. */
const page = () => {
  const listeners: Record<string, Set<() => void>> = {};
  const on = (type: string, fn: () => void) => (listeners[type] ??= new Set()).add(fn);
  const off = (type: string, fn: () => void) => listeners[type]?.delete(fn);
  const media = { matches: false, addEventListener: (_: string, fn: () => void) => on('media', fn), removeEventListener: (_: string, fn: () => void) => off('media', fn) };
  const dots: { dataset: { moves: string }; style: Record<string, string> }[] = [];
  const state = { hidden: false, focus: true };
  const doc = {
    get hidden() {
      return state.hidden;
    },
    hasFocus: () => state.focus,
    querySelectorAll: () => dots,
    addEventListener: on,
    removeEventListener: off,
    defaultView: { matchMedia: () => media, addEventListener: on, removeEventListener: off },
  } as unknown as Document;
  const add = (moves: string) => {
    const d = { dataset: { moves }, style: {} as Record<string, string> };
    dots.push(d);
    return d;
  };
  return {
    doc,
    add,
    listening: () => Object.values(listeners).reduce((n, s) => n + s.size, 0),
    set: (over: Partial<typeof state> & { less?: boolean }, event: string) => {
      Object.assign(state, over);
      if (over.less !== undefined) media.matches = over.less;
      listeners[event]?.forEach((fn) => fn());
    },
  };
};

/** The looks a dot has during `ms`, one for each time it changed. */
const looks = (dot: { style: Record<string, string> }, ms: number): string[] => {
  const seen: string[] = [];
  for (let t = 0; t < ms; t += 20) {
    vi.advanceTimersByTime(20);
    const now = `${dot.style.opacity} ${dot.style.transform}`;
    if (now !== seen[seen.length - 1]) seen.push(now);
  }
  return seen;
};

describe('moveDots', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a pulse and a blink are seen to move, with no more than four pictures a second', () => {
    const p = page();
    const stop = moveDots(p.doc, { onlyInFront: true });
    for (const move of ['working', 'waiting', 'asking']) {
      const seen = looks(p.add(move), 5000);
      expect(seen.length).toBeGreaterThan(8);
      expect(seen.length).toBeLessThanOrEqual(20);
      // It comes back to where it began.
      expect(new Set(seen).size).toBeLessThan(seen.length);
    }
    stop();
  });

  it('stands still, at its full size, while another window has the focus', () => {
    const p = page();
    const dot = p.add('working');
    const stop = moveDots(p.doc, { onlyInFront: true });
    vi.advanceTimersByTime(DOT_TICK_MS * 3);
    p.set({ focus: false }, 'blur');
    expect(dot.style).toEqual({ opacity: '1.00', transform: 'scale(1.000)' });
    expect(looks(dot, 3000)).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    p.set({ focus: true }, 'focus');
    expect(looks(dot, 3000).length).toBeGreaterThan(5);
    stop();
  });

  it('the pill never has the focus, and moves all the same', () => {
    const p = page();
    p.set({ focus: false }, 'blur');
    const dot = p.add('asking');
    const stop = moveDots(p.doc, { onlyInFront: false });
    expect(looks(dot, 3000).length).toBeGreaterThan(5);
    stop();
  });

  it('no timer in a hidden page, nor when the system asks for less motion', () => {
    const p = page();
    const stop = moveDots(p.doc, { onlyInFront: false });
    expect(vi.getTimerCount()).toBe(1);
    p.set({ hidden: true }, 'visibilitychange');
    expect(vi.getTimerCount()).toBe(0);
    p.set({ hidden: false }, 'visibilitychange');
    expect(vi.getTimerCount()).toBe(1);
    p.set({ less: true }, 'media');
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });

  it('leaves nothing behind', () => {
    const p = page();
    moveDots(p.doc, { onlyInFront: true })();
    expect(vi.getTimerCount()).toBe(0);
    expect(p.listening()).toBe(0);
  });
});

describe('dotFrame', () => {
  it('one that waits goes further down than one that works, and faster', () => {
    const run = (move: 'working' | 'waiting') => Array.from({ length: 8 }, (_, t) => dotFrame(move, t).opacity);
    expect(Math.min(...run('waiting'))).toBeLessThan(Math.min(...run('working')));
    expect(run('waiting').filter((o) => o === 1)).toHaveLength(2);
    expect(run('working').filter((o) => o === 1)).toHaveLength(1);
    // The pill's keeps the depth and the period it had: 0.35, and 1.6 seconds.
    const pill = Array.from({ length: 5 }, (_, t) => dotFrame('asking', t).opacity);
    expect(Math.min(...pill)).toBe(0.35);
    expect(dotFrame('asking', 5)).toEqual(dotFrame('asking', 0));
    expect(Math.abs(5 * DOT_TICK_MS - 1600)).toBeLessThan(50);
  });
});
