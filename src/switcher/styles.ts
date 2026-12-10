/**
 * Inline style objects, the brand THEME, and the global CSS string of the
 * switcher window.
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */

// The matched-prompt line answers "why is this row here". It used to be #999
// with a U+2315 marker unreadable at 11px (reported as "•" and then "ρ" by the
// person who asked for the feature), so it read as a second copy of the
// first-message line — issue #138. The identity now lives in the chip below
// rather than in the line's colour: an amber line body sat too close to the
// orange last-message line, and the snippet IS a user prompt, so the neutral
// prompt grey is also the honest colour for its text.
export const SNIPPET_LINE_STYLE = { color: '#999', fontSize: '11px' } as const;

// Unified search-match highlight — high contrast on every row color scheme
// (the previous per-site translucent styles were near-invisible on colored text).
export const SEARCH_HIGHLIGHT_STYLE = {
  backgroundColor: '#f5b942',
  color: '#1a1a1a',
  padding: '0 2px',
  borderRadius: '2px',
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
  color: '#e0b060',
  border: '1px solid rgba(245, 185, 66, 0.5)',
  borderRadius: '9px',
  padding: '0 6px',
  fontSize: '10px',
  fontWeight: 600,
} as const;

// Boundary header of the expanded minor-sessions group. Sticky: it pins to
// the top while scrolled inside the minors zone, so collapsing never
// requires scrolling back to the boundary row.
export const MINOR_FOLD_HEADER_STYLE = {
  padding: '6px 10px 4px 24px',
  color: '#777',
  fontSize: '12px',
  cursor: 'pointer',
  position: 'sticky',
  top: 0,
  zIndex: 1,
  backgroundColor: '#1a1a1a',
} as const;

// Always-visible fold bar below the scroll area while minors are expanded.
export const MINOR_FOLD_BAR_STYLE = {
  padding: '6px 15px 8px',
  color: '#888',
  fontSize: '12px',
  cursor: 'pointer',
  borderTop: '1px solid #2e2e2e',
  flexShrink: 0,
} as const;

// Referenced by style constants declared above THEME (which is defined later
// in this file); the value is THEME.text.primary.
const THEME_TEXT_PRIMARY = '#E9E9E9';

// Header row of the pinned zone at the top of the Sessions list. It carries
// two independent toggles on one line — the label groups/ungroups the zone,
// the "only" chip scopes browsing and search to pins — so neither costs
// vertical space, which is the scarce resource in a menu-bar popup.
export const PINNED_HEADER_STYLE = {
  padding: '6px 10px 2px 24px',
  color: '#c9a227',
  fontSize: '12px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
} as const;

export const PINNED_ONLY_CHIP_STYLE = {
  fontSize: '10px',
  borderRadius: '3px',
  padding: '1px 6px',
  cursor: 'pointer',
  border: '1px solid #6b5a1e',
  color: '#c9a227',
  backgroundColor: 'transparent',
} as const;

// "unpin all" once armed: the same chip in the destructive colour the
// saved-list delete uses, so the second click reads as the dangerous one.
export const UNPIN_ALL_CONFIRM_STYLE = {
  ...PINNED_ONLY_CHIP_STYLE,
  border: '1px solid #e07a5f',
  color: '#e07a5f',
} as const;

// Sub-header of a named pin group inside the pinned zone (item 18): the
// pinned header's colour, one step quieter and indented under it.
export const PIN_GROUP_HEADER_STYLE = {
  ...PINNED_HEADER_STYLE,
  padding: '4px 10px 1px 34px',
  color: '#b0913a',
  fontSize: '11px',
} as const;

export const PINNED_ONLY_CHIP_ACTIVE_STYLE = {
  ...PINNED_ONLY_CHIP_STYLE,
  border: '1px solid #c9a227',
  color: '#1e1e1e',
  backgroundColor: '#c9a227',
} as const;

// Scope chips in the search row (issues #94 / #145). They sit beside the
// session count because that row has spare width and the list has none —
// every scope is one click away without costing a line.
export const SCOPE_CHIP_STYLE = {
  fontSize: '10px',
  borderRadius: '3px',
  padding: '1px 6px',
  cursor: 'pointer',
  border: '1px solid #3f5f4a',
  color: '#7ec87e',
  backgroundColor: 'transparent',
  whiteSpace: 'nowrap',
} as const;

export const SCOPE_CHIP_ACTIVE_STYLE = {
  ...SCOPE_CHIP_STYLE,
  border: '1px solid #7ec87e',
  color: '#1e1e1e',
  backgroundColor: '#7ec87e',
} as const;

export const LISTS_CHIP_STYLE = {
  ...SCOPE_CHIP_STYLE,
  border: '1px solid #4a6a8a',
  color: '#9DC8E0',
} as const;

export const LISTS_CHIP_ACTIVE_STYLE = {
  ...LISTS_CHIP_STYLE,
  border: '1px solid #9DC8E0',
  color: '#1e1e1e',
  backgroundColor: '#9DC8E0',
} as const;

// Header of the saved-lists zone and of a list being viewed. Same geometry as
// the pinned header so the two zones read as siblings.
export const LISTS_HEADER_STYLE = {
  ...PINNED_HEADER_STYLE,
  color: '#9DC8E0',
} as const;

export const LIST_ROW_STYLE = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '4px 10px 4px 24px',
  margin: '1px 0',
  borderRadius: '3px',
  cursor: 'pointer',
  fontSize: '12px',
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
  borderRadius: '3px',
  fontSize: '12px',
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
  fontSize: '11px',
  flexShrink: 0,
} as const;

// Per-row process facts in the live scope: memory, uptime, terminal. Muted —
// the row is still a session row first.
export const LIVE_INFO_STYLE = {
  fontSize: '10px',
  color: '#8fbc8f',
  border: '1px solid #3f5f4a',
  borderRadius: '3px',
  padding: '1px 5px',
  whiteSpace: 'nowrap',
} as const;

export const LIVE_WARN_STYLE = {
  ...LIVE_INFO_STYLE,
  color: '#e0b060',
  border: '1px solid #8a6a2a',
} as const;

// The recap line on a saved-list member. Its own marker, its own colour
// family (the list blue), so it is never mistaken for the amber search
// snippet or the grey message lines.
export const RECAP_MARKER_STYLE = {
  color: '#1e1e1e',
  backgroundColor: '#9DC8E0',
  borderRadius: '2px',
  padding: '0 4px',
  fontSize: '10px',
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

  #switcher-root {
    height: 100vh;
    width: 100vw;
    padding: 0;
    margin: 0;
  }

  /* The whole saved-list row is the click target; say so on hover. */
  .codev-list-row:hover {
    background-color: #2a2a2a;
  }
`;

// Brand color theme - Based on CodeV app icon's turquoise color
export const THEME = {
  primary: '#00BCD4', // Turquoise, main brand color
  text: {
    primary: '#E9E9E9', // Light text for dark background
    secondary: '#A0A0A0', // Grey text for paths
    newItem: '#6A9955', // Green for unopened items
  },
  background: {
    hover: '#3a3a3a', // Hover background color
    selected: '#064f61', // Selected item background color
  },
};
