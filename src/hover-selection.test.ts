import { describe, expect, it } from 'vitest';
import { hoverSelects, pointerMoved, selectionByHover } from './hover-selection';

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

describe('selectionByHover', () => {
  it('is a hover only when a hover selected exactly this row', () => {
    expect(selectionByHover(3, 3)).toBe(true);
    expect(selectionByHover(3, 4)).toBe(false);
    expect(selectionByHover(-1, 2)).toBe(false);
  });

  // A reset that highlights no row (-1, reply-sender.ts selectionAfterReset)
  // must close the open row; "no hover" (-1) is not a hover of "no row".
  it('never treats "no hover" as a hover of "no row"', () => {
    expect(selectionByHover(-1, -1)).toBe(false);
  });
});
