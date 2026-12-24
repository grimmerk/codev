/**
 * The global shortcuts CodeV registers, and their defaults. One list, read
 * by main.ts (registration, reset), the tray menu and Settings → Shortcuts,
 * so a new global shortcut is added here once.
 *
 * A test instance adds ⌥ to each (`instanceShortcuts` in instance.ts), so
 * the installed app keeps ⌃⌘R and both sets work side by side.
 */

export const BASE_SHORTCUTS = {
  quickSwitcher: 'Command+Control+R',
  aiInsight: 'Command+Control+E',
  aiChat: 'Command+Control+C',
  terminal: 'Command+Control+T',
  copySession: 'Command+Control+I',
  // B for "back": the session you were in before the one in front.
  previousSession: 'Command+Control+B',
  // Shows the switcher with the command palette open (⌘K inside the window
  // opens the same palette). K for the same reason as ⌘K: the key editors
  // use for "commands".
  commandPalette: 'Command+Control+K',
} as const;

export type ShortcutKey = keyof typeof BASE_SHORTCUTS;
export type ShortcutSettings = Record<ShortcutKey, string>;

export const SHORTCUT_KEYS = Object.keys(BASE_SHORTCUTS) as ShortcutKey[];

/** The rows of Settings → Shortcuts, in order. */
export const SHORTCUT_LABELS: Record<ShortcutKey, string> = {
  quickSwitcher: 'Quick Switcher',
  aiInsight: 'AI Insight',
  aiChat: 'AI Chat',
  terminal: 'Terminal',
  copySession: "Copy Front Tab's Session",
  previousSession: 'Back to Previous Session',
  commandPalette: 'Command Palette',
};

/** Fill the keys a stored settings object lacks (an older settings file). */
export const withShortcutDefaults = (
  stored: Partial<Record<string, unknown>> | null | undefined,
  defaults: ShortcutSettings = BASE_SHORTCUTS,
): ShortcutSettings => {
  const out = { ...defaults };
  for (const key of SHORTCUT_KEYS) {
    const v = stored?.[key];
    if (typeof v === 'string' && v) out[key] = v;
  }
  return out;
};
