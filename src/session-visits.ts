/**
 * Which session tabs you were in, newest last: what ⌃⌘B goes back through
 * (previous-session.ts).
 *
 * No terminal reports "the front tab changed", and asking it every second
 * would run an AppleScript all day. So two sources, a cheap one that says
 * WHEN to ask and an exact one that says WHERE you are:
 *
 * - The read time of each session's terminal (`stat /dev/ttysNNN`, what `w`
 *   prints as idle time). A program reads its terminal when you type into it,
 *   and when its tab gains or loses the focus, since Claude Code asks for
 *   that report. Output does not count.
 * - The terminal app, asked for its front tab once such a read was seen.
 *
 * The read time alone is not enough. Measured on a day of real use
 * (2026-12-24, 43 changes of tab, a dozen tabs closed in between): the tab
 * read last was the one visited last in only 21 of them, because closing a
 * tab or changing the window hands the focus through other tabs for a moment.
 *
 * ```
 *  every 500 ms  stat the ttys of the running sessions
 *                  read, and not the tab known to be in front?
 *                      │ 700 ms later (a tab only passed is then behind you)
 *                      ▼        ◄── also after CodeV itself switched
 *                ask the terminal for its front tab ──► a session's? note it
 * ```
 *
 * Kept in memory only, tty and time, no titles.
 */

export interface Visit {
  tty: string;
  /** Epoch ms when the tab was seen in front. */
  at: number;
}

export interface VisitDeps {
  /** The ttys that show a running session now. */
  sessionTtys: () => Promise<string[]>;
  /** The access time of `/dev/<tty>`, epoch ms; null when it is gone. */
  ttyReadAt: (tty: string) => Promise<number | null>;
  /** The tty of the front tab of the app in front; null when there is none. Rejects when nobody answered. */
  frontTty: () => Promise<string | null>;
  now?: () => number;
}

export const LOOK_EVERY_MS = 500;
export const SETTLE_MS = 700;
/** The list of ttys is read again this often: it costs a `ps`. */
const TTYS_EVERY_MS = 30_000;
/** A tty that is read although its tab is behind is left alone for this long, doubling. */
const QUIET_FIRST_MS = 2_000;
const QUIET_MAX_MS = 60_000;
/** A terminal that did not answer (a busy Mac: seconds) is asked again this soon, so many times. */
const AGAIN_MS = 1_500;
const TRIES = 8;
const KEEP = 20;

export interface VisitRecorder {
  /** Newest last; each tty once. */
  visits: () => readonly Visit[];
  /** One look; the timer's job. */
  look: () => Promise<void>;
  /** This tab is in front now (the key was pressed there). */
  note: (tty: string) => void;
  /**
   * CodeV itself has just switched to a tab: ask which one is in front, in a
   * moment. Coming from CodeV's window, no tab loses the focus, and the new
   * one may not read its terminal until you type or leave (seen under load).
   */
  switched: () => void;
}

export const createVisitRecorder = (deps: VisitDeps): VisitRecorder => {
  const now = deps.now ?? Date.now;
  let visits: Visit[] = [];
  let ttys: string[] = [];
  let ttysAt = -Infinity;
  const lastRead = new Map<string, number>();
  /** ttys read while behind: when they count again, and the next pause. */
  const quiet = new Map<string, { until: number; pause: number }>();
  let askAt: number | null = null;
  let suspects = new Set<string>();
  let busy = false;
  let failed = 0;

  const front = (): string | null => (visits.length ? visits[visits.length - 1].tty : null);

  // Any tab: whether a session runs there is decided when the key is pressed.
  const note = (tty: string): void => {
    visits = [...visits.filter((v) => v.tty !== tty), { tty, at: now() }].slice(-KEEP);
  };

  const ask = async (): Promise<void> => {
    let tty: string | null;
    try {
      tty = await deps.frontTty();
    } catch {
      // Not "no tab": unknown. What was read still needs an answer.
      askAt = ++failed < TRIES ? now() + AGAIN_MS : null;
      return;
    }
    failed = 0;
    const asked = suspects;
    suspects = new Set();
    askAt = null;
    if (tty && !ttys.includes(tty)) ttysAt = -Infinity; // a session may just have started there
    for (const t of asked) {
      if (t === tty) continue;
      const pause = Math.min(QUIET_MAX_MS, (quiet.get(t)?.pause ?? QUIET_FIRST_MS / 2) * 2);
      quiet.set(t, { until: now() + pause, pause });
    }
    if (!tty) return;
    quiet.delete(tty);
    note(tty);
  };

  const look = async (): Promise<void> => {
    if (busy) return; // a slow answer: the next look comes soon
    busy = true;
    try {
      if (now() - ttysAt >= TTYS_EVERY_MS) {
        ttysAt = now();
        ttys = await deps.sessionTtys().catch(() => ttys);
        for (const t of [...lastRead.keys()]) if (!ttys.includes(t)) lastRead.delete(t);
      }
      await Promise.all(
        ttys.map(async (tty) => {
          const at = await deps.ttyReadAt(tty).catch((): null => null);
          if (at === null) return;
          const before = lastRead.get(tty);
          lastRead.set(tty, at);
          if (before === undefined || at === before || tty === front()) return;
          if ((quiet.get(tty)?.until ?? 0) > now()) return;
          suspects.add(tty);
          askAt ??= now() + SETTLE_MS;
        }),
      );
      if (askAt !== null && now() >= askAt) await ask();
    } finally {
      busy = false;
    }
  };

  const switched = (): void => {
    askAt = now() + SETTLE_MS;
  };

  return { visits: () => visits, look, note, switched };
};
