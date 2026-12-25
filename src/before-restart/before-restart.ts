/**
 * What was running before this Mac restarted, from the automatic backups
 * (session-auto-backup.ts). Pure, for the main process and the window.
 */
import type { SessionList, SessionListMember } from '../session-lists';

/** One start of this Mac. Epoch ms; `last` knows minutes only. */
export interface Start {
  at: number;
  /** When it was told to shut down before; null after a crash or a power cut. */
  shutdownAt: number | null;
}

export interface Restart {
  /** The last start, to the second. */
  bootAt: number;
  /** The starts `last` knows, the newest first; none, or not this one, when it could not be asked. */
  starts: Start[];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A day after the restart it is no question any more. */
export const OFFER_MS = 24 * HOUR;
/** Somebody who shuts a Mac down closes windows first, and the rest closes one after another. */
export const CLOSING_MS = 10 * MINUTE;
/** Older than this, CodeV was not running before the restart: it is not known what was. */
export const OLDEST_MS = 7 * 24 * HOUR;

/**
 * `last -y -n 20 reboot` in the C locale, the newest first:
 *
 *   reboot time                                Sat Dec 19 2026 16:52
 *   shutdown time                              Sat Dec 19 2026 16:52
 *   reboot time                                Fri Dec 11 2026 21:37
 *
 * A start without a shutdown under it: the Mac went down without one. Pure.
 */
export const parseStarts = (out: string): Start[] => {
  const starts: Start[] = [];
  for (const m of out.matchAll(/^(reboot|shutdown) time\s+\w{3} (\w{3}) +(\d{1,2}) (\d{4}) (\d{2}:\d{2})/gm)) {
    const at = Date.parse(`${m[2]} ${m[3]}, ${m[4]} ${m[5]}`);
    const last = starts[starts.length - 1];
    if (m[1] === 'reboot') starts.push({ at, shutdownAt: null });
    else if (last) last.shutdownAt ??= at;
  }
  return starts;
};

/**
 * The backup to offer, or null: no restart lately, or none from before it.
 *
 * A backup is written when the running set changes, so the one written while
 * windows were being closed holds only what was left by then. Of the sets
 * there were in the last ten minutes before the shutdown, the fullest counts:
 * the backups written in them, and the one that was true when they began, how
 * old it ever is. Without a shutdown (a crash) nothing was closed one by one,
 * and the last backup counts. Restarted twice with nothing opened in between,
 * the first of these restarts is the one that closed them.
 *
 * Whether there was a shutdown may not be known. Then the ten minutes before
 * the last backup count: one too many can be left out with "Pick", but a thin
 * last one would hide what is missing.
 */
export const listBeforeRestart = <L extends Pick<SessionList, 'kind' | 'createdAt' | 'members'>>(lists: readonly L[], { bootAt, starts }: Restart, now: number): L | null => {
  if (!(bootAt > 0) || now < bootAt || now - bootAt > OFFER_MS) return null;
  const at = (l: L): number => Date.parse(l.createdAt);
  const before = lists.filter((l) => l.kind === 'auto' && at(l) < bootAt && bootAt - at(l) <= OLDEST_MS).sort((a, b) => at(b) - at(a));
  if (!before.length) return null;
  const since = starts.filter((s) => s.at <= bootAt + MINUTE && s.at + MINUTE > at(before[0]));
  const known = starts.some((s) => Math.abs(s.at - bootAt) <= 2 * MINUTE);
  const shutdownAt = known ? (since[since.length - 1]?.shutdownAt ?? null) : at(before[0]);
  if (shutdownAt === null || shutdownAt + MINUTE < at(before[0])) return before[0];
  const from = shutdownAt - CLOSING_MS;
  const trueThen = before.findIndex((l) => at(l) <= from);
  return before.slice(0, trueThen < 0 ? undefined : trueThen + 1).reduce((best, l) => (l.members.length > best.members.length ? l : best));
};

/** What the window remembers of one restart. */
export interface Offered {
  bootAt: number;
  /** The one backup it is about: another one is never offered in its place. */
  listId: string;
  /** Members that ran since the restart, or were asked to: closed again, they are not missing. */
  opened: string[];
  /** Put away, or nothing was left to open. */
  done: boolean;
}

/** Its members that did not run since the restart and can be resumed: what "Reopen" opens. */
export const notOpenYet = (list: Pick<SessionList, 'members'>, opened: ReadonlySet<string>, expired: Readonly<Record<string, true>>): SessionListMember[] =>
  list.members.filter((m) => !opened.has(m.sessionId) && !expired[m.sessionId]);
