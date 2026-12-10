// Shared visual values. Only the hint colour lives here for now; the type
// scale and colour tokens proposed in docs/ui-ux-review-2026-12.md (P2, P3)
// are meant to join it during the planned switcher-ui.tsx split.

/**
 * Hint and secondary text: version links, `(tray)`-style labels, footers,
 * section notes, counts beside a header. The darkest grey that keeps small
 * text at the WCAG AA floor (4.5:1) on every panel it sits on — the
 * switcher list (#1a1a1a), the conversation view (#1e1e1e), and the header,
 * Settings and detail panels (#252525 / #252526). `#888`, the next grey
 * down that the app already used, is 4.3:1 on the Settings panel.
 *
 * Use it for text a user reads. Borders, rules and other decoration may stay
 * darker.
 */
export const HINT_TEXT_COLOR = '#8c8c8c';

/** The panel backgrounds HINT_TEXT_COLOR is checked against (see the test). */
export const HINT_TEXT_BACKGROUNDS = ['#1a1a1a', '#1e1e1e', '#252525', '#252526'] as const;

/**
 * The same role on a raised surface — inside a search field (#2d2d2d) or on
 * an inactive tab (#2a2a2a), where HINT_TEXT_COLOR is 4.1:1. `#999` is a grey
 * the app already uses for secondary lines.
 */
export const RAISED_HINT_TEXT_COLOR = '#999999';

/** The raised surfaces RAISED_HINT_TEXT_COLOR is checked against. */
export const RAISED_HINT_TEXT_BACKGROUNDS = ['#2a2a2a', '#2d2d2d'] as const;

/** WCAG 2 relative luminance of a `#rrggbb` colour. */
export const relativeLuminance = (hex: string): number => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const channel = (i: number) => {
    const v = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
};

/** WCAG 2 contrast ratio between two `#rrggbb` colours (1 to 21). */
export const contrastRatio = (a: string, b: string): number => {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
