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
 * How far apart the press and the activation may be to belong together.
 * AppKit activates on the mouse-down itself, so the activation is at most a
 * moment before the renderer's report of it arrives; after it, a busy main
 * process may deliver the event late. An activation well before the press
 * (⌃⌘R opened the switcher, then a click on the card) is not the click's.
 */
export const HANDBACK_BEFORE_MS = 500;
export const HANDBACK_AFTER_MS = 1500;

export interface HandbackFacts {
  /** The app in front when the pointer came onto the pill (null: unknown). */
  frontPid: number | null;
  /** CodeV's own pid: if it was in front already, nothing was taken. */
  ownPid: number;
  press: { kind: PillPressKind; at: number } | null;
  /** When CodeV last became the active app (null: not since the press). */
  activeAt: number | null;
}

/** The pid to activate again, or null to do nothing. */
export const handBackTo = (f: HandbackFacts): number | null => {
  if (f.frontPid === null || f.frontPid <= 0 || f.frontPid === f.ownPid) return null;
  if (!f.press || f.press.kind !== 'stay' || f.activeAt === null) return null;
  // Either order: AppKit activates on mouse-down, and the renderer's report
  // of the same mouse-down may reach main before or after that event.
  const d = f.activeAt - f.press.at;
  if (d < -HANDBACK_BEFORE_MS || d > HANDBACK_AFTER_MS) return null;
  return f.frontPid;
};

/** The pill page's press, as the renderer reports it; anything else is ignored. */
export const pressKindOf = (raw: unknown): PillPressKind | null =>
  raw === 'open' || raw === 'stay' ? raw : null;
