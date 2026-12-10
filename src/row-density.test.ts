import { describe, expect, it } from 'vitest';
import { readRowDensity, showsPreviewLines } from './row-density';

const row = { density: 'compact' as const, searching: false, keyboardSelected: false, waiting: false };

describe('showsPreviewLines', () => {
  it('compact: a resting row is one line', () => {
    expect(showsPreviewLines(row)).toBe(false);
  });

  it('compact: opens the keyboard-selected row, a waiting row, and every row in a search', () => {
    expect(showsPreviewLines({ ...row, keyboardSelected: true })).toBe(true);
    expect(showsPreviewLines({ ...row, waiting: true })).toBe(true);
    expect(showsPreviewLines({ ...row, searching: true })).toBe(true);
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
