import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';

import { followWindow, tellWhetherSeen, WINDOW_SEEN } from './window-seen';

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
  it('says each time the window comes or goes', () => {
    const { window, last } = fakeWindow();
    for (const [event, seen] of [['show', true], ['hide', false], ['restore', true], ['minimize', false]] as const) {
      window.emit(event);
      expect([event, ...(last() ?? [])]).toEqual([event, WINDOW_SEEN, seen]);
    }
  });
  it('a focus says so before anybody who listens to it does anything', () => {
    const { window, webContents } = fakeWindow();
    window.on('focus', () => webContents.send('window-focus'));
    window.emit('focus');
    expect(webContents.send.mock.calls).toEqual([[WINDOW_SEEN, true], ['window-focus']]);
  });
  it('tells a page that loads how it is', () => {
    const { state, webContents, last } = fakeWindow();
    webContents.emit('did-finish-load');
    expect(last()).toEqual([WINDOW_SEEN, false]);
    state.visible = true;
    webContents.emit('did-finish-load');
    expect(last()).toEqual([WINDOW_SEEN, true]);
    state.minimized = true;
    webContents.emit('did-finish-load');
    expect(last()).toEqual([WINDOW_SEEN, false]);
  });
  it('says nothing to a window that is gone', () => {
    const { state, window, webContents } = fakeWindow();
    state.destroyed = true;
    window.emit('hide');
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
