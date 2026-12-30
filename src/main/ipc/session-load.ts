/** CPU and memory of the running sessions (src/cli/session-load.ts), read when the Sessions tab asks. */
import { ipcMain } from 'electron';
import * as os from 'os';

import { getScannableAccounts } from '../../accounts';
import { createLoadReader, realLoadDeps } from '../../cli/session-load-read';
import type { LoadAnswer } from '../../session-load/load-view';

export const registerSessionLoadIpc = (): void => {
  const read = createLoadReader(realLoadDeps(getScannableAccounts));
  let running: Promise<LoadAnswer> | null = null;
  const answer = async (): Promise<LoadAnswer> => {
    try {
      const { registrations: _own, facts: _facts, memoryIs: _memoryIs, busyMs, ...report } = await read();
      return { ok: true, report, busyMs, loadAverage: os.loadavg()[0], cores: os.cpus().length };
    } catch (e) {
      return { ok: false, message: (e as Error).message.split('\n')[0] };
    }
  };
  // One at a time: a second listing would only make a slow Mac slower.
  ipcMain.handle('session-load', () => {
    running ??= answer().finally(() => {
      running = null;
    });
    return running;
  });
};
