import { describe, expect, it } from 'vitest';
import { instanceShortcuts } from './instance';
import {
  BASE_SHORTCUTS,
  SHORTCUT_KEYS,
  SHORTCUT_LABELS,
  withShortcutDefaults,
} from './shortcut-defaults';

describe('global shortcut defaults', () => {
  it('gives every shortcut its own accelerator, in the app and in a test instance', () => {
    const app = Object.values(BASE_SHORTCUTS);
    const test = Object.values(
      instanceShortcuts({ ...BASE_SHORTCUTS }, 'test'),
    );
    expect(new Set(app).size).toBe(app.length);
    expect(new Set(test).size).toBe(test.length);
    // Both instances register at once: no accelerator may be in both sets.
    expect(app.filter((a) => test.includes(a))).toEqual([]);
  });

  it('opens the command palette with ⌃⌘K (⌃⌥⌘K in a test instance)', () => {
    expect(BASE_SHORTCUTS.commandPalette).toBe('Command+Control+K');
    expect(
      instanceShortcuts({ ...BASE_SHORTCUTS }, 'test').commandPalette,
    ).toBe('Command+Control+Alt+K');
  });

  it('labels every shortcut for Settings', () => {
    for (const key of SHORTCUT_KEYS) expect(SHORTCUT_LABELS[key]).toBeTruthy();
  });

  it('fills a shortcut an older settings object lacks, and keeps the stored ones', () => {
    const stored = {
      quickSwitcher: 'Command+Shift+R',
      aiInsight: 'Command+Control+E',
      aiChat: 'Command+Control+C',
      terminal: 'Command+Control+T',
      copySession: 'Command+Control+I',
    };
    const out = withShortcutDefaults(stored);
    expect(out.quickSwitcher).toBe('Command+Shift+R');
    expect(out.commandPalette).toBe('Command+Control+K');
    // A blank or non-string value is not a shortcut.
    expect(withShortcutDefaults({ commandPalette: '' }).commandPalette).toBe(
      'Command+Control+K',
    );
    expect(withShortcutDefaults({ commandPalette: 3 }).commandPalette).toBe(
      'Command+Control+K',
    );
    expect(withShortcutDefaults(null)).toEqual(BASE_SHORTCUTS);
  });

  it('uses the defaults it is given (a test instance passes its own)', () => {
    const testDefaults = instanceShortcuts({ ...BASE_SHORTCUTS }, 'test');
    expect(withShortcutDefaults({}, testDefaults).commandPalette).toBe(
      'Command+Control+Alt+K',
    );
  });
});
