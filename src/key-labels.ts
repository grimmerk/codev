/**
 * How CodeV writes a key combination on screen, in one place.
 *
 * Before this module the header wrote the Quick Switcher shortcut as
 * `⌘⌃⌥R` and Settings → Shortcuts wrote the same accelerator as `⌘+⌃+⌥+R`,
 * each in the order the accelerator string happened to store. macOS writes
 * modifiers in one fixed order, ⌃ ⌥ ⇧ ⌘, with no separator — the order the
 * menu bar, the README and the context menu (`⌘O`, `⌘G`) already use.
 */

// Electron accelerator names (and the aliases Electron accepts) → symbol.
const MODIFIER_SYMBOLS: Record<string, string> = {
  control: '⌃',
  ctrl: '⌃',
  alt: '⌥',
  option: '⌥',
  shift: '⇧',
  command: '⌘',
  cmd: '⌘',
  super: '⌘',
  meta: '⌘',
  commandorcontrol: '⌘',
  cmdorctrl: '⌘',
};

// macOS order (Apple Style Guide, "Keyboard shortcuts").
const MODIFIER_ORDER = ['⌃', '⌥', '⇧', '⌘'];

/**
 * `Command+Control+Alt+R` → `⌃⌥⌘R`. Unknown parts are kept as the key, so a
 * key name such as `Enter` or `Space` survives (`Command+Enter` → `⌘Enter`).
 * An empty or missing accelerator gives an empty string.
 */
export const formatAccelerator = (accelerator: string | null | undefined): string => {
  if (!accelerator) return '';
  const modifiers = new Set<string>();
  const keys: string[] = [];
  for (const part of accelerator.split('+')) {
    const name = part.trim();
    if (!name) continue;
    const symbol = MODIFIER_SYMBOLS[name.toLowerCase()];
    if (symbol) modifiers.add(symbol);
    else keys.push(name);
  }
  return MODIFIER_ORDER.filter((m) => modifiers.has(m)).join('') + keys.join('+');
};
