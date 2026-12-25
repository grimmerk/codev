/**
 * What was running before this Mac restarted, from the automatic backups
 * (session-auto-backup.ts). Pure, for the main process and the window.
 */
import type { SessionList, SessionListMember } from '../session-lists';

/** A day after the restart it is no question any more. */
export const OFFER_MS = 24 * 60 * 60_000;
/**
 * While a Mac shuts down, the terminals close one after another, and a backup
 * written meanwhile holds only the sessions that are left. So of the last
 * minutes before it, the fullest one counts.
 */
export const SHUTDOWN_MS = 10 * 60_000;

/** The backup to offer, or null: no restart lately, or none from before it. */
export const listBeforeRestart = <L extends Pick<SessionList, 'kind' | 'createdAt' | 'members'>>(
  lists: readonly L[],
  bootAt: number,
  now: number,
): L | null => {
  if (!(bootAt > 0) || now < bootAt || now - bootAt > OFFER_MS) return null;
  const before = lists
    .filter((l) => l.kind === 'auto' && Date.parse(l.createdAt) < bootAt)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  if (!before.length) return null;
  const last = Date.parse(before[0].createdAt);
  return before
    .filter((l) => last - Date.parse(l.createdAt) <= SHUTDOWN_MS)
    .reduce((best, l) => (l.members.length > best.members.length ? l : best));
};

/** Its members that are neither running nor expired: what "Reopen" would open. */
export const notOpenYet = (list: Pick<SessionList, 'members'>, running: ReadonlySet<string>, expired: Readonly<Record<string, true>>): SessionListMember[] =>
  list.members.filter((m) => !running.has(m.sessionId) && !expired[m.sessionId]);
