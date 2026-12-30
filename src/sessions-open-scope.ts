// Settings → Sessions → "When the window opens, show": all sessions, or
// the running ones only (the live scope, the same state as the `● N live`
// chip and `is:live`).
//
// All is the default and changes nothing. With Running only, the live
// scope is applied each time the window is asked for on the Sessions tab (a
// shortcut, the Dock icon, the tray: hidden or only behind other windows),
// each time the tab is entered, when a saved list is left, and at once when
// the setting is chosen. The chip still widens it to every session until the
// next of these; a click on the window and ⌘-Tab are not among them. The
// last scope used is NOT remembered: the setting alone says what an open
// shows, so there is one rule to learn. A saved list being viewed is left as
// it is — it is a scope too, and one someone is working through
// (register-listeners.ts, the focus handler).
//
// It is about what an open SHOWS, not about what can be found: a search looks
// at every session, running ones first, and clearing it brings the running
// ones back (`searchesAll` in session-list-view.ts). A click on the chip is a
// wish of its own and keeps a search among the running ones.
//
// With All, an open undoes only a live scope this setting put there (it
// was switched from Running only meanwhile); a live scope turned on with
// the chip stays across opens, as it always has.

export type SessionsOpenScope = 'all' | 'live';

export const SESSIONS_OPEN_SCOPE_KEY = 'codev.sessionsOpenScope';
/** Sent on window when Settings changes it (detail: SessionsOpenScope). */
export const SESSIONS_OPEN_SCOPE_EVENT = 'codev-sessions-open-scope';

export const readSessionsOpenScope = (
  storage: Pick<Storage, 'getItem'> | undefined,
): SessionsOpenScope => {
  try {
    return storage?.getItem(SESSIONS_OPEN_SCOPE_KEY) === 'live'
      ? 'live'
      : 'all';
  } catch {
    return 'all';
  }
};

/** What opening the Sessions tab does to the live scope: turn it on, off, or nothing. */
export const openScopeChange = (opts: {
  setting: SessionsOpenScope;
  liveOnly: boolean;
  /** The live scope is on because this setting turned it on (not the chip). */
  liveFromSetting: boolean;
  viewingList: boolean;
}): 'live' | 'all' | null => {
  if (opts.viewingList) return null;
  if (opts.setting === 'live') return opts.liveOnly ? null : 'live';
  return opts.liveOnly && opts.liveFromSetting ? 'all' : null;
};
