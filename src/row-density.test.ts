import { describe, expect, it } from 'vitest';
import { expandedRowIndex, readRowDensity, showsPreviewLines } from './row-density';

const row = { density: 'compact' as const, keyboardSelected: false, waiting: false };

describe('showsPreviewLines', () => {
  it('compact: a resting row is one line', () => {
    expect(showsPreviewLines(row)).toBe(false);
  });

  it('compact: opens the keyboard-selected row and a waiting row only', () => {
    expect(showsPreviewLines({ ...row, keyboardSelected: true })).toBe(true);
    expect(showsPreviewLines({ ...row, waiting: true })).toBe(true);
  });

  it('comfortable: every row, as before', () => {
    expect(showsPreviewLines({ ...row, density: 'comfortable' })).toBe(true);
  });
});

describe('readRowDensity', () => {
  it('defaults to compact, keeps comfortable, and survives a throwing store', () => {
    expect(readRowDensity({ getItem: () => null })).toBe('compact');
    expect(readRowDensity({ getItem: () => 'comfortable' })).toBe('comfortable');
    expect(readRowDensity({ getItem: () => 'nonsense' })).toBe('compact');
    expect(readRowDensity({ getItem: () => { throw new Error('x'); } })).toBe('compact');
    expect(readRowDensity(undefined)).toBe('compact');
  });
});

describe('expandedRowIndex', () => {
  const rows = (...ids: string[]) => ids.map((sessionId) => ({ sessionId }));

  it('nothing open when the keyboard opened nothing', () => {
    expect(expandedRowIndex(rows('a', 'b'), null, 1)).toBe(-1);
  });

  it('a reorder keeps the open row on its session, not its position', () => {
    // b was opened at 1; a session starting to wait moved c above it.
    expect(expandedRowIndex(rows('c', 'a', 'b'), { sessionId: 'b', index: 1 }, 0)).toBe(2);
  });

  it('a pinned session listed twice opens only the copy the keyboard chose', () => {
    // p is in the pinned zone (0) and the timeline (2).
    expect(expandedRowIndex(rows('p', 'a', 'p'), { sessionId: 'p', index: 0 }, 1)).toBe(0);
    expect(expandedRowIndex(rows('p', 'a', 'p'), { sessionId: 'p', index: 2 }, 1)).toBe(2);
  });

  it('when the stored copy moved, the selected copy of the same session wins', () => {
    expect(expandedRowIndex(rows('x', 'p', 'a', 'p'), { sessionId: 'p', index: 0 }, 3)).toBe(3);
  });

  it('a session no longer listed closes', () => {
    expect(expandedRowIndex(rows('a', 'c'), { sessionId: 'b', index: 1 }, 0)).toBe(-1);
  });
});
