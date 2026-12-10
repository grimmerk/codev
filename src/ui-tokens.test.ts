import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  HINT_TEXT_BACKGROUNDS,
  HINT_TEXT_COLOR,
  RAISED_HINT_TEXT_BACKGROUNDS,
  RAISED_HINT_TEXT_COLOR,
} from './ui-tokens';

describe('contrastRatio', () => {
  it('matches the WCAG 2 reference values', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    // The two values the review measured on the conversation background.
    expect(contrastRatio('#666666', '#1e1e1e')).toBeCloseTo(2.9, 1);
    expect(contrastRatio('#888888', '#1e1e1e')).toBeCloseTo(4.7, 1);
  });

  it('is symmetric', () => {
    expect(contrastRatio('#1a1a1a', '#8c8c8c')).toBe(contrastRatio('#8c8c8c', '#1a1a1a'));
  });

  it('rejects a colour it cannot read', () => {
    expect(() => contrastRatio('#888', '#1e1e1e')).toThrow();
  });
});

describe('HINT_TEXT_COLOR', () => {
  it('clears the 4.5:1 small-text floor on every panel it is used on', () => {
    for (const bg of HINT_TEXT_BACKGROUNDS) {
      expect(contrastRatio(HINT_TEXT_COLOR, bg), bg).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('has a raised-surface variant that clears the floor where it is used', () => {
    for (const bg of RAISED_HINT_TEXT_BACKGROUNDS) {
      expect(contrastRatio(RAISED_HINT_TEXT_COLOR, bg), bg).toBeGreaterThanOrEqual(4.5);
      // ...which the panel grey would not.
      expect(contrastRatio(HINT_TEXT_COLOR, bg), bg).toBeLessThan(4.5);
    }
  });

  it('is the darkest grey that does (hints stay quiet)', () => {
    const v = parseInt(HINT_TEXT_COLOR.slice(1, 3), 16);
    const darker = `#${(v - 1).toString(16).repeat(3)}`;
    const worst = Math.min(...HINT_TEXT_BACKGROUNDS.map((bg) => contrastRatio(darker, bg)));
    expect(worst).toBeLessThan(4.5);
  });
});
