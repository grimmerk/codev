import { describe, expect, it, vi } from 'vitest';

import { LaunchAccountPicker } from './LaunchAccountPicker';
import { GroupPrompt, PinGroupDialog } from './PinGroupDialog';
import { SaveListDialog, SaveListPrompt } from './SaveListDialog';
import { SearchHelp } from './SearchHelp';
import { elementsOf, fakeEvent, textOf, theElement } from './test-elements';

const dialogOf = (tree: any) =>
  theElement(tree, (e) => e.props.role === 'dialog');
const inputOf = (tree: any) => theElement(tree, (e) => e.type === 'input');

describe('SaveListDialog', () => {
  const setup = (prompt: SaveListPrompt) => {
    const props = {
      closeSaveListPrompt: vi.fn(),
      saveList: vi.fn(async () => undefined),
      setSaveListPrompt: vi.fn(),
      saveListPrompt: prompt,
      sessionLists: [
        { id: 'a', name: 'Morning', members: [], createdAt: '' },
      ] as any[],
    };
    return { props, tree: SaveListDialog(props) };
  };

  it('saves on Enter, closes on Esc, and keeps every key from the list', () => {
    const { props, tree } = setup({ name: 'x', count: 2 });
    const enter = fakeEvent({ key: 'Enter' });
    dialogOf(tree).props.onKeyDown(enter);
    expect(props.saveList).toHaveBeenCalledTimes(1);
    expect(enter.calls).toEqual(['stopPropagation', 'preventDefault']);
    expect(props.closeSaveListPrompt).not.toHaveBeenCalled();

    dialogOf(tree).props.onKeyDown(fakeEvent({ key: 'Escape' }));
    expect(props.closeSaveListPrompt).toHaveBeenCalledTimes(1);

    const letter = fakeEvent({ key: 'd' });
    dialogOf(tree).props.onKeyDown(letter);
    expect(letter.calls).toEqual(['stopPropagation']);
    expect(props.saveList).toHaveBeenCalledTimes(1);
  });

  it('typing changes the name and nothing else of the prompt', () => {
    const { props, tree } = setup({ name: 'x', count: 2, renameId: 'a' });
    inputOf(tree).props.onChange({ target: { value: 'xy' } });
    expect(props.setSaveListPrompt).toHaveBeenCalledWith({
      name: 'xy',
      count: 2,
      renameId: 'a',
    });
  });

  it('offers the old name when renaming, a free name when saving', () => {
    const rename = setup({ name: '', count: 1, renameId: 'a' });
    expect(inputOf(rename.tree).props.placeholder).toBe('Morning');
    expect(textOf(rename.tree)).toContain('Rename this list (1 session)');
    const save = setup({ name: '', count: 3 });
    expect(inputOf(save.tree).props.placeholder).not.toBe('Morning');
    expect(textOf(save.tree)).toContain('Save 3 sessions as a list');
  });
});

describe('PinGroupDialog', () => {
  const assign: GroupPrompt = {
    mode: 'assign',
    session: { sessionId: 's1' },
    pinned: true,
    current: 'Work',
    name: '',
    active: -1,
  };
  const options = [
    { label: 'Home', value: 'Home' },
    { label: 'No group', value: null as string | null },
  ];
  const setup = (groupPrompt: GroupPrompt, opts = options) => {
    const props = {
      groupPromptOptions: vi.fn(() => opts),
      groupPrompt,
      pinGroupNames: ['Work', 'Home'],
      closeGroupPrompt: vi.fn(),
      submitGroupPrompt: vi.fn(async () => undefined),
      setGroupPrompt: vi.fn(),
    };
    return { props, tree: PinGroupDialog(props) };
  };
  const press = (tree: any, key: string) =>
    dialogOf(tree).props.onKeyDown(fakeEvent({ key }));

  it('↑↓ moves between the typed name (-1) and the last option', () => {
    const top = setup(assign);
    press(top.tree, 'ArrowUp');
    expect(top.props.setGroupPrompt).toHaveBeenLastCalledWith({
      ...assign,
      active: -1,
    });
    press(top.tree, 'ArrowDown');
    expect(top.props.setGroupPrompt).toHaveBeenLastCalledWith({
      ...assign,
      active: 0,
    });
    const last = { ...assign, active: 1 };
    const bottom = setup(last);
    press(bottom.tree, 'ArrowDown');
    expect(bottom.props.setGroupPrompt).toHaveBeenLastCalledWith(last);
  });

  it('↑↓ does nothing without options', () => {
    const { props, tree } = setup(assign, []);
    press(tree, 'ArrowDown');
    expect(props.setGroupPrompt).not.toHaveBeenCalled();
  });

  it('a click submits that option, "No group" as null', () => {
    const { props, tree } = setup(assign);
    const rows = elementsOf(tree).filter((e) => e.props.role === 'option');
    rows[0].props.onClick();
    expect(props.submitGroupPrompt).toHaveBeenLastCalledWith({ value: 'Home' });
    rows[1].props.onClick();
    expect(props.submitGroupPrompt).toHaveBeenLastCalledWith({ value: null });
  });

  it('typing goes back to the typed name', () => {
    const { props, tree } = setup({ ...assign, active: 1 });
    inputOf(tree).props.onChange({ target: { value: 'H' } });
    expect(props.setGroupPrompt).toHaveBeenCalledWith({
      ...assign,
      name: 'H',
      active: -1,
    });
  });

  it('says which of its three jobs it does', () => {
    const label = (p: GroupPrompt) =>
      dialogOf(setup(p, []).tree).props['aria-label'];
    expect(label(assign)).toBe('Move to group');
    expect(label({ ...assign, pinned: false })).toBe('Pin to group');
    expect(
      label({ mode: 'rename', from: 'Work', name: 'Work', active: -1 }),
    ).toBe('Rename the group');
  });
});

describe('LaunchAccountPicker', () => {
  const accounts = ['one', 'two', 'three'].map((label) => ({
    label,
    isCurrentDefault: label === 'one',
    loggedIn: true,
  }));
  const setup = (launchPickerIndex: number) => {
    const props = {
      launchPicker: { path: '/tmp/demo', accounts },
      launchPickerIndex,
      setLaunchPicker: vi.fn(),
      setLaunchPickerIndex: vi.fn(),
      pickLaunchAccount: vi.fn(),
    };
    return { props, tree: LaunchAccountPicker(props) };
  };
  const press = (tree: any, key: string) =>
    dialogOf(tree).props.onKeyDown(fakeEvent({ key }));

  it('↑↓ wraps around the accounts', () => {
    const { props, tree } = setup(0);
    press(tree, 'ArrowDown');
    const down = props.setLaunchPickerIndex.mock.calls[0][0];
    expect([0, 1, 2].map(down)).toEqual([1, 2, 0]);
    press(tree, 'ArrowUp');
    const up = props.setLaunchPickerIndex.mock.calls[1][0];
    expect([0, 1, 2].map(up)).toEqual([2, 0, 1]);
  });

  it('Enter picks the highlighted account, Esc closes without one', () => {
    const { props, tree } = setup(1);
    press(tree, 'Enter');
    expect(props.pickLaunchAccount).toHaveBeenCalledWith(accounts[1]);
    press(tree, 'Escape');
    expect(props.setLaunchPicker).toHaveBeenCalledWith(null);
    expect(props.pickLaunchAccount).toHaveBeenCalledTimes(1);
  });
});

describe('SearchHelp', () => {
  it('names the palette shortcut the user set, or the default', () => {
    expect(textOf(SearchHelp({ commandPaletteShortcut: '⌥⌘P' }))).toContain(
      '⌥⌘P anywhere',
    );
    expect(textOf(SearchHelp({ commandPaletteShortcut: '' }))).toContain(
      '⌃⌘K anywhere',
    );
  });
});
