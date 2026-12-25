/** "Waiting for you" (src/waiting-service.ts) and "Since you were away" (src/away-service.ts) in the Sessions tab. */
import { ipcMain } from 'electron';
import * as os from 'os';
import * as path from 'path';

import { readAwayPulls, readAwaySessions } from '../../away-service';
import { configDir, currentInstanceName } from '../../instance';
import { readWaiting, runShippedCli, setAway } from '../../waiting-service';

export const registerWaitingIpc = (): void => {
  const awayFile = path.join(configDir(os.homedir(), currentInstanceName()), 'waiting-away.json');
  const script = path.join(process.resourcesPath || '', 'cli', 'codev-session.js');

  const run = (args: string[]): Promise<string> =>
    // ELECTRON_RUN_AS_NODE does not work there: the child would be the app itself.
    process.mas ? Promise.reject(new Error('the App Store build cannot run the codev command')) : runShippedCli(process.execPath, script, args);

  ipcMain.handle('waiting-list', () => readWaiting({ run: () => run(['waiting']), awayFile }));

  ipcMain.handle('away-report', (_event, part: unknown, since: unknown) => {
    const from = typeof since === 'string' && since ? since : null;
    return part === 'prs' ? readAwayPulls(run, from) : readAwaySessions(run, from);
  });

  ipcMain.handle('waiting-set-away', (_event, item: unknown, on: unknown) => {
    const i = item as { key?: unknown; kind?: unknown; since?: unknown } | null;
    if (typeof i?.key !== 'string' || typeof i.kind !== 'string' || typeof i.since !== 'string') throw new Error('no item');
    setAway(awayFile, { key: i.key, kind: i.kind, since: i.since }, on === true);
  });
};
