/** "Waiting for you" in the Sessions tab (src/waiting-service.ts). */
import { ipcMain } from 'electron';
import * as os from 'os';
import * as path from 'path';

import { configDir, currentInstanceName } from '../../instance';
import { readWaiting, runWaitingCli, setAway } from '../../waiting-service';

export const registerWaitingIpc = (): void => {
  const awayFile = path.join(configDir(os.homedir(), currentInstanceName()), 'waiting-away.json');
  const script = path.join(process.resourcesPath || '', 'cli', 'codev-session.js');

  ipcMain.handle('waiting-list', () =>
    readWaiting({
      // ELECTRON_RUN_AS_NODE does not work there: the child would be the app itself.
      run: () =>
        process.mas ? Promise.reject(new Error('the App Store build cannot run the codev command')) : runWaitingCli(process.execPath, script),
      awayFile,
    }),
  );

  ipcMain.handle('waiting-set-away', (_event, item: unknown, on: unknown) => {
    const i = item as { key?: unknown; kind?: unknown; since?: unknown } | null;
    if (typeof i?.key !== 'string' || typeof i.kind !== 'string' || typeof i.since !== 'string') throw new Error('no item');
    setAway(awayFile, { key: i.key, kind: i.kind, since: i.since }, on === true);
  });
};
