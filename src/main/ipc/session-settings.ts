/**
 * Settings of the Sessions tab: the terminal app and mode a session opens
 * in, and the two Session Preview settings.
 *
 * Moved out of src/main.ts by scripts/split/split-main-ipc.ts
 * (docs/refactor-split-plan.md §8, box 4). The handlers are unchanged;
 * main.ts calls this once, where they were registered before.
 */
import { ipcMain } from 'electron';
import settings from 'electron-settings';
import {
  asUserPrompt,
  legacyModeFor,
  resolveSessionPreview,
  SETTINGS_KEY_ASSISTANT_REPLY,
  SETTINGS_KEY_LEGACY_MODE,
  SETTINGS_KEY_USER_PROMPT,
} from '../../session-preview';

export const registerSessionSettingsIpc = (): void => {
  ipcMain.handle('get-session-terminal-app', async () => {
    return (await settings.get('session-terminal-app')) || 'iterm2';
  });

  ipcMain.on('set-session-terminal-app', async (_event, app: string) => {
    await settings.set('session-terminal-app', app);
  });

  ipcMain.handle('get-session-terminal-mode', async () => {
    return (await settings.get('session-terminal-mode')) || 'tab';
  });

  ipcMain.on('set-session-terminal-mode', async (_event, mode: string) => {
    await settings.set('session-terminal-mode', mode);
  });

  // Session Preview: two settings (user prompt, last assistant reply). The old
  // single key is read as a fallback and never deleted — see session-preview.ts.
  ipcMain.handle('get-session-preview', async () => {
    return resolveSessionPreview({
      userPrompt: await settings.get(SETTINGS_KEY_USER_PROMPT),
      assistantReply: await settings.get(SETTINGS_KEY_ASSISTANT_REPLY),
      legacyMode: await settings.get(SETTINGS_KEY_LEGACY_MODE),
    });
  });

  ipcMain.on('set-session-preview-user-prompt', async (_event, value: unknown) => {
    const userPrompt = asUserPrompt(value);
    if (!userPrompt) return;
    await settings.set(SETTINGS_KEY_USER_PROMPT, userPrompt);
    // Mirror what the old key can express, for a downgraded build.
    const legacy = legacyModeFor(userPrompt);
    if (legacy) await settings.set(SETTINGS_KEY_LEGACY_MODE, legacy);
  });

  ipcMain.on('set-session-preview-assistant-reply', async (_event, value: unknown) => {
    if (typeof value !== 'boolean') return;
    await settings.set(SETTINGS_KEY_ASSISTANT_REPLY, value);
  });
};
