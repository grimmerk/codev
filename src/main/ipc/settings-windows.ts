/**
 * Opening the separate settings window on one of its pages.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { ipcMain } from 'electron';
import type { BrowserWindow } from 'electron';

/** What main.ts passes in: constants it never reassigns. */
export interface SettingsWindowsIpcDeps {
  createSettingsWindow: (settingsType?: string) => BrowserWindow;
}

export const registerSettingsWindowsIpc = (deps: SettingsWindowsIpcDeps): void => {
  const { createSettingsWindow } = deps;

  // Settings window handlers
  ipcMain.on('open-settings', (event, settingsType = 'ai_assistant_setting') => {
    createSettingsWindow(settingsType);
  });

  // Create Settings windows from tray menu
  ipcMain.on('open-ai-assistant-settings', () => {
    createSettingsWindow('ai_assistant_setting');
  });

  ipcMain.on('open-api-key-settings', () => {
    createSettingsWindow('apiKey');
  });

  ipcMain.on('open-left-click-settings', () => {
    createSettingsWindow('leftClick');
  });

  ipcMain.on('open-ide-settings', () => {
    createSettingsWindow('idePreference');
  });
};
