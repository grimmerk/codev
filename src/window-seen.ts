/**
 * Can the switcher window be seen? Much in it stops while `document.hidden`:
 * the live view's readings, "Waiting for you", the tail of the conversation in
 * the side panel. But the page is not told (measured on macOS 27 with Electron
 * 41.1.0: after `hide()` the property stayed false and `visibilitychange` never
 * came), so all of that went on behind a hidden window, all day. The main
 * process knows, and says it here; the page then gives the answer that every
 * browser would give.
 */
import type { BrowserWindow } from 'electron';

export const WINDOW_SEEN = 'window-seen';

type Window = Pick<BrowserWindow, 'isDestroyed' | 'isMinimized' | 'isVisible' | 'on' | 'webContents'>;

/** Main process: tells the page of `window` whether it can be seen, as it is now. */
export const tellSeen = (window: Window): void => {
  if (!window.isDestroyed()) window.webContents.send(WINDOW_SEEN, window.isVisible() && !window.isMinimized());
};

/** A window that goes loses the focus first; a moment later it is gone, also one that shrinks into the Dock. */
export const LOOK_AFTER_BLUR_MS = [100, 1500] as const;

/**
 * Main process, once for each window. `show` and `hide` do not come either
 * (the same measurement), but `isVisible()` is right at once, and `focus` and
 * `blur` come. So it is looked at after those, and `tellSeen` is called where
 * CodeV shows or hides the window itself. Call this before anything else
 * listens to `focus`: what a focus starts asks the page.
 */
export const tellWhetherSeen = (window: Window): void => {
  const tell = () => tellSeen(window);
  // Where they do come, good.
  for (const event of ['show', 'hide', 'minimize', 'restore'] as const) window.on(event as 'show', tell);
  window.on('focus', () => {
    if (!window.isDestroyed()) window.webContents.send(WINDOW_SEEN, true);
  });
  window.on('blur', () => LOOK_AFTER_BLUR_MS.forEach((ms) => setTimeout(tell, ms)));
  // A page that loads (again) knows nothing yet.
  window.webContents.on('did-finish-load', tell);
};

/** The page: `document.hidden` and `visibilitychange` go by what the main process says, from the first word of it on. */
export const followWindow = (doc: Document, onSeen: (callback: (event: unknown, seen: boolean) => void) => void): void => {
  onSeen((_event, seen) => {
    const was = doc.hidden;
    Object.defineProperties(doc, {
      hidden: { configurable: true, value: !seen },
      visibilityState: { configurable: true, value: seen ? 'visible' : 'hidden' },
    });
    if (doc.hidden !== was) doc.dispatchEvent(new Event('visibilitychange'));
  });
};
