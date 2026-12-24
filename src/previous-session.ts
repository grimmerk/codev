/**
 * Back to the previous session — the global shortcut (default ⌃⌘B) that
 * goes to the session you were in before this one, like ⌘Tab for sessions.
 * Pressed again, it comes back.
 *
 * The case it serves: half a prompt is typed in session A, you go to session
 * B to look something up, and then have to find A's tab again.
 *
 * ```
 *  ① the front tab's session   as ⌃⌘I finds it (foreground-session.ts)
 *  ② the tabs you were in      session-visits.ts, newest first, minus ①
 *  ③ the first of them where a session still runs
 *  ④ switch there, as a click on its row does
 * ```
 *
 * With another app in front (a browser, an editor), or a tab without a
 * session, there is no ① and the key goes to the session you were in last.
 * When the front tab's session cannot be told, it does nothing and says why:
 * "previous" means nothing without knowing the current one.
 *
 * The visits are recorded only once the key has been used, and only while
 * CodeV runs, so the first press can only say that it starts now.
 */

import {
  type ForegroundDeps,
  type FrontSession,
  type Notice,
  noticeFor,
  resolveFrontSession,
} from './foreground-session';
import type { LiveSession } from './live-sessions';
import type { Visit } from './session-visits';

export type IdentifiedSession = LiveSession & { sessionId: string };

/**
 * The terminal a session is typed into: its own, or for a background session
 * (`claude --bg`) that of the `claude attach` viewer showing it. Null when no
 * tab shows it (its own tty is then the daemon's, or it has none).
 */
export const tabTtyOf = (s: LiveSession): string | null =>
  s.viewer ? s.viewer.tty : s.background ? null : s.tty;

/** A process start is known to the second. */
const START_SLACK_MS = 2000;

/**
 * The newest visit to a tab whose session still runs, other than `current`.
 * ttys are used again: a session that started after the visit is another one.
 */
export const pickPrevious = (
  visits: readonly Visit[],
  live: readonly LiveSession[],
  current: string | null,
  now: number,
): IdentifiedSession | null => {
  for (const v of [...visits].sort((a, b) => b.at - a.at)) {
    const s = live.find(
      (l): l is IdentifiedSession =>
        !!l.sessionId &&
        l.sessionId !== current &&
        tabTtyOf(l) === v.tty &&
        // A viewer may have been opened later than its session started.
        (!!l.viewer || now - l.uptimeSec * 1000 <= v.at + START_SLACK_MS),
    );
    if (s) return s;
  }
  return null;
};

export type PreviousOutcome =
  | { kind: 'go'; session: IdentifiedSession }
  /** No other tab with a running session was visited since CodeV looks. */
  | { kind: 'none' }
  | { kind: 'front-unknown'; front: Exclude<FrontSession, { kind: 'front' }> };

export interface PreviousDeps extends Omit<ForegroundDeps, 'referenceOf'> {
  visits: () => readonly Visit[];
  /** The tab the key was pressed in, when it shows a session. */
  onFront?: (tty: string) => void;
  now?: () => number;
}

/**
 * Fronts that hold no session, so the newest visit is the answer. The rest
 * leave open which session is in front.
 */
const holdsNoSession = (front: Exclude<FrontSession, { kind: 'front' }>): boolean =>
  front.kind === 'not-a-terminal' ||
  front.kind === 'codev-not-term' ||
  (front.kind === 'unresolved' && front.resolution.kind === 'none' && front.resolution.tty !== null);

export const resolvePreviousSession = async (deps: PreviousDeps): Promise<PreviousOutcome> => {
  // The slow half, started beside the front-tab read, once.
  const listing = deps.liveSessions();
  listing.catch(() => undefined); // awaited below; not every path gets there
  const front = await resolveFrontSession({ ...deps, liveSessions: () => listing });
  if (front.kind !== 'front' && !holdsNoSession(front)) return { kind: 'front-unknown', front };

  let live: LiveSession[];
  try {
    live = await listing;
  } catch (e) {
    const error = e instanceof Error ? e.message.split('\n')[0] : String(e);
    return { kind: 'front-unknown', front: { kind: 'no-live', terminal: 'codev', error } };
  }
  const current = front.kind === 'front' ? front.session : null;
  const session = pickPrevious(
    deps.visits(),
    live,
    current?.sessionId ?? null,
    (deps.now ?? Date.now)(),
  );
  const tty = current && tabTtyOf(current);
  if (tty) deps.onFront?.(tty);
  return session ? { kind: 'go', session } : { kind: 'none' };
};

/** The notification when the key goes nowhere. */
export const previousNoticeFor = (
  outcome: Exclude<PreviousOutcome, { kind: 'go' }>,
  firstUse = false,
): Notice => {
  if (outcome.kind === 'front-unknown') {
    return { title: 'No previous session', body: noticeFor(outcome.front).body };
  }
  return firstUse
    ? {
        title: 'Ready to go back',
        body: 'CodeV now notices which session tab you are in. Go to another session, then press this key again to come back here.',
      }
    : {
        title: 'No previous session',
        body: 'You were in no other tab with a running session since CodeV started.',
      };
};
