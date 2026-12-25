/**
 * Which project is highlighted when the window is left and comes back (#108),
 * with the real react-select. Vitest has no DOM, so only its `render` is
 * replaced: the highlight is its state, and a test calls the handlers it
 * gives to its input.
 */
import { createElement, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import ReactSelect from 'react-select/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildProjectOptions, ProjectOption } from '../project-rows';
import { fakeContainer } from '../test-utils/render-hook';
import { invokeVSCode } from './electron-actions';
import { ProjectSelect, ProjectSelectContext } from './ProjectSelect';

vi.mock('./electron-actions', () => ({
  hideApp: vi.fn(),
  invokeVSCode: vi.fn(),
}));
vi.mock('./home-dir', () => ({
  getHomeDir: () => '',
  shortenPath: (p: string) => p,
}));

const launchNewClaudeSession = vi.fn();
/** One array for every render: react-select compares it by identity. */
const NOTHING_SELECTED: any[] = [];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {},
    electronAPI: { launchNewClaudeSession },
  });
  vi.stubGlobal('document', {
    activeElement: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.spyOn(ReactSelect.prototype, 'render').mockReturnValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

/** The list as the Projects tab shows it, its box focused. */
const openTab = async (projects: string[]) => {
  const ref: { current: any } = { current: null };
  let setProjects: (paths: string[]) => void;
  const Tab = () => {
    const [paths, setPaths] = useState(projects);
    const [inputValue, setInputValue] = useState('');
    const options = useRef<ProjectOption[] | null>(null);
    options.current = buildProjectOptions(paths, [], options.current);
    setProjects = setPaths;
    const projectSelectContext = {
      ref,
      inputValue,
      setInputValue,
      pathArray: options.current,
      selectedOptions: NOTHING_SELECTED,
      filterOptions: (row: ProjectOption, text: string) =>
        row.value.includes(text),
      launchClaudeRef: useRef(null),
      paletteOpenRef: { current: false },
      optionPress: { current: false },
    } as unknown as ProjectSelectContext;
    return createElement(ProjectSelect, { projectSelectContext });
  };
  const root = createRoot(fakeContainer());
  const run = async (fn: () => void): Promise<void> => {
    await act(async () => fn());
  };
  const tab = {
    select: ref,
    highlighted: () => ref.current.state.focusedOption?.value,
    text: () => ref.current.props.inputValue,
    focus: () => run(() => ref.current.onInputFocus({})),
    leave: () => run(() => ref.current.onInputBlur({})),
    type: (value: string) =>
      run(() => ref.current.handleInputChange({ currentTarget: { value } })),
    press: (key: string, more = {}) =>
      run(() =>
        ref.current.onKeyDown({
          key,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn(),
          ...more,
        }),
      ),
    /** The list as read again: a window that comes back does that. */
    reread: (paths: string[]) => run(() => setProjects(paths)),
  };
  await run(() => root.render(createElement(Tab)));
  await tab.focus();
  return tab;
};

const PROJECTS = ['/w/web', '/w/web-api', '/w/docs', '/w/web-old', '/w/tools'];

describe('the highlighted project, when the window comes back', () => {
  it('is the one it was before, and ↩ and ⌘↩ take it', async () => {
    const tab = await openTab(PROJECTS);
    for (let i = 0; i < 3; i++) await tab.press('ArrowDown');
    expect(tab.highlighted()).toBe('/w/web-old');

    await tab.leave();
    await tab.focus();
    expect(tab.highlighted()).toBe('/w/web-old');
    await tab.press('Enter');
    expect(invokeVSCode).toHaveBeenCalledWith('/w/web-old', false);
    await tab.press('Enter', { metaKey: true });
    expect(launchNewClaudeSession).toHaveBeenCalledWith('/w/web-old');

    await tab.press('ArrowDown');
    expect(tab.highlighted()).toBe('/w/tools');
  });

  it('is still that one after a click into the box', async () => {
    const tab = await openTab(PROJECTS);
    await tab.press('ArrowDown');
    await tab.leave();
    // The mouse goes down on the box: react-select focuses its input.
    tab.select.current.inputRef = {
      focus: () => tab.select.current.onInputFocus({}),
    };
    await act(async () =>
      tab.select.current.onControlMouseDown({
        target: { tagName: 'INPUT' },
      }),
    );
    expect(tab.select.current.state.isFocused).toBe(true);
    expect(tab.highlighted()).toBe('/w/web-api');
  });

  it('is in view, also when it was opened and is the first of the list now', async () => {
    const tab = await openTab(PROJECTS);
    for (let i = 0; i < 4; i++) await tab.press('ArrowDown');
    await tab.press('Enter');
    await tab.leave();
    await tab.focus();
    const scrollIntoView = vi.fn();
    tab.select.current.focusedOptionRef = { scrollIntoView };
    await tab.reread(['/w/tools', ...PROJECTS.slice(0, 4)]);
    expect(tab.highlighted()).toBe('/w/tools');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    // Moved on since: a list that changes does not scroll away from there.
    await tab.press('ArrowDown');
    await tab.reread(PROJECTS);
    expect(tab.highlighted()).toBe('/w/web');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });
});

describe('the highlighted project, as it always was', () => {
  it('is the first one when the tab opens', async () => {
    const tab = await openTab(PROJECTS);
    expect(tab.highlighted()).toBe('/w/web');
    await tab.press('Enter');
    expect(invokeVSCode).toHaveBeenCalledWith('/w/web', false);
  });

  it('is the first match of a search begun after coming back', async () => {
    const tab = await openTab(PROJECTS);
    for (let i = 0; i < 3; i++) await tab.press('ArrowDown');
    await tab.leave();
    await tab.focus();
    // The row it was on matches too.
    await tab.type('web-');
    expect(tab.highlighted()).toBe('/w/web-api');
  });

  it('stays on a row chosen by key when a search that finds it begins', async () => {
    const tab = await openTab(PROJECTS);
    await tab.leave();
    await tab.focus();
    for (let i = 0; i < 3; i++) await tab.press('ArrowDown');
    await tab.type('web-');
    expect(tab.highlighted()).toBe('/w/web-old');
  });

  it('is the first one after a search, which leaving the window ends', async () => {
    const tab = await openTab(PROJECTS);
    await tab.type('web');
    await tab.press('ArrowDown');
    await tab.press('ArrowDown');
    expect(tab.highlighted()).toBe('/w/web-old');
    await tab.leave();
    expect(tab.text()).toBe('');
    await tab.focus();
    expect(tab.highlighted()).toBe('/w/web');
  });
});
