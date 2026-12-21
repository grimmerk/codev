/**
 * Give the front back after a click on the notch pill made CodeV the active
 * app (macOS 27).
 *
 * The pill is a non-activating panel (`type: 'panel'`, `focusable: false`,
 * `showInactive()`), so a click on it should leave the app in front where
 * it is. On macOS 27 it does not: Electron's panel is not a real NSPanel and
 * AppKit activates the app on the click (electron/electron#53889, open; the
 * proposed fix was closed unmerged). The real fix is a private AppKit call
 * from native code; for a minor annoyance this file does the cheap thing
 * instead: remember which app was in front when the pointer came onto the
 * pill, and if a click that does not switch anywhere (Allow, Deny, the card
 * itself) made CodeV active, activate that app again.
 *
 * A click that switches to a session (Open, a row, the pill itself) is left
 * alone: the switch brings the session's terminal forward on its own, and
 * handing the front back to the previous app could undo it.
 */

/** What a press on the pill does: switch to a session, or stay where it is. */
export type PillPressKind = 'open' | 'stay';

/**
 * How far apart a press and an activation may be to belong together.
 * AppKit activates on the mouse-down itself, so the activation is at most a
 * moment before the renderer's report of it arrives; after it, a busy main
 * process may deliver the event late. An activation well before the press
 * (⌃⌘R opened the switcher, then a click on the card) is not the click's.
 */
export const HANDBACK_BEFORE_MS = 500;
export const HANDBACK_AFTER_MS = 1500;

/**
 * The state of one hover over the pill. Each activation belongs to at most
 * one press — the press it follows (within HANDBACK_AFTER_MS), or else the
 * next press (within HANDBACK_BEFORE_MS) — and is spent by it, whatever its
 * kind: an Open click that activated CodeV cannot lend its activation to an
 * Allow clicked a moment later. Each method returns the pid to activate
 * again, or null.
 */
export class HandbackTracker {
  private frontPid: number | null = null;
  private press: { kind: PillPressKind; at: number } | null = null;
  /** An activation no press has claimed yet. */
  private unclaimedActiveAt: number | null = null;
  /** A `stay` press that claimed an activation before the front app was known. */
  private owed = false;

  constructor(private readonly ownPid: number) {}

  /** The pointer came onto the pill: a new hover, nothing carried over. */
  enter(): void {
    this.frontPid = null;
    this.press = null;
    this.unclaimedActiveAt = null;
    this.owed = false;
  }

  /** The app that was in front when the pointer came on (it may arrive late). */
  front(pid: number | null): number | null {
    this.frontPid =
      pid !== null && Number.isInteger(pid) && pid > 0 ? pid : null;
    if (!this.owed) return null;
    this.owed = false;
    return this.target();
  }

  pressed(kind: PillPressKind, now: number): number | null {
    this.press = { kind, at: now };
    this.owed = false;
    const a = this.unclaimedActiveAt;
    this.unclaimedActiveAt = null;
    if (a === null || now - a > HANDBACK_BEFORE_MS) return null;
    return this.claim();
  }

  becameActive(now: number): number | null {
    if (
      this.press &&
      now - this.press.at >= 0 &&
      now - this.press.at <= HANDBACK_AFTER_MS
    ) {
      return this.claim();
    }
    this.unclaimedActiveAt = now;
    return null;
  }

  /** The current press takes the activation; only a `stay` press gives the front back. */
  private claim(): number | null {
    const kind = this.press?.kind;
    this.press = null;
    if (kind !== 'stay') return null;
    if (this.frontPid === null) {
      // The lookup has not answered yet: hand back when it does.
      this.owed = true;
      return null;
    }
    return this.target();
  }

  private target(): number | null {
    return this.frontPid !== null && this.frontPid !== this.ownPid
      ? this.frontPid
      : null;
  }
}

/** The pill page's press, as the renderer reports it; anything else is ignored. */
export const pressKindOf = (raw: unknown): PillPressKind | null =>
  raw === 'open' || raw === 'stay' ? raw : null;
