/** Usage limits: of each account (src/cli/usage-reading.ts), and the sessions one has stopped (src/cli/turn-end.ts). */
import { ipcMain } from 'electron';

import { getScannableAccounts } from '../../accounts';
import { locateSessionTranscript } from '../../claude-session-utility';
import { isLiveTranscript } from '../../cli/session-identity';
import { readTurnEnd } from '../../cli/turn-end';
import { readUsage } from '../../cli/usage-reading';
import { LimitQuestion, LimitStop, limitStopOf, MAX_ASKED } from '../../usage-line/usage-line';

export const registerUsageReadingsIpc = (): void => {
  ipcMain.handle('usage-readings', () => readUsage(getScannableAccounts()));

  ipcMain.handle('limit-stops', async (_event, sessions: unknown) => {
    const stops: Record<string, LimitStop> = {};
    for (const s of (Array.isArray(sessions) ? sessions : []).slice(0, MAX_ASKED) as Partial<LimitQuestion>[]) {
      if (typeof s?.sessionId !== 'string') continue;
      const loc = locateSessionTranscript(s.sessionId, typeof s.project === 'string' ? s.project : '', typeof s.accountLabel === 'string' ? s.accountLabel : undefined);
      const stop = isLiveTranscript(loc) ? limitStopOf(readTurnEnd(loc.path)) : null;
      if (stop) stops[s.sessionId] = stop;
      // One file at a time, so that a click gets in between.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return stops;
  });
};
