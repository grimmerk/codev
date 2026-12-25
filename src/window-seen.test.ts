import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { followWindow, LOOK_AFTER_BLUR_MS, tellWhetherSeen, WINDOW_SEEN } from './window-seen';

const fakeWindow = () => {
  const state = { visible: false, minimized: false, destroyed: false };
  const webContents = Object.assign(new EventEmitter(), { send: vi.fn() });
  const window = Object.assign(new EventEmitter(), {
    webContents, isVisible: () => state.visible, isMinimized: () => state.minimized, isDestroyed: () => state.destroyed,
  });
  tellWhetherSeen(window as unknown as Parameters<typeof tellWhetherSeen>[0]);
  return { state, window, webContents, last: () => webContents.send.mock.calls.at(-1) };
};

describe('tellWhetherSeen', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('a focus says so before anybody who listens to it does anything', () => {
    const { window, webContents } = fakeWindow();
    window.on('focus', () => webContents.send('window-focus'));
    window.emit('focus');
    expect(webContents.send.mock.calls).toEqual([[WINDOW_SEEN, true], ['window-focus']]);
  });
  it('looks after the focus is lost: gone, or only behind another window', () => {
    const { state, window, last } = fakeWindow();
    state.visible = true;
    window.emit('blur');
    vi.advanceTimersByTime(LOOK_AFTER_BLUR_MS[0]);
    expect(last()).toEqual([WINDOW_SEEN, true]);
    window.emit('blur');
    state.visible = false;
    vi.advanceTimersByTime(LOOK_AFTER_BLUR_MS[0]);
    expect(last()).toEqual([WINDOW_SEEN, false]);
  });
  it('one that shrinks into the Dock is still there for a moment', () => {
    const { state, window, last } = fakeWindow();
    state.visible = true;
    window.emit('blur');
    vi.advanceTimersByTime(LOOK_AFTER_BLUR_MS[0]);
    state.minimized = true;
    vi.advanceTimersByTime(LOOK_AFTER_BLUR_MS[1]);
    expect(last()).toEqual([WINDOW_SEEN, false]);
  });
  it('tells a page that loads how it is', () => {
    const { state, webContents, last } = fakeWindow();
    webContents.emit('did-finish-load');
    expect(last()).toEqual([WINDOW_SEEN, false]);
    state.visible = true;
    webContents.emit('did-finish-load');
    expect(last()).toEqual([WINDOW_SEEN, true]);
  });
  it('says nothing to a window that is gone', () => {
    const { state, window, webContents } = fakeWindow();
    window.emit('blur');
    state.destroyed = true;
    window.emit('focus');
    vi.runAllTimers();
    expect(webContents.send).not.toHaveBeenCalled();
  });
});

describe('followWindow', () => {
  const page = () => {
    let say: (seen: boolean) => void = () => undefined;
    const doc = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' }) as unknown as Document;
    followWindow(doc, (callback) => (say = (seen) => callback({}, seen)));
    const heard: boolean[] = [];
    doc.addEventListener('visibilitychange', () => heard.push(doc.hidden));
    return { doc, heard, say: (seen: boolean) => say(seen) };
  };
  it('leaves the page as it is until the first word', () => {
    expect(page().doc.hidden).toBe(false);
  });
  it('the page is hidden and seen as the window is, with an event for each change and none without', () => {
    const { doc, heard, say } = page();
    say(false);
    expect([doc.hidden, doc.visibilityState]).toEqual([true, 'hidden']);
    say(false);
    say(true);
    say(true);
    expect([doc.hidden, doc.visibilityState]).toEqual([false, 'visible']);
    expect(heard).toEqual([true, false]);
  });
});
