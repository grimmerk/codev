import { describe, expect, it } from 'vitest';
import { hoverSelects, pointerMoved } from './hover-selection';

const at = (x: number, y: number) => ({ x, y });
const base = { suppressed: false, alreadySelected: false, anchor: at(10, 100), now: at(10, 120) };

describe('hoverSelects', () => {
  it('a pointer that moved onto a row selects it', () => {
    expect(hoverSelects(base)).toBe(true);
  });

  it('a row that slid under a still pointer (↑↓ opened another row) does not', () => {
    expect(hoverSelects({ ...base, now: at(10, 100) })).toBe(false);
  });

  it('an unknown anchor (window just shown) is not a move', () => {
    expect(hoverSelects({ ...base, anchor: null })).toBe(false);
  });

  it('a suppressed layout change or the selected row itself does not', () => {
    expect(hoverSelects({ ...base, suppressed: true })).toBe(false);
    expect(hoverSelects({ ...base, alreadySelected: true })).toBe(false);
  });
});

describe('pointerMoved', () => {
  it('jitter under 3px from the anchor is not a move', () => {
    expect(pointerMoved(at(10, 10), at(11, 10))).toBe(false);
    expect(pointerMoved(at(10, 10), at(12, 12))).toBe(false); // 2.8px
  });

  it('3px of travel on either axis is', () => {
    expect(pointerMoved(at(10, 10), at(13, 10))).toBe(true);
    expect(pointerMoved(at(10, 10), at(10, 7))).toBe(true);
  });
});
