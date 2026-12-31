/**
 * The registrations `AnsweredStatuses` reads, cheaply: it asks once a second
 * while a session waits for you, and a scan of every `sessions/<pid>.json`
 * took 19 ms at the median (34 files, load 43 on 10 cores). So a scan learns
 * which pids belong to the waiting sessions, and until the next one only
 * those files are read.
 */
import { readAllRegistrations, readRegistrations, type Registration } from './cli/session-self';
import type { IdentityAccount } from './cli/session-identity';

/** How long a scan's session → pid answer is used before the next scan. */
export const RESCAN_MS = 10_000;

export interface RegistrationReaderDeps {
  accounts: () => IdentityAccount[];
  /** Is it its own process that has the number? A crashed one's file can say `waiting` for ever. */
  isRunning: (r: Registration) => boolean;
  now: () => number;
  scan?: (accounts: IdentityAccount[]) => Registration[];
  read?: (accounts: IdentityAccount[], pid: number) => Registration[];
}

export const createRegistrationReader = (deps: RegistrationReaderDeps) => {
  const scan = deps.scan ?? readAllRegistrations;
  const read = deps.read ?? readRegistrations;
  let scannedAt = -Infinity;
  let scannedFor = new Set<string>();
  let pidsOf = new Map<string, number[]>();

  /** The registrations of these sessions whose process still runs. */
  return (sessionIds: string[]): Registration[] => {
    const wanted = new Set(sessionIds);
    const running = (r: Registration) => wanted.has(r.sessionId) && deps.isRunning(r);
    const now = deps.now();
    if (now - scannedAt < RESCAN_MS && sessionIds.every((id) => scannedFor.has(id))) {
      const pids = new Set(sessionIds.flatMap((id) => pidsOf.get(id) ?? []));
      return [...pids].flatMap((pid) => read(deps.accounts(), pid)).filter(running);
    }
    const found = scan(deps.accounts()).filter(running);
    scannedAt = now;
    scannedFor = wanted;
    pidsOf = new Map();
    for (const r of found) pidsOf.set(r.sessionId, [...(pidsOf.get(r.sessionId) ?? []), r.pid]);
    return found;
  };
};
