import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BASE_SHORTCUTS, SHORTCUT_KEYS } from '../shortcut-defaults';
import { findElement, findElements } from '../test-utils/find-element';
import { renderHook } from '../test-utils/render-hook';
import { ShortcutsTab } from './ShortcutsTab';
import { useShortcutSettings } from './use-shortcut-settings';

const [FIRST, SECOND] = SHORTCUT_KEYS;

/** The hook and the tab together, as the popup wires them. */
const setup = async (setShortcut: unknown = { success: true }) => {
  const api = {
    getShortcuts: vi.fn(async (): Promise<unknown> => null),
    setShortcut: vi.fn(async () => setShortcut),
    resetShortcuts: vi.fn(async () => ({ [FIRST]: 'Control+1' })),
    pauseShortcut: vi.fn(),
    resumeShortcut: vi.fn(),
  };
  const focus = vi.fn();
  vi.stubGlobal('window', { electronAPI: api });
  vi.stubGlobal('document', { querySelector: () => ({ focus }) });
  const h = await renderHook(useShortcutSettings, undefined);
  const buttons = (label: string) =>
    findElements(
      ShortcutsTab(h.current),
      (el) => el.type === 'button' && el.props.children === label,
    );
  return {
    api,
    focus,
    h,
    /** Clicks the nth button with this label. */
    click: (label: string, n = 0) =>
      h.run(() => buttons(label)[n].props.onClick()),
    press: (key: string, mods: Record<string, boolean> = {}) =>
      h.run(() =>
        findElement(
          ShortcutsTab(h.current),
          (el) => el.props.tabIndex === 0,
        ).props.onKeyDown({ key, preventDefault: () => undefined, ...mods }),
      ),
  };
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ShortcutsTab', () => {
  it('Edit pauses the shortcut, a combination is saved and shown', async () => {
    const { api, h, click, press } = await setup();
    await click('Edit');
    expect(api.pauseShortcut).toHaveBeenCalledWith(FIRST);
    await press('p', { metaKey: true, shiftKey: true });
    expect(api.setShortcut).toHaveBeenCalledWith(FIRST, 'Command+Shift+P');
    expect(h.current.shortcuts[FIRST]).toBe('Command+Shift+P');
    expect(h.current.editingShortcut).toBeNull();
  });

  it('a modifier alone waits; a key without one is an error', async () => {
    const { api, h, click, press } = await setup();
    await click('Edit');
    await press('Meta', { metaKey: true });
    expect(h.current.shortcutError).toBe('');
    await press('p');
    expect(h.current.shortcutError).toMatch(/^Need/);
    expect(h.current.editingShortcut).toBe(FIRST);
    expect(api.setShortcut).not.toHaveBeenCalled();
  });

  it('a refused combination keeps the editor open with the reason', async () => {
    const { h, click, press } = await setup({ success: false, error: 'taken' });
    await click('Edit');
    await press('p', { ctrlKey: true });
    expect(h.current.shortcutError).toBe('taken');
    expect(h.current.editingShortcut).toBe(FIRST);
    expect(h.current.shortcuts[FIRST]).toBe(BASE_SHORTCUTS[FIRST]);
  });

  it('Esc resumes the shortcut and puts the focus back in Settings', async () => {
    const { api, focus, h, click, press } = await setup();
    await click('Edit');
    await press('Escape');
    expect(api.resumeShortcut).toHaveBeenCalledWith(FIRST);
    expect(h.current.editingShortcut).toBeNull();
    await h.run(() => vi.runAllTimers());
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('editing another row resumes the one that was being edited', async () => {
    const { api, h, click } = await setup();
    await click('Edit');
    await click('Edit'); // the first row now says Cancel, so this is the second
    expect(api.resumeShortcut).toHaveBeenCalledWith(FIRST);
    expect(api.pauseShortcut).toHaveBeenLastCalledWith(SECOND);
    expect(h.current.editingShortcut).toBe(SECOND);
  });

  it('Reset shows what main answers, with defaults for the rest', async () => {
    const { h, click } = await setup();
    await click('Edit');
    await click('Reset');
    expect(h.current.shortcuts[FIRST]).toBe('Control+1');
    expect(h.current.shortcuts[SECOND]).toBe(BASE_SHORTCUTS[SECOND]);
    expect(h.current.editingShortcut).toBeNull();
  });
});
