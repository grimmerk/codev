/** Whether a session's turn runs, for the app (cli/session-turn.ts has the rule). */
import { getScannableAccounts } from './accounts';
import { readAllRegistrations } from './cli/session-self';
import { createTurnStartReader, TurnState, turnState } from './cli/session-turn';
import { registeredProcess } from './registered-process';
import { dotStatus } from './session-dot-status';
import { readStatus } from './session-status-hooks';

const turnStart = createTurnStartReader();

export const readTurnState = async (sessionId: string, transcript: string): Promise<TurnState> => {
  const mine = readAllRegistrations(getScannableAccounts()).filter((r) => r.sessionId === sessionId);
  const running = await Promise.all(mine.map(registeredProcess.runs));
  const entry = readStatus(sessionId);
  const hook = entry ? { working: dotStatus(entry) === 'working', atMs: entry.timestamp * 1000 } : null;
  return turnState(mine.filter((_, i) => running[i]), hook, () => turnStart(transcript));
};
