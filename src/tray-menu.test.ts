import { describe, expect, it, vi } from 'vitest';
import { BASE_SHORTCUTS, SHORTCUT_LABELS } from './shortcut-defaults';
import { buildTrayMenuTemplate, TrayMenuItem } from './tray-menu';

const actions = () => ({
  toggleAppMode: vi.fn(),
  openAIAssistantSettings: vi.fn(),
  openApiKeySettings: vi.fn(),
  openLeftClickSettings: vi.fn(),
  openIDESettings: vi.fn(),
});

const flat = (items: TrayMenuItem[]): TrayMenuItem[] =>
  items.flatMap((i) => [i, ...(i.submenu ? flat(i.submenu) : [])]);

describe('tray menu', () => {
  it('names the mode it switches to, in the header words', () => {
    expect(buildTrayMenuTemplate('normal', BASE_SHORTCUTS, actions())[0].label).toBe('Switch to Menu Bar Mode');
    expect(buildTrayMenuTemplate('menubar', BASE_SHORTCUTS, actions())[0].label).toBe('Switch to Normal Mode');
  });

  it('wires every Settings item to its own action, each ending in an ellipsis', () => {
    const a = actions();
    const settings = buildTrayMenuTemplate('normal', BASE_SHORTCUTS, a).find((i) => i.label === 'Settings');
    expect(settings?.submenu?.every((i) => i.label?.endsWith('…'))).toBe(true);
    settings?.submenu?.forEach((i) => i.click?.());
    expect(a.openAIAssistantSettings).toHaveBeenCalledTimes(1);
    expect(a.openApiKeySettings).toHaveBeenCalledTimes(1);
    expect(a.openLeftClickSettings).toHaveBeenCalledTimes(1);
    expect(a.openIDESettings).toHaveBeenCalledTimes(1);
  });

  it('shows each global shortcut in the shortcut column, not bound and not in the label', () => {
    const rows = flat(buildTrayMenuTemplate('normal', BASE_SHORTCUTS, actions())).filter(
      (i) => i.registerAccelerator === false,
    );
    for (const key of Object.keys(BASE_SHORTCUTS) as (keyof typeof BASE_SHORTCUTS)[]) {
      const row = rows.find((r) => r.label === SHORTCUT_LABELS[key]);
      expect(row?.accelerator, key).toBe(BASE_SHORTCUTS[key]);
      expect(row?.label).not.toMatch(/Cmd|Ctrl|\+|⌘/);
    }
  });

  it('follows a customised shortcut and drops an empty one rather than passing it to Electron', () => {
    const custom = { ...BASE_SHORTCUTS, aiChat: '', terminal: 'Command+Alt+T' };
    const items = flat(buildTrayMenuTemplate('normal', custom, actions()));
    expect(items.find((i) => i.label === SHORTCUT_LABELS.terminal)?.accelerator).toBe('Command+Alt+T');
    expect(items.find((i) => i.label === SHORTCUT_LABELS.aiChat)?.accelerator).toBeUndefined();
  });

  it('ends with Quit, after a separator', () => {
    const menu = buildTrayMenuTemplate('normal', BASE_SHORTCUTS, actions());
    expect(menu[menu.length - 1]).toMatchObject({ role: 'quit', label: 'Quit CodeV' });
    expect(menu[menu.length - 2].type).toBe('separator');
  });
});
