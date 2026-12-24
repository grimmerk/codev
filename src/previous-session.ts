/**
 * Back to the previous session — the global shortcut (default ⌃⌘B) that
 * goes to the session you were in before this one, like ⌘Tab for sessions.
 * Pressed again, it comes back.
 *
 * The case it serves: half a prompt is typed in session A, you go to session
 * B to look something up, and then have to find A's tab again.
 *
 * What says where you were: the **read time of a session's terminal** (the
 * access time of `/dev/ttysNNN`, what `w` prints as idle time). A program
 * reads its terminal when you type into it, and also when its tab gains or
 * loses the focus, since Claude Code asks the terminal to report that. So the
 * newest read time is the tab you were in last, however you got there: a
 * click, the terminal's own keys, or CodeV. Output does not count (it moves
 * the write time), so a session that works in the background never looks
 * visited. Nothing is recorded and nothing polls: the times are read when the
 * key is pressed.
 *
 * ```
 *  ① the front tab's session   as ⌃⌘I finds it (foreground-session.ts)
 *  ② the running sessions with a terminal tab, minus ①, newest read first
 *  ③ skip a tab you only passed through on the way (`PASSED_MS`)
 *  ④ switch there, as a click on its row does
 * ```
 *
 * With another app in front (a browser, an editor), ① is empty and the key
 * goes to the session you were in last. When the front tab is a terminal tab
 * whose session cannot be told, it does nothing and says why: "previous"
 * means nothing without knowing the current one.
 */

import {
  type ForegroundDeps,
  type FrontSession,
  type Notice,
  noticeFor,
  resolveFrontSession,
} from './foreground-session';
import type { LiveSession } from './live-sessions';

export type IdentifiedSession = LiveSession & { sessionId: string };

/**
 * A tab left less than this after the tab before it was only passed on the
 * way (⌘⇧] across several tabs): the read times are the moments each was
 * left. Longer than stepping over a tab takes, shorter than reading one.
 */
export const PASSED_MS = 1000;

/**
 * The terminal a session is typed into: its own, or for a background session
 * (`claude --bg`) that of the `claude attach` viewer showing it. Null when no
 * tab shows it (its own tty is then the daemon's, or it has none).
 */
export const tabTtyOf = (s: LiveSession): string | null =>
  s.viewer ? s.viewer.tty : s.background ? null : s.tty;

export interface Visited {
  session: IdentifiedSession;
  /** When its terminal was last read, epoch ms. */
  readAt: number;
}

/**
 * The session to go back to, or null. `visited` is every candidate but the
 * front one, in any order.
 */
export const pickPrevious = (visited: readonly Visited[]): Visited | null => {
  const sorted = [...visited].sort((a, b) => b.readAt - a.readAt);
  let i = 0;
  while (i + 1 < sorted.length && sorted[i].readAt - sorted[i + 1].readAt < PASSED_MS) i++;
  return sorted[i] ?? null;
};

export type PreviousOutcome =
  | { kind: 'go'; session: IdentifiedSession }
  /** No other running session has a tab with a read time. */
  | { kind: 'none' }
  | { kind: 'front-unknown'; front: Exclude<FrontSession, { kind: 'front' }> };

export interface PreviousDeps extends Omit<ForegroundDeps, 'referenceOf'> {
  /** The access time of `/dev/<tty>`, epoch ms; null when it cannot be read. */
  ttyReadAt: (tty: string) => Promise<number | null>;
}

/**
 * Fronts that hold no session, so the newest visited one is the answer. The
 * rest leave open which session is in front.
 */
const holdsNoSession = (front: Exclude<FrontSession, { kind: 'front' }>): boolean =>
  front.kind === 'not-a-terminal' ||
  front.kind === 'codev-not-term' ||
  (front.kind === 'unresolved' && front.resolution.kind === 'none' && front.resolution.tty !== null);

export const resolvePreviousSession = async (deps: PreviousDeps): Promise<PreviousOutcome> => {
  // The listing is the slow half: started beside the front-tab read, once.
  const listing = deps.liveSessions();
  listing.catch(() => undefined); // awaited below; not every path gets there
  const frontPid = deps.frontmostPid?.().catch(() => null) ?? Promise.resolve(null);
  const front = await resolveFrontSession({
    ...deps,
    liveSessions: () => listing,
    frontmostPid: deps.frontmostPid ? () => frontPid : undefined,
  });
  if (front.kind !== 'front' && !holdsNoSession(front)) return { kind: 'front-unknown', front };

  let live: LiveSession[];
  try {
    live = await listing;
  } catch (e) {
    const error = e instanceof Error ? e.message.split('\n')[0] : String(e);
    return { kind: 'front-unknown', front: { kind: 'no-live', terminal: 'codev', error } };
  }
  const currentId = front.kind === 'front' ? front.session.sessionId : null;
  // By id: one session open in two tabs is one session here.
  const others = live.filter(
    (s): s is IdentifiedSession => !!s.sessionId && s.sessionId !== currentId && !!tabTtyOf(s),
  );
  const read = await Promise.all(
    others.map(async (session) => ({
      session,
      readAt: await deps.ttyReadAt(tabTtyOf(session) as string).catch((): null => null),
    })),
  );
  const visited = read.filter((v): v is Visited => v.readAt !== null);
  const pick = pickPrevious(visited);
  if (!pick) return { kind: 'none' };

  // An app whose tabs CodeV cannot read (VS Code, cmux) may itself hold the
  // session you are in: when the pick runs inside the app in front, that is
  // the current one, and the key goes to the one before it.
  if (front.kind === 'not-a-terminal' && deps.appPidOf) {
    const [app, inFront] = await Promise.all([
      deps.appPidOf(pick.session.viewer?.pid ?? pick.session.pid).catch((): null => null),
      frontPid,
    ]);
    if (app && inFront && app === inFront) {
      const before = pickPrevious(
        visited.filter((v) => v.session.sessionId !== pick.session.sessionId),
      );
      return before ? { kind: 'go', session: before.session } : { kind: 'none' };
    }
  }
  return { kind: 'go', session: pick.session };
};

/** The notification when the key goes nowhere. */
export const previousNoticeFor = (outcome: Exclude<PreviousOutcome, { kind: 'go' }>): Notice =>
  outcome.kind === 'none'
    ? {
        title: 'No previous session',
        body: 'No other Claude Code session is running in a terminal tab.',
      }
    : { title: 'No previous session', body: noticeFor(outcome.front).body };
