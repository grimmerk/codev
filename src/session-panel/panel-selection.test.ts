import { describe, expect, it, vi } from 'vitest';

import {
  createSettler,
  followSelection,
  NOTHING_SHOWN,
  SETTLE_MS,
  ShownSession,
  SINGLE_STEP_MS,
  stepIndex,
} from './panel-selection';

const at = (index: number, id: string, scope = ''): ShownSession => ({
  index,
  id,
  scope,
  held: false,
  heldIndex: -1,
});
const now = (index: number, ids: (string | null)[], more: { scope?: string; picked?: boolean } = {}) => ({
  index,
  ids,
  scope: more.scope ?? '',
  picked: more.picked ?? true,
});

describe('followSelection', () => {
  it('shows the row the selection moved to', () => {
    expect(followSelection(NOTHING_SHOWN, now(0, ['a', 'b'])).id).toBe('a');
    expect(followSelection(at(0, 'a'), now(1, ['a', 'b'])).id).toBe('b');
    expect(followSelection(at(0, 'a'), now(-1, ['a', 'b'])).id).toBeNull();
  });

  it('keeps the session, and moves the selection, when the list reorders', () => {
    const s = followSelection(at(1, 'b'), now(1, ['b', 'a', 'c']));
    expect(s).toMatchObject({ id: 'b', index: 0, held: false });
  });

  it('picks the nearer row of a session listed twice (a pinned copy)', () => {
    expect(followSelection(at(3, 'x'), now(3, ['x', 'a', 'b', 'c', 'x'])).index).toBe(4);
  });

  it('holds a session that left the list, whatever took its place', () => {
    const held = followSelection(at(1, 'b'), now(1, ['a', 'c']));
    expect(held).toMatchObject({ id: 'b', index: -1, held: true, heldIndex: 1 });
    // …through later refreshes, and until the selection moves.
    const still = followSelection(held, now(-1, ['c', 'd']));
    expect(still).toMatchObject({ id: 'b', held: true, heldIndex: 1 });
    expect(followSelection(still, now(0, ['c', 'd'])).id).toBe('c');
  });

  it('puts the selection back when a held session returns', () => {
    const held = followSelection(at(1, 'b'), now(1, ['a', 'c']));
    expect(followSelection(held, now(-1, ['a', 'c', 'b']))).toMatchObject({ id: 'b', index: 2, held: false });
  });

  it('follows the top result while a search is typed, picked row or not', () => {
    expect(followSelection(at(0, 'a'), now(0, ['z', 'a'], { scope: 'z' })).id).toBe('z');
  });

  it('lets later results replace a top row nobody picked', () => {
    const prev = at(0, 'a', 'q');
    expect(followSelection(prev, now(0, ['z', 'a'], { scope: 'q', picked: false })).id).toBe('z');
    expect(followSelection(prev, now(0, ['z', 'a'], { scope: 'q', picked: true })).id).toBe('a');
  });

  it('settles: applying its own answer changes nothing more', () => {
    for (const ids of [['b', 'a', 'c'], ['a', 'c'], ['a', 'b', 'c'], []]) {
      const once = followSelection(at(1, 'b'), now(1, ids));
      expect(followSelection(once, now(once.index, ids))).toEqual(once);
    }
  });
});

describe('stepIndex', () => {
  it('without a held session, is the list’s own ↑ / ↓', () => {
    expect(stepIndex(null, -1, 1, 3)).toBe(0);
    expect(stepIndex(null, 2, 1, 3)).toBe(2);
    expect(stepIndex(null, 0, -1, 3)).toBe(-1);
    expect(stepIndex(null, 2, -1, 3)).toBe(1);
    expect(stepIndex(null, -1, 1, 0)).toBe(-1);
  });

  it('goes on from where a held session was: the next one is not skipped', () => {
    // a b c d, b answered and gone: c took place 1.
    const held = followSelection(at(1, 'b'), now(1, ['a', 'c', 'd']));
    expect(stepIndex(held, -1, 1, 3)).toBe(1);
    expect(stepIndex(held, -1, -1, 3)).toBe(0);
    expect(stepIndex(held, -1, 1, 1)).toBe(0);
    expect(stepIndex(held, -1, 1, 0)).toBe(-1);
  });
});

describe('createSettler', () => {
  const setup = () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const read: (string | null)[] = [];
    const s = createSettler((id) => read.push(id), {
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t),
    });
    return { s, read };
  };

  it('reads a single step at once', () => {
    const { s, read } = setup();
    s.select('a');
    expect(read).toEqual(['a']);
    vi.advanceTimersByTime(SINGLE_STEP_MS);
    s.select('b');
    expect(read).toEqual(['a', 'b']);
  });

  it('holding ↓ over 40 rows reads the first and the last', () => {
    const { s, read } = setup();
    for (let i = 0; i < 40; i++) {
      s.select(`s${i}`);
      vi.advanceTimersByTime(33);
    }
    vi.advanceTimersByTime(SETTLE_MS);
    expect(read).toEqual(['s0', 's39']);
  });

  it('reads the waiting one now when asked, and not again later', () => {
    const { s, read } = setup();
    s.select('a');
    s.select('b');
    s.flush();
    vi.advanceTimersByTime(1000);
    expect(read).toEqual(['a', 'b']);
  });

  it('never settles on a session that was left', () => {
    const { s, read } = setup();
    s.select('a');
    s.select('b');
    s.select(null);
    vi.advanceTimersByTime(1000);
    expect(read).toEqual(['a', null]);
    s.select('c');
    s.dispose();
    vi.advanceTimersByTime(1000);
    expect(read).toEqual(['a', null, 'c']);
  });
});
