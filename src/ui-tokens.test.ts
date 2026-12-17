import { describe, expect, it } from 'vitest';
import {
  ACCENT,
  buttonStyle,
  chipStyle,
  CONTRAST_PAIRS,
  contrastRatio,
  FONT,
  HINT_TEXT_BACKGROUNDS,
  HINT_TEXT_COLOR,
  RAISED_HINT_TEXT_BACKGROUNDS,
  RAISED_HINT_TEXT_COLOR,
  STATE,
  SURFACE,
  TEXT,
} from './ui-tokens';
import type { ChipVariant } from './ui-tokens';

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

describe('the token set', () => {
  it('keeps every text / surface pair the app draws at 4.5:1 or more', () => {
    const failures = CONTRAST_PAIRS
      .map(([fg, bg, where]) => ({ where, ratio: contrastRatio(fg, bg) }))
      // The raw ratio: rounded first, a failing 4.496 would pass as 4.5.
      .filter((p) => p.ratio < 4.5);
    expect(failures).toEqual([]);
  });

  it('fixes the four failures the review measured', () => {
    // White on the brand turquoise was 2.3:1; the active tab now uses dark ink.
    expect(contrastRatio('#ffffff', ACCENT.base)).toBeLessThan(4.5);
    expect(contrastRatio(TEXT.onAccent, ACCENT.base)).toBeGreaterThanOrEqual(4.5);
    // Quit (#cc6666, 4.1:1) and Accounts → Remove (#e05252 on #333, 3.3:1).
    expect(contrastRatio('#cc6666', SURFACE.panel)).toBeLessThan(4.5);
    expect(contrastRatio('#e05252', SURFACE.control)).toBeLessThan(4.5);
    expect(contrastRatio(STATE.danger.text, SURFACE.panel)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(STATE.danger.text, SURFACE.control)).toBeGreaterThanOrEqual(4.5);
    // The Projects placeholder sits in a field: the raised hint, not the panel hint.
    expect(contrastRatio(TEXT.raisedHint, SURFACE.field)).toBeGreaterThanOrEqual(4.5);
  });

  it('gives every chip variant a readable text colour on the list', () => {
    const variants: ChipVariant[] = ['neutral', 'accent', 'live', 'pin', 'warn', 'danger', 'list', 'lineage'];
    for (const v of variants) {
      const color = chipStyle(v).color as string;
      expect(contrastRatio(color, SURFACE.list), v).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('gives every button variant a readable label on its own fill', () => {
    for (const v of ['primary', 'secondary', 'danger'] as const) {
      const s = buttonStyle(v);
      expect(contrastRatio(s.color as string, s.backgroundColor as string), v).toBeGreaterThanOrEqual(4.5);
    }
    // quiet has no fill: it sits on a panel.
    expect(contrastRatio(buttonStyle('quiet').color as string, SURFACE.panel)).toBeGreaterThanOrEqual(4.5);
  });

  it('uses four reading sizes and two heading sizes, all distinct', () => {
    expect(Object.keys(FONT).sort()).toEqual(['display', 'heading', 'lg', 'md', 'sm', 'xs']);
    const sizes = Object.values(FONT).map((v) => parseFloat(v));
    expect(new Set(sizes).size).toBe(sizes.length);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(10);
  });
});
