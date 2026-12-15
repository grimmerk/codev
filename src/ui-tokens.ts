// Shared visual values — the one place CodeV's colours, type scale, spacing,
// radii and chip / button shapes are defined. See docs/ui-overhaul-2026-12.md
// for the direction behind them and the table of where each is used.
//
// Direction, in one line: graphite surfaces, grey text in four steps, and
// turquoise reserved as a signal for "where you are" (the active tab, the
// selected row, keyboard focus) and for a panel's primary action, never for a
// status. Every other colour names a state — live,
// pinned, a saved list, a warning, a destructive action — and each state has
// exactly one hue.
//
// Every text colour here is checked against the surfaces it sits on by
// ui-tokens.test.ts (WCAG AA, 4.5:1 for small text). Add a pair there when
// you put a text token on a new surface.

import type { CSSProperties } from 'react';

/** Surfaces, darkest first. */
export const SURFACE = {
  /** The Sessions / Projects list. */
  list: '#1a1a1a',
  /** The window frame, the conversation view, tooltips. */
  base: '#1e1e1e',
  /** The header, Settings, the detail panels. */
  panel: '#252525',
  /** Inactive tabs, quiet fills inside a panel. */
  raised: '#2a2a2a',
  /** Text fields. */
  field: '#2d2d2d',
  /** Buttons, segmented controls, chips with a fill. */
  control: '#333333',
  /** A hovered row or control. */
  hover: '#3a3a3a',
  /**
   * The keyboard-selected row in the Sessions list: a graphite a step above
   * the list, with the turquoise edge. Dark enough that hint text on it still
   * clears 4.5:1 (4.54).
   */
  rowSelected: '#222628',
  /** The selected row (a turquoise-tinted graphite). */
  selected: '#064f61',
  /**
   * A menu or palette item under the keyboard cursor. A turquoise-tinted
   * graphite, so a menu's cursor speaks the same selection language as the
   * list (it was the editor blue #094771, on which hint grey was 2.9:1).
   * Hints on it use TEXT.secondary (5.3:1).
   */
  cursor: '#1b3035',
} as const;

/** Lines: rules, borders, outlines. Decoration only — never text. */
export const LINE = {
  /** Rules between regions. */
  subtle: '#333333',
  /** Outlines of chips, fields and buttons. */
  default: '#444444',
  /** An outline that must read on a raised surface; also disabled fills. */
  strong: '#555555',
} as const;

/** The scrollbar thumb (see SCROLLBAR_CSS): faint at rest, brighter in use. */
export const SCROLL_THUMB = {
  rest: 'rgba(255, 255, 255, 0.12)',
  hover: 'rgba(255, 255, 255, 0.22)',
  active: 'rgba(255, 255, 255, 0.36)',
} as const;

/** Text, brightest first. */
export const TEXT = {
  /** Text on a filled accent or danger surface, and the brightest emphasis. */
  bright: '#ffffff',
  /** Titles and the main content of a row. */
  primary: '#e9e9e9',
  /** Body text: messages, values in a form. */
  body: '#cccccc',
  /** Key labels and other text that should stand out from its description. */
  muted: '#bbbbbb',
  /** Paths, descriptions, secondary lines. */
  secondary: '#a0a0a0',
  /** Hints on a raised surface (a field, an inactive tab) and placeholders. */
  raisedHint: '#999999',
  /** Hints, counts, version links, section notes on the dark panels. */
  hint: '#8c8c8c',
  /**
   * A disabled menu item or control. Deliberately below 4.5:1 — WCAG exempts
   * inactive controls, and it must read as "not available" next to TEXT.hint.
   */
  disabled: '#666666',
  /** Text on the filled accent (the active tab). Dark ink, 7.4:1. */
  onAccent: '#0b1f22',
  /** Text on the pale highlight fills (search hits, the recap marker). */
  onHighlight: '#1a1a1a',
} as const;

/**
 * The brand turquoise. Filled, it marks the active tab, the open Settings
 * button and a primary button; as a line, the selected row's edge and keyboard focus; as text, a
 * link or the one action a panel invites. White text on it is 2.3:1, so
 * filled accent always carries TEXT.onAccent.
 */
export const ACCENT = {
  base: '#00bcd4',
  /** Accent-coloured text on the panels (a link-like action). */
  text: '#00bcd4',
  /** A pale turquoise for informational notes (the mode banner). */
  soft: '#8ecfda',
  /** Translucent fills behind an informational note. */
  wash: 'rgba(0, 188, 212, 0.1)',
  washLine: 'rgba(0, 188, 212, 0.2)',
} as const;

/** One hue per state. `text` is for text; `line` for outlines and dots. */
export const STATE = {
  /**
   * A session waiting for you (a permission prompt, a question): the one
   * state that asks for action, so the loudest hue — the macOS system orange
   * the notch pill already used. Never used for anything else.
   */
  attention: { text: '#ff9f0a' },
  /**
   * A session working (Claude is running a turn). Blue, so it can never be
   * mistaken for `attention` at 6px — it used to be #e8956a, an orange 1.1:1
   * away from the coral the attention dot had.
   */
  working: { text: '#6cb6ff' },
  /** Live / running / success. */
  live: { text: '#7ec87e', line: '#4caf50', dim: '#3f5f4a' },
  /** Unopened projects, the "new" green of the IDE list. */
  fresh: { text: '#6a9955' },
  /** Pinned. The gold of the pin star and the search highlight family. */
  pin: { text: '#e0b060', line: '#8a6a2a', fill: '#f5b942', star: '#e8b830' },
  /** Something needs attention, but nothing is lost. */
  warn: { text: '#e0a030', line: '#c89030', bg: '#4a3510' },
  /**
   * Destructive actions and errors. One coral, light enough for 4.5:1 on a
   * button (#333) and a hovered row (#3a3a3a); the four reds before it
   * (#e05252, #e57373, #cc6666, #e07a5f) failed on a button.
   */
  danger: { text: '#ef8a73', line: '#b5654a' },
  /** Saved lists, the recap marker. */
  list: { text: '#9dc8e0', line: '#4a6a8a', bg: '#1e3a52' },
  /** Branched sessions and other lineage marks. */
  lineage: { text: '#ce93d8', line: '#7a5a9e' },
  /** The info blue of the editor (paths, links in the conversation view). */
  info: { text: '#4fc1ff' },
} as const;

/**
 * Four sizes for reading, two for headings. Was eleven (9, 10, 10.5, 11, 12,
 * 13, 14, 15, 16, 18, 20px); 9px badges became 10px, 10.5px became 11px,
 * 15px became 14px.
 */
export const FONT = {
  /** Badges, chips, meta lines. */
  xs: '10px',
  /** Secondary lines, hints, small controls. */
  sm: '11px',
  /** Row body, buttons, tabs, form text. */
  md: '12px',
  /** Row titles, the search box. */
  lg: '14px',
  /** Section headings inside a panel. */
  heading: '13px',
  /** The app name in the header. */
  display: '16px',
} as const;

/** Monospace for values a user may type or copy (ids, paths, commands). */
export const MONO_FONT = "ui-monospace, 'SF Mono', Menlo, monospace";

/** A 2px-based spacing ramp. */
export const SPACE = {
  0: '0',
  1: '2px',
  2: '4px',
  3: '6px',
  4: '8px',
  5: '12px',
  6: '16px',
} as const;

/** Corner radii by role, not by size. */
export const RADIUS = {
  /** Inline marks inside text (a search highlight). */
  mark: '2px',
  /** Chips and badges: one shape everywhere. */
  chip: '3px',
  /** Buttons, fields, segmented controls. */
  control: '4px',
  /** Panels, popovers, menus. */
  panel: '6px',
  /** The window itself. */
  window: '8px',
  /** Toggles and status dots. */
  round: '999px',
} as const;

export type ChipVariant = 'neutral' | 'accent' | 'live' | 'pin' | 'warn' | 'danger' | 'list' | 'lineage';

const CHIP_HUE: Record<ChipVariant, { color: string; border: string }> = {
  neutral: { color: TEXT.secondary, border: LINE.default },
  accent: { color: ACCENT.text, border: ACCENT.base },
  live: { color: STATE.live.text, border: STATE.live.dim },
  pin: { color: STATE.pin.text, border: STATE.pin.line },
  warn: { color: STATE.warn.text, border: STATE.warn.line },
  danger: { color: STATE.danger.text, border: STATE.danger.line },
  list: { color: STATE.list.text, border: STATE.list.line },
  lineage: { color: STATE.lineage.text, border: STATE.lineage.line },
};

/**
 * The one chip shape: an outline in the state's hue, 10px text, 3px corners.
 * Spread it and override only what a site needs (cursor, margin).
 */
export const chipStyle = (variant: ChipVariant = 'neutral'): CSSProperties => ({
  color: CHIP_HUE[variant].color,
  border: `1px solid ${CHIP_HUE[variant].border}`,
  borderRadius: RADIUS.chip,
  padding: `0 ${SPACE[3]}`,
  fontSize: FONT.xs,
  lineHeight: '16px',
  whiteSpace: 'nowrap',
});

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';

/**
 * Buttons. `primary` is the filled accent (one per panel at most);
 * `secondary` the default control; `quiet` text-only for low-stakes actions;
 * `danger` a secondary button with coral text.
 */
export const buttonStyle = (variant: ButtonVariant = 'secondary'): CSSProperties => {
  const base: CSSProperties = {
    fontSize: FONT.sm,
    padding: `${SPACE[1]} ${SPACE[4]}`,
    borderRadius: RADIUS.control,
    cursor: 'pointer',
    lineHeight: '16px',
    fontFamily: 'inherit',
  };
  switch (variant) {
    case 'primary':
      return { ...base, backgroundColor: ACCENT.base, color: TEXT.onAccent, border: `1px solid ${ACCENT.base}`, fontWeight: 600 };
    case 'quiet':
      return { ...base, backgroundColor: 'transparent', color: TEXT.secondary, border: '1px solid transparent' };
    case 'danger':
      return { ...base, backgroundColor: SURFACE.control, color: STATE.danger.text, border: `1px solid ${LINE.default}` };
    default:
      return { ...base, backgroundColor: SURFACE.control, color: TEXT.body, border: `1px solid ${LINE.default}` };
  }
};

/**
 * Scrollbars, every window. Chromium's default on macOS (with "Show scroll
 * bars: Always", or a mouse attached) is a 15px light-grey track that reads
 * as a foreign object on the dark panels, and it draws a second one along the
 * bottom whenever a row is a pixel too wide. Here: no track, a 6px rounded
 * thumb inside a 10px gutter, faint at rest so a keyboard user scrolling with
 * the arrows still sees where they are, brighter under the pointer. No
 * corner square. Horizontal bars get the same shape; the lists themselves
 * clip horizontally (overflow-x: hidden) so they should not appear there.
 *
 * Only the ::-webkit-scrollbar pseudo-elements are used: setting the
 * standard `scrollbar-width` / `scrollbar-color` would make Chromium ignore
 * them and fall back to its own thin bar with a track.
 */
export const SCROLLBAR_CSS = `
  ::-webkit-scrollbar { width: 10px; height: 10px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background-color: ${SCROLL_THUMB.rest};
    border: 2px solid transparent;
    border-radius: 999px;
    background-clip: content-box;
    min-height: 32px;
  }
  *:hover::-webkit-scrollbar-thumb { background-color: ${SCROLL_THUMB.hover}; }
  ::-webkit-scrollbar-thumb:hover,
  ::-webkit-scrollbar-thumb:active { background-color: ${SCROLL_THUMB.active}; }
`;

/**
 * Text-on-surface pairs the app actually draws, checked by the test. Each
 * entry is [text, surface, where].
 */
export const CONTRAST_PAIRS: ReadonlyArray<readonly [string, string, string]> = [
  [TEXT.primary, SURFACE.list, 'row title'],
  [TEXT.primary, SURFACE.selected, 'selected row title'],
  [TEXT.primary, SURFACE.rowSelected, 'selected Sessions row title'],
  [TEXT.secondary, SURFACE.rowSelected, 'selected Sessions row prompt'],
  [TEXT.raisedHint, SURFACE.rowSelected, 'selected Sessions row first prompt'],
  [TEXT.hint, SURFACE.rowSelected, 'selected Sessions row hint'],
  [STATE.list.text, SURFACE.rowSelected, 'selected Sessions row last reply'],
  [TEXT.body, SURFACE.cursor, 'menu item under the cursor'],
  [TEXT.primary, SURFACE.cursor, 'menu item label under the cursor'],
  [TEXT.secondary, SURFACE.cursor, 'menu hint under the cursor'],
  [TEXT.raisedHint, SURFACE.cursor, 'palette description under the cursor'],
  [TEXT.body, SURFACE.base, 'conversation text'],
  [TEXT.secondary, SURFACE.list, 'row path'],
  [TEXT.secondary, SURFACE.panel, 'inactive header tab'],
  [TEXT.secondary, SURFACE.control, 'neutral chip on a button fill'],
  [TEXT.raisedHint, SURFACE.field, 'search placeholder'],
  [TEXT.raisedHint, SURFACE.raised, 'inactive conversation tab'],
  [TEXT.hint, SURFACE.list, 'hint on the list'],
  [TEXT.hint, SURFACE.base, 'hint in the conversation view'],
  [TEXT.hint, SURFACE.panel, 'hint on Settings'],
  [TEXT.onAccent, ACCENT.base, 'active tab label'],
  [ACCENT.text, SURFACE.panel, 'Check for Update'],
  [ACCENT.text, SURFACE.list, 'accent chip'],
  [STATE.danger.text, SURFACE.panel, 'Quit'],
  [STATE.danger.text, SURFACE.control, 'Accounts → Remove'],
  [STATE.danger.text, SURFACE.hover, 'danger action on a hovered row'],
  [STATE.live.text, SURFACE.list, 'live chip'],
  [STATE.attention.text, SURFACE.list, 'waiting chip'],
  [STATE.attention.text, SURFACE.rowSelected, 'waiting chip on the selected row'],
  [TEXT.onHighlight, STATE.attention.text, 'waiting chip, pressed'],
  [STATE.working.text, SURFACE.list, 'working status'],
  [STATE.pin.text, SURFACE.list, 'pin chip'],
  [STATE.warn.text, SURFACE.list, 'warn chip'],
  [STATE.warn.text, SURFACE.panel, 'warning note in Settings'],
  [STATE.list.text, SURFACE.list, 'saved-list chip'],
  [STATE.lineage.text, SURFACE.list, 'branch chip'],
  [STATE.info.text, SURFACE.base, 'info link'],
  [TEXT.onHighlight, STATE.pin.fill, 'search highlight'],
  [TEXT.onHighlight, STATE.list.text, 'recap marker'],
  [TEXT.body, SURFACE.control, 'secondary button'],
];

// ---------------------------------------------------------------------------
// The names below predate the token set (grimmerk/codev#227) and stay as
// aliases so existing imports keep working.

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
export const HINT_TEXT_COLOR = TEXT.hint;

/** The panel backgrounds HINT_TEXT_COLOR is checked against (see the test). */
export const HINT_TEXT_BACKGROUNDS = ['#1a1a1a', '#1e1e1e', '#252525', '#252526'] as const;

/**
 * The same role on a raised surface — inside a search field (#2d2d2d) or on
 * an inactive tab (#2a2a2a), where HINT_TEXT_COLOR is 4.1:1. `#999` is a grey
 * the app already uses for secondary lines.
 */
export const RAISED_HINT_TEXT_COLOR = TEXT.raisedHint;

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
