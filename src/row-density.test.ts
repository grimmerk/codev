import { describe, expect, it } from 'vitest';
import { readRowDensity, ROW_DENSITY_KEY, showsPreviewLines } from './row-density';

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
    // Only the density's own key answers, as a real store would.
    const stored = { getItem: (key: string) => (key === ROW_DENSITY_KEY ? 'comfortable' : null) };
    expect(readRowDensity(stored)).toBe('comfortable');
    expect(readRowDensity({ getItem: () => 'nonsense' })).toBe('compact');
    expect(readRowDensity({ getItem: () => { throw new Error('x'); } })).toBe('compact');
    expect(readRowDensity(undefined)).toBe('compact');
  });
});
