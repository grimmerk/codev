// The Sessions side panel's settings and sizes (docs/session-panel-design.md).
//
// Three stored values, all in localStorage like the row density:
// - the setting (Settings → Sessions → "Side panel"), off by default. Off
//   means the tab has no panel, no button and no key: exactly the old tab;
// - shown or hidden, the button's and ⇧⌘P's state while the setting is on;
// - the width the divider was dragged to, kept as asked: a narrow window
//   clamps what is drawn, never what is stored.

export const PANEL_SETTING_KEY = 'codev.sessionPanel';
export const PANEL_SHOWN_KEY = 'codev.sessionPanelShown';
export const PANEL_WIDTH_KEY = 'codev.sessionPanelWidth';
/** Sent on window when the setting changes (detail: boolean). */
export const PANEL_SETTING_EVENT = 'codev-session-panel';

/** Below this the panel's reply box and Markdown stop being readable. */
export const MIN_PANEL_WIDTH = 320;
/** Below this a row's title and badges collide. */
export const MIN_LIST_WIDTH = 380;
export const DIVIDER_WIDTH = 5;
/** Of the window, before the divider was ever dragged. */
const DEFAULT_SHARE = 0.46;

type ReadStore = Pick<Storage, 'getItem'> | undefined;
type WriteStore = Pick<Storage, 'setItem'> | undefined;

const read = (storage: ReadStore, key: string): string | null => {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
};

export const store = (storage: WriteStore, key: string, value: string): void => {
  try {
    storage?.setItem(key, value);
  } catch {
    // Best effort, like the other UI toggles.
  }
};

export const readPanelSetting = (storage: ReadStore): boolean =>
  read(storage, PANEL_SETTING_KEY) === 'on';

/** Shown unless it was hidden: turning the setting on shows the panel. */
export const readPanelShown = (storage: ReadStore): boolean =>
  read(storage, PANEL_SHOWN_KEY) !== '0';

/** The dragged width, or null when it never was (or is not a number). */
export const readPanelWidth = (storage: ReadStore): number | null => {
  const raw = read(storage, PANEL_WIDTH_KEY);
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Said when the panel is asked for and there is no room: nothing happening reads as broken. */
export const tooNarrowMessage = (windowWidth: number): string =>
  `The window is too narrow for the side panel. Make it about ${Math.ceil(
    (DIVIDER_WIDTH + MIN_LIST_WIDTH + MIN_PANEL_WIDTH - windowWidth) / 10,
  ) * 10} px wider and it shows.`;

export interface PanelLayout {
  /** There is room for a list and a panel side by side. */
  fits: boolean;
  /** The panel's width in px; 0 when it does not fit. */
  width: number;
}

/** What to draw in a window this wide. Never gives the list less than its minimum. */
export const panelLayout = (windowWidth: number, wanted: number | null): PanelLayout => {
  const room = windowWidth - DIVIDER_WIDTH - MIN_LIST_WIDTH;
  if (room < MIN_PANEL_WIDTH) return { fits: false, width: 0 };
  const width = wanted ?? windowWidth * DEFAULT_SHARE;
  return { fits: true, width: Math.round(Math.min(room, Math.max(MIN_PANEL_WIDTH, width))) };
};
