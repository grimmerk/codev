import { describe, expect, it } from 'vitest';
import { hoverSelects, pointerMoved } from './hover-selection';

const at = (x: number, y: number) => ({ x, y });
const base = { suppressed: false, alreadySelected: false, last: at(10, 100), now: at(10, 120) };

describe('hoverSelects', () => {
  it('a pointer that moved onto a row selects it', () => {
    expect(hoverSelects(base)).toBe(true);
  });

  it('a row that slid under a still pointer (↑↓ opened another row) does not', () => {
    expect(hoverSelects({ ...base, now: at(10, 100) })).toBe(false);
  });

  it('an unknown last point (window just shown) is not a move', () => {
    expect(hoverSelects({ ...base, last: null })).toBe(false);
  });

  it('a suppressed layout change or the selected row itself does not', () => {
    expect(hoverSelects({ ...base, suppressed: true })).toBe(false);
    expect(hoverSelects({ ...base, alreadySelected: true })).toBe(false);
  });
});

describe('pointerMoved', () => {
  it('a move on either axis counts', () => {
    expect(pointerMoved(at(1, 1), at(2, 1))).toBe(true);
    expect(pointerMoved(at(1, 1), at(1, 2))).toBe(true);
  });
});
