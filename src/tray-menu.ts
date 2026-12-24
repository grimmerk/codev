// The tray icon's right-click menu, as a plain template (no Electron import),
// so its labels and order are testable. TrayGenerator.ts builds it.
//
// Conventions (macOS menus): Title Case labels, "…" on an item that opens a
// window asking for more input, shortcuts shown in the menu's own
// right-hand column (`accelerator`) rather than typed into the label. The keys
// in Keyboard Shortcuts are display only: every row there is `enabled: false`
// with no click, so it does nothing even while the menu is open (Quit, with
// its ⌘Q, is live), and macOS matches a menu's keys
// only for the app's main menu or a menu that is open. `registerAccelerator:
// false` is for Windows and Linux; macOS ignores it.

import { SHORTCUT_LABELS, ShortcutSettings } from './shortcut-defaults';

export interface TrayMenuActions {
  toggleAppMode: () => void;
  openAIAssistantSettings: () => void;
  openApiKeySettings: () => void;
  openLeftClickSettings: () => void;
  openIDESettings: () => void;
}

export interface TrayMenuItem {
  label?: string;
  type?: 'separator';
  role?: 'quit';
  accelerator?: string;
  registerAccelerator?: boolean;
  enabled?: boolean;
  click?: () => void;
  submenu?: TrayMenuItem[];
}

/** A reference row in Keyboard Shortcuts: the key in the shortcut column. */
const keyRow = (label: string, accelerator: string | undefined): TrayMenuItem =>
  accelerator
    ? { label, accelerator, registerAccelerator: false, enabled: false }
    : { label, enabled: false };

export const buildTrayMenuTemplate = (
  appMode: string,
  shortcuts: ShortcutSettings,
  actions: TrayMenuActions,
): TrayMenuItem[] => [
  {
    // Same words as the switcher header's own mode line.
    label: appMode === 'normal' ? 'Switch to Menu Bar Mode' : 'Switch to Normal Mode',
    click: actions.toggleAppMode,
  },
  { type: 'separator' },
  {
    // Everything else is in the switcher: its Settings button (⚙).
    label: 'Settings',
    submenu: [
      { label: 'AI Assistant…', click: actions.openAIAssistantSettings },
      { label: 'API Key…', click: actions.openApiKeySettings },
      { label: 'Left-Click Behavior…', click: actions.openLeftClickSettings },
      { label: 'IDE Preference…', click: actions.openIDESettings },
    ],
  },
  {
    label: 'Keyboard Shortcuts',
    submenu: [
      // The same names as Settings → Shortcuts (SHORTCUT_LABELS).
      keyRow(SHORTCUT_LABELS.quickSwitcher, shortcuts.quickSwitcher),
      keyRow(SHORTCUT_LABELS.terminal, shortcuts.terminal),
      keyRow(SHORTCUT_LABELS.commandPalette, shortcuts.commandPalette),
      keyRow(SHORTCUT_LABELS.copySession, shortcuts.copySession),
      keyRow(SHORTCUT_LABELS.previousSession, shortcuts.previousSession),
      { type: 'separator' },
      keyRow(SHORTCUT_LABELS.aiInsight, shortcuts.aiInsight),
      keyRow(SHORTCUT_LABELS.aiChat, shortcuts.aiChat),
      { type: 'separator' },
      keyRow('Projects ↔ Sessions (in the Switcher)', 'Tab'),
    ],
  },
  { type: 'separator' },
  { role: 'quit', label: 'Quit CodeV', accelerator: 'Command+Q' },
];
