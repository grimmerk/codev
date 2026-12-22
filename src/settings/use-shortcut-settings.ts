/**
 * The global shortcuts and which one is being edited. It lives in the
 * popup, not in the tab: the tab bar and the panel's Esc read it too.
 *
 * Split out of PopupDefaultExample (src/popup.tsx) by
 * scripts/split/split-component.ts (docs/refactor-split-plan.md).
 */
import { useEffect, useState } from 'react';
import {
  BASE_SHORTCUTS,
  ShortcutSettings,
  withShortcutDefaults,
} from '../shortcut-defaults';

export const useShortcutSettings = () => {
  const [shortcuts, setShortcuts] = useState<ShortcutSettings>({ ...BASE_SHORTCUTS });
  const [editingShortcut, setEditingShortcut] = useState<string | null>(null);
  const [shortcutError, setShortcutError] = useState('');

  useEffect(() => {
    window.electronAPI.getShortcuts().then((s: typeof shortcuts) => {
      if (s) setShortcuts(withShortcutDefaults(s));
    });
  }, []);

  return {
    shortcuts,
    setShortcuts,
    editingShortcut,
    setEditingShortcut,
    shortcutError,
    setShortcutError,
  };
};
