/** The running turn of a session, for the app (cli/session-turn.ts has the rule). */
import { getScannableAccounts } from './accounts';
import { readAllRegistrations } from './cli/session-self';
import { createTurnStartReader, pidIsAlive, RunningTurn, runningTurn } from './cli/session-turn';
import { dotStatus } from './session-dot-status';
import { readStatus } from './session-status-hooks';

const turnStart = createTurnStartReader();

export const readRunningTurn = (sessionId: string, transcript: string): RunningTurn | null => {
  const entry = readStatus(sessionId);
  const hook = entry ? { working: dotStatus(entry) === 'working', atMs: entry.timestamp * 1000 } : null;
  return runningTurn(
    sessionId,
    readAllRegistrations(getScannableAccounts()),
    hook,
    () => turnStart(transcript),
    pidIsAlive,
  );
};
