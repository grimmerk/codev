/**
 * Inline style objects, the brand THEME, and the global CSS string of the
 * switcher window.
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */
import {
  ACCENT,
  chipStyle,
  FONT,
  HINT_TEXT_COLOR,
  RADIUS,
  RAISED_HINT_TEXT_COLOR,
  SCROLLBAR_CSS,
  STATE,
  SURFACE,
  TEXT,
} from '../ui-tokens';

// The matched-prompt line answers "why is this row here". It used to be #999
// with a U+2315 marker unreadable at 11px (reported as "•" and then "ρ" by the
// person who asked for the feature), so it read as a second copy of the
// first-message line — issue #138. The identity now lives in the chip below
// rather than in the line's colour: an amber line body sat too close to the
// orange last-message line, and the snippet IS a user prompt, so the neutral
// prompt grey is also the honest colour for its text.
export const SNIPPET_LINE_STYLE = { color: TEXT.raisedHint, fontSize: FONT.sm } as const;

// Unified search-match highlight — high contrast on every row color scheme
// (the previous per-site translucent styles were near-invisible on colored text).
export const SEARCH_HIGHLIGHT_STYLE = {
  backgroundColor: STATE.pin.fill,
  color: TEXT.onHighlight,
  padding: '0 2px',
  borderRadius: RADIUS.mark,
  fontWeight: 600,
} as const;

// The label naming what a snippet line is (`match #N`, `match path`, …).
//
// It used to be FILLED with the same amber as SEARCH_HIGHLIGHT_STYLE, which
// was right while a row carried at most one of them (#139): one chip and the
// highlighted words read as a single "search found this here" system. PR #152
// made a row carry up to four — `match #N` plus path, assistant, and recap or
// reply — and at that count the filled amber competes with the thing it points
// at, since the label and the matched words are then the same solid block of
// colour. Reported as noise, and as "I cannot tell a field label from matched
// text".
//
// So the hue stays (the label is still part of the search system) and the
// weight goes: an outlined pill, which is what every other badge on the row
// already is (PR, account, terminal). Filled amber now means exactly one
// thing: text the query actually matched.
//
// `display` is deliberately left at inline. An inline border costs no line
// height and is not clipped by the line's `overflow: hidden`; inline-block
// adds 2–8px per row, measured 2026-09-08 across four rows of chips.
export const SNIPPET_MARKER_STYLE = {
  // The highlight amber, dimmed for text and at half strength for the border.
  color: STATE.pin.text,
  border: '1px solid rgba(245, 185, 66, 0.5)',
  borderRadius: RADIUS.chip,
  padding: '0 6px',
  fontSize: FONT.xs,
  fontWeight: 600,
} as const;

// Boundary header of the expanded minor-sessions group. Sticky: it pins to
// the top while scrolled inside the minors zone, so collapsing never
// requires scrolling back to the boundary row.
export const MINOR_FOLD_HEADER_STYLE = {
  padding: '6px 10px 4px 24px',
  color: HINT_TEXT_COLOR,
  fontSize: FONT.md,
  cursor: 'pointer',
  position: 'sticky',
  top: 0,
  zIndex: 1,
  backgroundColor: SURFACE.list,
} as const;

// Always-visible fold bar below the scroll area while minors are expanded.
export const MINOR_FOLD_BAR_STYLE = {
  padding: '6px 15px 8px',
  color: TEXT.hint,
  fontSize: FONT.md,
  cursor: 'pointer',
  borderTop: `1px solid ${SURFACE.field}`,
  flexShrink: 0,
} as const;

// Referenced by style constants declared above THEME (which is defined later
// in this file); the value is THEME.text.primary.
const THEME_TEXT_PRIMARY = TEXT.primary;

// Header row of the pinned zone at the top of the Sessions list. It carries
// two independent toggles on one line — the label groups/ungroups the zone,
// the "only" chip scopes browsing and search to pins — so neither costs
// vertical space, which is the scarce resource in a menu-bar popup.
export const PINNED_HEADER_STYLE = {
  padding: '6px 10px 2px 24px',
  color: STATE.pin.text,
  fontSize: FONT.md,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
} as const;

export const PINNED_ONLY_CHIP_STYLE = {
  fontSize: FONT.xs,
  borderRadius: RADIUS.chip,
  padding: '1px 6px',
  cursor: 'pointer',
  border: '1px solid #6b5a1e',
  color: STATE.pin.text,
  backgroundColor: 'transparent',
} as const;

// "unpin all" once armed: the same chip in the destructive colour the
// saved-list delete uses, so the second click reads as the dangerous one.
export const UNPIN_ALL_CONFIRM_STYLE = {
  ...PINNED_ONLY_CHIP_STYLE,
  border: `1px solid ${STATE.danger.line}`,
  color: STATE.danger.text,
} as const;

// Sub-header of a named pin group inside the pinned zone (item 18): the
// pinned header's colour, one step quieter and indented under it.
export const PIN_GROUP_HEADER_STYLE = {
  ...PINNED_HEADER_STYLE,
  padding: '4px 10px 1px 34px',
  color: '#b0913a',
  fontSize: FONT.sm,
} as const;

export const PROJECT_GROUP_HEADER_STYLE = {
  padding: '6px 10px 1px 24px',
  color: '#9aa8b8',
  fontSize: FONT.sm,
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  cursor: 'pointer',
  userSelect: 'none',
} as const;

export const PINNED_ONLY_CHIP_ACTIVE_STYLE = {
  ...PINNED_ONLY_CHIP_STYLE,
  border: '1px solid #c9a227',
  color: TEXT.onHighlight,
  backgroundColor: '#c9a227',
} as const;

// Scope chips in the search row (issues #94 / #145). They sit beside the
// session count because that row has spare width and the list has none —
// every scope is one click away without costing a line.
// The search row's chips are the token chip (ui-tokens.ts chipStyle): one
// shape for every chip, the hue naming the state it scopes to.
export const SCOPE_CHIP_STYLE: React.CSSProperties = {
  ...chipStyle('live'),
  cursor: 'pointer',
  backgroundColor: 'transparent',
};

export const SCOPE_CHIP_ACTIVE_STYLE = {
  ...SCOPE_CHIP_STYLE,
  border: `1px solid ${STATE.live.line}`,
  color: TEXT.onHighlight,
  backgroundColor: STATE.live.line,
} as const;

export const LISTS_CHIP_STYLE = {
  ...SCOPE_CHIP_STYLE,
  border: `1px solid ${STATE.list.line}`,
  color: STATE.list.text,
} as const;

// A chip inside the search box that does not apply right now. The box has
// one width whatever its chips do (docs/ui-overhaul-2026-12.md), so a hidden
// chip takes no space: with `visibility: hidden` a hidden `save list…` still
// pushed `by match` over the typed text in a saved-list view.
export const RESERVED_CHIP_HIDDEN = { display: 'none' } as const;

export const LISTS_CHIP_ACTIVE_STYLE = {
  ...LISTS_CHIP_STYLE,
  border: `1px solid ${STATE.list.text}`,
  color: TEXT.onHighlight,
  backgroundColor: STATE.list.text,
} as const;

// Header of the saved-lists zone and of a list being viewed. Same geometry as
// the pinned header so the two zones read as siblings.
export const LISTS_HEADER_STYLE = {
  ...PINNED_HEADER_STYLE,
  color: STATE.list.text,
} as const;

// A list being viewed: its header and counts line stay in place while the
// rows scroll. The height is the scroll padding that keeps a row reached with
// ↑ from stopping under them.
export const LIST_VIEW_HEADER_HEIGHT = 58;
export const LIST_VIEW_HEADER_STYLE = {
  position: 'sticky',
  top: 0,
  zIndex: 1,
  paddingBottom: '4px',
  backgroundColor: SURFACE.list,
} as const;
export const LIST_TICKS_LINE_STYLE = {
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: '2px 10px 0 24px',
  fontSize: FONT.sm,
  color: TEXT.hint,
} as const;

// The reopen box at the left of a member's row. The negative margins take in
// the row's own padding, so the whole left edge ticks.
export const ROW_TICK_WIDTH = '20px';
export const ROW_TICK_STYLE = {
  width: '30px',
  boxSizing: 'border-box',
  flexShrink: 0,
  alignSelf: 'stretch',
  margin: '-6px 0 -6px -10px',
  padding: '9px 0 0 10px',
  cursor: 'pointer',
} as const;

export const LIST_ROW_STYLE = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '4px 10px 4px 24px',
  margin: '1px 0',
  borderRadius: RADIUS.chip,
  cursor: 'pointer',
  fontSize: FONT.md,
  color: THEME_TEXT_PRIMARY,
} as const;

// A saved-list row is three SIBLINGS in a plain wrapper: the opener (a
// labelled button that fills the row, so a click on the padding opens it and
// it is the row's first Tab stop) and the rename / delete controls beside it.
// Nothing interactive sits inside a button — interactive descendants of a
// button are not reliably exposed by assistive tech.
// The wrapper carries NO gap or padding of its own: every pixel of the row
// belongs to the opener or to a control, so there is no dead area to click.
// (It still delegates a direct click, should one ever land on it.)
export const LIST_WRAPPER_STYLE = {
  display: 'flex',
  alignItems: 'stretch',
  margin: '1px 0',
  borderRadius: RADIUS.chip,
  fontSize: FONT.md,
  color: THEME_TEXT_PRIMARY,
} as const;

export const LIST_OPENER_STYLE = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flex: 1,
  minWidth: 0,
  padding: '4px 8px 4px 24px',
  cursor: 'pointer',
  outlineOffset: '-2px',
} as const;

// Each control pads itself; the last one carries the row's right edge.
export const LIST_CONTROL_STYLE = {
  display: 'flex',
  alignItems: 'center',
  padding: '4px 4px',
  cursor: 'pointer',
  fontSize: FONT.sm,
  flexShrink: 0,
} as const;

// Per-row process facts in the live scope: memory, uptime, terminal. Muted —
// the row is still a session row first.
export const LIVE_INFO_STYLE = {
  fontSize: FONT.xs,
  color: STATE.live.text,
  border: `1px solid ${STATE.live.dim}`,
  borderRadius: RADIUS.chip,
  padding: '1px 5px',
  whiteSpace: 'nowrap',
} as const;

export const LIVE_WARN_STYLE = {
  ...LIVE_INFO_STYLE,
  color: STATE.pin.text,
  border: `1px solid ${STATE.pin.line}`,
} as const;

// The recap line on a saved-list member. Its own marker, its own colour
// family (the list blue), so it is never mistaken for the amber search
// snippet or the grey message lines.
export const RECAP_MARKER_STYLE = {
  color: TEXT.onHighlight,
  backgroundColor: STATE.list.text,
  borderRadius: RADIUS.mark,
  padding: '0 4px',
  fontSize: FONT.xs,
  fontWeight: 600,
} as const;

// Global styles for the switcher UI (moved from index.css)
export const globalStyles = `
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica,
      Arial, sans-serif;
    margin: 0;
    padding: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
  }

  @keyframes blink {
    0%, 100% { opacity: 1; }
    50% { opacity: 0; }
  }

  @keyframes statusPulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.4; transform: scale(0.85); }
  }

  @keyframes statusBlink {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.2; }
  }

:root {
    color-scheme: dark;
  }

  #switcher-root {
    height: 100vh;
    width: 100vw;
    padding: 0;
    margin: 0;
  }

  /* The status dots pulse and blink; a user who asked the system for
     reduced motion gets them still. */
  @media (prefers-reduced-motion: reduce) {
    * {
      animation: none !important;
      transition: none !important;
    }
  }

  /* One keyboard focus ring for every control: buttons, chips acting as
     buttons, selects. Many controls set outline: none inline (it hid the
     ring for mouse users too); :focus-visible shows it only for the
     keyboard, so the !important does not bring back the mouse ring. */
  button:focus-visible,
  select:focus-visible,
  [role="button"]:focus-visible,
  [role="tab"]:focus-visible,
  [role="option"]:focus-visible {
    outline: 2px solid ${ACCENT.base} !important;
    outline-offset: 1px;
  }

  /* The search placeholder teaches the text: and > prefixes, so it has to
     be readable: Chromium's default grey is 3.5:1 on the ${SURFACE.field} field. */
  input::placeholder {
    color: ${RAISED_HINT_TEXT_COLOR};
  }

  /* A pin group's rename / ungroup / unpin chips appear on hover or when one
     of them has keyboard focus (review P5): three chips on every group header
     competed with the rows. An armed chip ("unpin 3?") stays up. Opacity, not
     display, so they keep their place and stay in the tab order. */
  .codev-pin-group-actions {
    opacity: 0;
  }
  .codev-pin-group-header:hover .codev-pin-group-actions,
  .codev-pin-group-actions:focus-within,
  .codev-pin-group-actions[data-armed] {
    opacity: 1;
  }

  /* The pinned zone's own "unpin all" follows its groups (review P5, the
     half #227 left): shown on hover over the header, on keyboard focus and
     while armed, so the destructive chip no longer sits at rest beside the
     harmless "only" toggle. The palette's "Unpin all" is always there. */
  .codev-pinned-unpin-all {
    opacity: 0;
  }
  .codev-pinned-header:hover .codev-pinned-unpin-all,
  .codev-pinned-unpin-all:focus-visible,
  .codev-pinned-unpin-all[data-armed] {
    opacity: 1;
  }

  /* The whole saved-list row is the click target; say so on hover. */
  .codev-list-row:hover {
    background-color: ${SURFACE.raised};
  }

  ${SCROLLBAR_CSS}
`;

// Brand color theme - Based on CodeV app icon's turquoise color
export const THEME = {
  primary: ACCENT.base, // Turquoise, main brand color
  text: {
    primary: TEXT.primary, // Light text for dark background
    secondary: TEXT.secondary, // Grey text for paths
    newItem: STATE.fresh.text, // Green for unopened items
  },
  background: {
    hover: SURFACE.hover, // Hover background color
    selected: SURFACE.selected, // Selected item background color
  },
};
