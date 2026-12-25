/** Usage limits of each account (src/cli/usage-reading.ts), for the line above the Sessions list. */
import { ipcMain } from 'electron';

import { getScannableAccounts } from '../../accounts';
import { readUsage } from '../../cli/usage-reading';

export const registerUsageReadingsIpc = (): void => {
  ipcMain.handle('usage-readings', () => readUsage(getScannableAccounts()));
};
