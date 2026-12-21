// Settings → Sessions → "When the window opens, show": all sessions, or
// the running ones only (the live scope, the same state as the `● N live`
// chip and `is:live`).
//
// All is the default and changes nothing. With Running only, the live
// scope is applied each time the window shows on the Sessions tab and each
// time the Sessions tab is entered; the chip still widens it to every
// session until the next open. The last scope used is NOT remembered: the
// setting alone says what an open shows, so there is one rule to learn.
// A saved list being viewed is left as it is — it is a scope too, and one
// someone is working through (switcher-ui.tsx, the focus handler).

export type SessionsOpenScope = 'all' | 'live';

export const SESSIONS_OPEN_SCOPE_KEY = 'codev.sessionsOpenScope';
/** Sent on window when Settings changes it (detail: SessionsOpenScope). */
export const SESSIONS_OPEN_SCOPE_EVENT = 'codev-sessions-open-scope';

export const readSessionsOpenScope = (storage: Pick<Storage, 'getItem'> | undefined): SessionsOpenScope => {
  try {
    return storage?.getItem(SESSIONS_OPEN_SCOPE_KEY) === 'live' ? 'live' : 'all';
  } catch {
    return 'all';
  }
};

/** Should opening the Sessions tab turn the live scope on now? */
export const opensLiveScope = (opts: {
  setting: SessionsOpenScope;
  liveOnly: boolean;
  viewingList: boolean;
}): boolean => opts.setting === 'live' && !opts.liveOnly && !opts.viewingList;
