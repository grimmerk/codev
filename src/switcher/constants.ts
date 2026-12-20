/**
 * Plain constants of the switcher window (storage keys, timings, key codes,
 * tooltip text).
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */

// localStorage key: the names of the pin groups folded under their header.
export const PIN_GROUPS_COLLAPSED_KEY = 'codev-pin-groups-collapsed';

// localStorage key: the `by project` chip (#153), remembered across runs.
// Which project groups are folded is remembered for the app run only.
export const BY_PROJECT_KEY = 'codev-sessions-by-project';

// How long "Unpinned N sessions · Undo" stays up after an unpin-all.
export const UNPIN_ALL_UNDO_MS = 10_000;

/** The row chip of a session whose terminal is closed (#94). */
export const TERMINAL_GONE_HINT =
  'Running, but the terminal it was started in is closed — nothing can type into it, and switching cannot find a window. Right-click → Stop process… (asks first), then resume it.';

export const OPTION_KEY = 18;
