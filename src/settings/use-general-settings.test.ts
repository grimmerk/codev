import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { useGeneralSettings } from './use-general-settings';

const setup = (over: Record<string, unknown> = {}) => {
  const api = {
    getAppMode: vi.fn(async () => 'menubar'),
    getSessionTerminalApp: vi.fn(async () => 'ghostty'),
    getSessionTerminalMode: vi.fn(async () => 'window'),
    getDefaultSwitcherMode: vi.fn(async () => 'terminal'),
    getIDEPreference: vi.fn(async () => 'Cursor'),
    getLeftClickBehavior: vi.fn(async () => 'pure_chat'),
    getIsMAS: vi.fn(async () => false),
    checkIDEDataAccess: vi.fn(async () => true),
    getLoginItemSettings: vi.fn(async () => ({ openAtLogin: true })),
    setLoginItemSettings: vi.fn(),
    ...over,
  };
  vi.stubGlobal('window', {
    electronAPI: api,
    localStorage: { getItem: () => null },
  });
  return api;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useGeneralSettings', () => {
  it('reads every value when the popup mounts, before Settings is opened', async () => {
    setup();
    const h = await renderHook(useGeneralSettings, { isOpen: false });
    expect(h.current).toMatchObject({
      appModeState: 'menubar',
      sessionTerminalApp: 'ghostty',
      sessionTerminalMode: 'window',
      defaultSwitcherMode: 'terminal',
      idePreference: 'Cursor',
      leftClickBehavior: 'pure_chat',
      isMASBuild: false,
    });
  });

  it('keeps a default for a value main does not have', async () => {
    setup({
      getSessionTerminalApp: async () => '',
      getAppMode: async () => undefined,
    });
    const h = await renderHook(useGeneralSettings, { isOpen: false });
    expect(h.current.sessionTerminalApp).toBe('iterm2');
    expect(h.current.appModeState).toBe('normal');
  });

  it('reads Launch at Login each time Settings opens, the rest once', async () => {
    const api = setup();
    const h = await renderHook(useGeneralSettings, { isOpen: false });
    expect(api.getLoginItemSettings).not.toHaveBeenCalled();
    await h.rerender({ isOpen: true });
    expect(h.current.launchAtLogin).toBe(true);
    await h.rerender({ isOpen: false });
    await h.rerender({ isOpen: true });
    expect(api.getLoginItemSettings).toHaveBeenCalledTimes(2);
    expect(api.getAppMode).toHaveBeenCalledTimes(1);
  });

  it('asks for IDE data access in a Mac App Store build only', async () => {
    const other = setup();
    await renderHook(useGeneralSettings, { isOpen: false });
    expect(other.checkIDEDataAccess).not.toHaveBeenCalled();
    const mas = setup({ getIsMAS: async () => true });
    const h = await renderHook(useGeneralSettings, { isOpen: false });
    // Of the first render, as before the split: not the preference just read.
    expect(mas.checkIDEDataAccess).toHaveBeenCalledWith('VSCode');
    expect(h.current.ideDataAccessGranted).toBe(true);
  });
});
