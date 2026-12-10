/**
 * Plain constants of the switcher window (storage keys, timings, key codes).
 *
 * Split out of src/switcher-ui.tsx by scripts/split/split-switcher.ts
 * (docs/refactor-split-plan.md, phase 1). The code below is unchanged.
 */

// localStorage key: the names of the pin groups folded under their header.
export const PIN_GROUPS_COLLAPSED_KEY = 'codev-pin-groups-collapsed';

// How long "Unpinned N sessions · Undo" stays up after an unpin-all.
export const UNPIN_ALL_UNDO_MS = 10_000;

export const OPTION_KEY = 18;
