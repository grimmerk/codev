import { afterEach, describe, expect, it, vi } from 'vitest';

import { findElement, findElements } from '../test-utils/find-element';
import { renderHook } from '../test-utils/render-hook';

/** The hook and the tab together, as the popup wires them. */
const setup = async (isMAS = false) => {
  const sent: unknown[][] = [];
  const send =
    (name: string) =>
    (...args: unknown[]) => {
      sent.push([name, ...args]);
    };
  const stored = new Map<string, string>();
  const dispatchEvent = vi.fn();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => stored.set(k, v),
  });
  vi.stubGlobal('window', {
    localStorage,
    dispatchEvent,
    electronAPI: {
      getAppMode: async () => 'normal',
      getSessionTerminalApp: async () => 'iterm2',
      getSessionTerminalMode: async () => 'tab',
      getDefaultSwitcherMode: async () => 'sessions',
      getIDEPreference: async () => 'VSCode',
      getLeftClickBehavior: async () => 'switcher_window',
      getIsMAS: async () => isMAS,
      getLoginItemSettings: async () => ({ openAtLogin: false }),
      checkIDEDataAccess: async () => false,
      setLoginItemSettings: send('setLoginItemSettings'),
      setAppMode: send('setAppMode'),
      setLeftClickBehavior: send('setLeftClickBehavior'),
      setDefaultSwitcherMode: send('setDefaultSwitcherMode'),
      setSessionTerminalApp: send('setSessionTerminalApp'),
      setSessionTerminalMode: send('setSessionTerminalMode'),
      notifyIDEPreferenceChanged: send('notifyIDEPreferenceChanged'),
      openFolderSelector: send('openFolderSelector'),
      openIDEDataSelector: send('openIDEDataSelector'),
    },
  });
  // Both read `window` when they load or run.
  const { useGeneralSettings } = await import('./use-general-settings');
  const { GeneralTab } = await import('./GeneralTab');
  const h = await renderHook(useGeneralSettings, { isOpen: true });
  const view = () => GeneralTab({ ...h.current, workingFolderPath: '/x' });
  return {
    h,
    sent,
    stored,
    dispatchEvent,
    /** Picks a value in the select that offers it. */
    pick: (value: string) =>
      h.run(() =>
        findElement(
          view(),
          (el) =>
            el.type === 'select' &&
            findElements(el, (o) => o.props.value === value).some(
              (o) => o.type === 'option',
            ),
        ).props.onChange({ target: { value } }),
      ),
    selected: () =>
      findElements(view(), (el) => el.type === 'select').map(
        (el) => el.props.value,
      ),
    view,
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GeneralTab', () => {
  it('Launch at Login tells the system, and shows the new value', async () => {
    const { h, sent, view } = await setup();
    const box = () => findElement(view(), (el) => el.props.type === 'checkbox');
    expect(box().props.checked).toBe(false);
    for (const checked of [true, false]) {
      await h.run(() => box().props.onChange({ target: { checked } }));
      expect(sent.pop()).toEqual(['setLoginItemSettings', checked]);
      expect(box().props.checked).toBe(checked);
    }
  });

  it.each([
    ['menubar', 'setAppMode'],
    ['pure_chat', 'setLeftClickBehavior'],
    ['projects', 'setDefaultSwitcherMode'],
    ['ghostty', 'setSessionTerminalApp'],
    ['window', 'setSessionTerminalMode'],
    ['Cursor', 'notifyIDEPreferenceChanged'],
  ])('%s goes out through %s, once, and is shown', async (value, call) => {
    const { pick, sent, selected } = await setup();
    await pick(value);
    expect(sent).toEqual([[call, value]]);
    expect(selected()).toContain(value);
  });

  it('the launch terminal that is the IDE has the name of the chosen one', async () => {
    const { pick, view } = await setup();
    const label = () =>
      findElement(view(), (el) => el.type === 'option' && el.props.value === 'vscode').props.children;
    expect(label()).toBe('VS Code');
    await pick('Cursor');
    expect(label()).toBe('Cursor');
  });

  it('hiding the Projects tab is stored and announced to the switcher', async () => {
    const { pick, stored, dispatchEvent, selected } = await setup();
    await pick('hidden');
    expect([...stored.values()]).toEqual(['0']);
    expect(dispatchEvent.mock.calls[0][0].detail).toBe(false);
    expect(selected()).toContain('hidden');
  });

  it('the folder button opens the folder picker', async () => {
    const { h, sent, view } = await setup();
    const button = findElement(view(), (el) => el.type === 'button');
    await h.run(() => button.props.onClick());
    expect(sent).toEqual([['openFolderSelector']]);
  });

  it('a Mac App Store build can ask for the IDE data of the chosen IDE', async () => {
    const { h, pick, sent, view } = await setup(true);
    await pick('Cursor');
    const grant = findElement(view(), (el) => el.props.children === 'Grant');
    await h.run(() => grant.props.onClick());
    expect(sent.pop()).toEqual(['openIDEDataSelector', 'Cursor']);
  });
});
