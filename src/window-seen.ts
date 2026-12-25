/**
 * Can the switcher window be seen? Much in it stops while `document.hidden`:
 * the live view's readings, "Waiting for you", the tail of the conversation in
 * the side panel. But the page is not told (measured on macOS 27 with Electron 41.1.0:
 * after `hide()` the property stayed false and `visibilitychange` never came), so all
 * of that went on behind a hidden window, all day. The main process knows, and
 * says it here; the page then gives the answer that every browser would give.
 */
import type { BrowserWindow } from 'electron';

export const WINDOW_SEEN = 'window-seen';

type Window = Pick<BrowserWindow, 'isDestroyed' | 'isMinimized' | 'isVisible' | 'on' | 'webContents'>;

/**
 * Main process: tells the page of `window` whether it can be seen. Call it
 * before anything else listens to `focus`: what a focus starts asks for it.
 */
export const tellWhetherSeen = (window: Window): void => {
  const tell = (seen: boolean) => () => {
    if (!window.isDestroyed()) window.webContents.send(WINDOW_SEEN, seen);
  };
  // `focus` too: the window can get it before it reports that it is shown.
  for (const event of ['show', 'restore', 'focus'] as const) window.on(event as 'show', tell(true));
  for (const event of ['hide', 'minimize'] as const) window.on(event as 'hide', tell(false));
  // A page that loads (again) knows nothing yet.
  window.webContents.on('did-finish-load', () => tell(window.isVisible() && !window.isMinimized())());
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
