/** Usage limits of each account (src/cli/usage-reading.ts), for the line above the Sessions list. */
import { ipcMain } from 'electron';

import { getScannableAccounts } from '../../accounts';
import { reachableCodexHomes } from '../../cli/codev-session';
import { readUsage } from '../../cli/usage-reading';

export const registerUsageReadingsIpc = (): void => {
  // Codex accounts too: their footer writes the same files (src/cli/codex-footer.ts).
  ipcMain.handle('usage-readings', () =>
    readUsage([...getScannableAccounts(), ...reachableCodexHomes().map((h) => ({ label: `Codex ${h.label}`, dir: h.home }))]),
  );
};
