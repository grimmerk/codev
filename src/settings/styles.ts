/**
 * The brand THEME and the inline style objects of the settings popup.
 *
 * Split out of src/popup.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, box 2). The code below is unchanged.
 */
import {
  ACCENT,
  buttonStyle,
  FONT,
  LINE,
  RADIUS,
  STATE,
  SURFACE,
  TEXT,
} from '../ui-tokens';

// Brand color theme matching app.tsx
export const THEME = {
  primary: ACCENT.base,
  text: {
    primary: TEXT.primary,
    secondary: TEXT.secondary,
    folder: STATE.fresh.text,
  },
  button: {
    primary: ACCENT.base,
    warning: STATE.danger.text,
  },
};

export const selectStyle: React.CSSProperties = {
  backgroundColor: SURFACE.control,
  color: THEME.text.primary,
  border: `1px solid ${LINE.strong}`,
  borderRadius: RADIUS.control,
  padding: '4px 8px',
  fontSize: FONT.heading,
  cursor: 'pointer',
  outline: 'none',
};

export const rowStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '4px 16px',
};

export const labelStyle: React.CSSProperties = {
  fontSize: FONT.lg,
  color: THEME.text.primary,
};

export const smallButtonStyle: React.CSSProperties = {
  backgroundColor: SURFACE.control,
  color: THEME.text.primary,
  border: `1px solid ${LINE.strong}`,
  borderRadius: RADIUS.control,
  padding: '3px 10px',
  fontSize: FONT.md,
  cursor: 'pointer',
  outline: 'none',
};

/** The update actions beside the version: one text button, a colour per state. */
export const UPDATE_ACTION_STYLE = { ...buttonStyle('quiet'), fontSize: FONT.xs, padding: '0 4px' };
