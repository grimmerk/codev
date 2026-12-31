/** Settings → Sessions → "Rex terminals in the Term tab" (src/rex-live), off by default. */
export const REX_LIVE_KEY = 'codev.rexLive';
/** Sent on window when the setting changes (detail: boolean). */
export const REX_LIVE_EVENT = 'codev-rex-live';

export const readRexLive = (): boolean => {
  try {
    return window.localStorage.getItem(REX_LIVE_KEY) === 'on';
  } catch {
    return false;
  }
};

export const storeRexLive = (on: boolean): void => {
  try {
    window.localStorage.setItem(REX_LIVE_KEY, on ? 'on' : 'off');
  } catch {
    // Best effort, like the other UI toggles.
  }
  window.dispatchEvent(new CustomEvent(REX_LIVE_EVENT, { detail: on }));
};
