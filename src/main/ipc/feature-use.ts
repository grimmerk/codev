/** Counting feature use (src/feature-use.ts): the setting, and what the windows count. */
import { app, ipcMain, shell } from 'electron';
import settings from 'electron-settings';
import * as fs from 'fs';
import * as path from 'path';

import { createFeatureUse, FEATURE_USE_FILENAME } from '../../feature-use';
import { currentConfigDir } from '../../instance';

const KEY = 'feature-use';
const file = () => path.join(currentConfigDir(), FEATURE_USE_FILENAME);
let on = false;

/** For the main process; windows call `countUse` in src/count-use.ts. */
export const featureUse = createFeatureUse({ file, isOn: () => on });

export const registerFeatureUseIpc = (): void => {
  void settings.get(KEY).then(
    (value) => (on = value === true),
    () => undefined, // unreadable settings: off
  );
  ipcMain.on('count-use', (_event, name: unknown) => featureUse.count(name));
  ipcMain.handle('get-feature-use', async () => (await settings.get(KEY)) === true);
  ipcMain.handle('set-feature-use', async (_event, value: unknown) => {
    if (value !== true) featureUse.flush(); // what was counted until now
    on = value === true;
    await settings.set(KEY, on);
  });
  ipcMain.handle('show-feature-use', () => {
    featureUse.flush();
    if (!fs.existsSync(file())) return false;
    shell.showItemInFolder(file());
    return true;
  });
  app.on('before-quit', () => featureUse.flush());
};
