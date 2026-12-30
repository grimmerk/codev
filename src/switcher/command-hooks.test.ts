import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MRU_KEY } from '../commands';
import type { ListViewSession } from '../session-list-view';
import { renderHook } from '../test-utils/render-hook';
import {
  buildCommandState,
  createCommandActions,
  CreateCommandActionsContext,
} from './command-context';
import { createRowActions, CreateRowActionsContext } from './row-actions';
import type { SwitcherMode } from './types';
import { useCommandPalette } from './use-command-palette';
import { useKeyboardLayers } from './use-keyboard-layers';
import { useRowSelection, useWaitingReanchor } from './use-row-selection';

const session = (sessionId: string, over = {}): ListViewSession => ({
  sessionId,
  project: `/w/${sessionId}`,
  projectName: sessionId,
  ...over,
});

const store = new Map<string, string>();
const windowEvents = new EventTarget();
const api = {
  getRemoteAccessState: vi.fn(),
  getTranscriptArchiveStatus: vi.fn(async () => ({ enabled: true })),
  getSessionTerminalApp: vi.fn(async () => 'ghostty'),
  getIDEPreference: vi.fn(async () => 'Cursor'),
  openClaudeSession: vi.fn(),
  resumeSessionInTerminal: vi.fn(),
  attachBackgroundSession: vi.fn(async () => ({ ok: true })),
  stopTerminalGoneSession: vi.fn(),
  terminalRunCommand: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  store.clear();
  vi.stubGlobal('window', {
    electronAPI: api,
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useRowSelection', () => {
  const sessionSearchRef2 = { current: '' };
  const ignoreMouseEnterRef = { current: false };
  const useSelection = (p: { text: string }) =>
    useRowSelection({
      sessionSearchValue: p.text,
      sessionSearchRef2,
      ignoreMouseEnterRef,
    });
  const mount = (text = '') => {
    sessionSearchRef2.current = text;
    ignoreMouseEnterRef.current = false;
    return renderHook(useSelection, { text });
  };
  const moveTo = (x: number, y: number) =>
    windowEvents.dispatchEvent(
      Object.assign(new Event('mousemove'), { clientX: x, clientY: y }),
    );

  it('the keyboard opens the row it selects; the mouse only selects', async () => {
    const h = await mount();
    await h.run(() => h.current.setSelectedSessionIndex(2));
    expect(h.current.expandedIndex).toBe(2);
    moveTo(10, 10);
    await h.run(() =>
      h.current.hoverSelectRow({ clientX: 10, clientY: 30 }, 4),
    );
    expect(h.current.selectedSessionIndex).toBe(4);
    expect(h.current.expandedIndex).toBe(2);
  });

  it('a row that slid under a resting pointer is not selected', async () => {
    const h = await mount();
    moveTo(10, 10);
    await h.run(() => h.current.setSelectedSessionIndex(1));
    await h.run(() =>
      h.current.hoverSelectRow({ clientX: 10, clientY: 11 }, 5),
    );
    expect(h.current.selectedSessionIndex).toBe(1);
  });

  it('only a selection the keys made keeps its keyboard mark', async () => {
    const h = await mount();
    await h.run(() =>
      h.current.setSelectedSessionIndex(() => {
        h.current.keyboardIndexRef.current = 1;
        return 1;
      }),
    );
    expect(h.current.keyboardIndexRef.current).toBe(1);
    await h.run(() => h.current.setSelectedSessionIndex(3));
    expect(h.current.keyboardIndexRef.current).toBe(-1);
  });

  it('a reset from an old render still reads the text of now', async () => {
    const h = await mount();
    const reset = h.renders[0].resetSelection;
    await h.run(() => h.current.setSelectedSessionIndex(4));
    sessionSearchRef2.current = 'gizmo';
    await h.run(reset);
    expect(h.current.selectedSessionIndex).toBe(0);
    sessionSearchRef2.current = '';
    await h.run(reset);
    expect(h.current.selectedSessionIndex).toBe(-1);
  });

  it('clearing the search closes the open row', async () => {
    const h = await mount('gizmo');
    await h.run(() => h.current.setSelectedSessionIndex(2));
    await h.rerender({ text: '' });
    expect(h.current.expandedIndex).toBe(-1);
  });

  it('a second hover pause outlives the end of the first', async () => {
    const h = await mount();
    h.current.suppressHoverSelection(400);
    vi.advanceTimersByTime(300);
    h.current.suppressHoverSelection(400);
    vi.advanceTimersByTime(200);
    expect(ignoreMouseEnterRef.current).toBe(true);
    vi.advanceTimersByTime(200);
    expect(ignoreMouseEnterRef.current).toBe(false);
  });

  it('closes a quick reply whose row is not on screen', async () => {
    const h = await mount();
    await h.run(() => h.current.setQuickReply({ sessionId: 'a' } as any));
    expect(h.current.quickReply).toBeNull();
  });
});

describe('useWaitingReanchor', () => {
  const setSelectedSessionIndex = vi.fn();
  const keyboardIndexRef = { current: -1 };
  const suppressHoverSelection = vi.fn();
  const useAnchor = (p: { ids: string; key: string }) =>
    useWaitingReanchor({
      suppressHoverSelection,
      displayedSessions: p.ids.split('').map((id) => session(id)),
      selectedSessionIndex: 1,
      keyboardIndexRef,
      setSelectedSessionIndex,
      waitingKey: p.key,
    });

  it('follows the session when a waiting one moves the rows', async () => {
    keyboardIndexRef.current = 1;
    const h = await renderHook(useAnchor, { ids: 'abc', key: '' });
    expect(setSelectedSessionIndex).not.toHaveBeenCalled();
    await h.rerender({ ids: 'cab', key: 'c' });
    expect(setSelectedSessionIndex).toHaveBeenCalledWith(2);
    expect(keyboardIndexRef.current).toBe(2);
    expect(suppressHoverSelection).toHaveBeenCalledTimes(1);
  });

  it('leaves the selection alone when the rows move for another reason', async () => {
    const h = await renderHook(useAnchor, { ids: 'abc', key: '' });
    await h.rerender({ ids: 'cab', key: '' });
    expect(setSelectedSessionIndex).not.toHaveBeenCalled();
  });
});

describe('useCommandPalette', () => {
  const modeRef = { current: 'sessions' as SwitcherMode };
  const setInputValue = vi.fn();
  const forceFocusOnInput = vi.fn();
  /** `search` stands for what SwitcherApp closes over in one render. */
  const usePalette = (p: { search: (v: string) => void }) =>
    useCommandPalette({
      modeRef,
      setSessionSearchText: p.search,
      setInputValue,
      forceFocusOnInput,
    });

  it('the ref for the mount-once listeners opens and closes with the latest render', async () => {
    modeRef.current = 'sessions';
    api.getRemoteAccessState.mockRejectedValue(new Error('off'));
    const h = await renderHook(usePalette, { search: vi.fn() });
    const ref = h.renders[0].paletteActionsRef;
    await h.rerender({ search: vi.fn() });
    expect(h.current.paletteActionsRef).toBe(ref);
    expect(ref.current.open).toBe(h.current.openPalette);
    await h.run(() => ref.current.open('pin'));
    expect(h.current.palette?.query).toBe('pin');
    expect(h.current.paletteOpenRef.current).toBe(true);
    expect(h.current.paletteInfo).toEqual({
      remoteAccess: 'unknown',
      archive: 'on',
      defaultTerminal: 'ghostty',
      ide: 'Cursor',
    });
    await h.run(() => ref.current.close());
    expect(h.current.palette).toBeNull();
    expect(h.current.paletteOpenRef.current).toBe(false);
  });

  it('stays closed on the Term tab', async () => {
    modeRef.current = 'terminal';
    const h = await renderHook(usePalette, { search: vi.fn() });
    await h.run(() => h.current.openPalette(''));
    expect(h.current.palette).toBeNull();
    expect(h.current.paletteOpenRef.current).toBe(false);
  });

  it('text left behind goes to the box of the tab on screen', async () => {
    const search = vi.fn();
    const h = await renderHook(usePalette, { search });
    modeRef.current = 'sessions';
    await h.run(() => h.current.closePalette('gizmo'));
    expect(search).toHaveBeenCalledWith('gizmo');
    modeRef.current = 'projects';
    await h.run(() => h.current.closePalette('beta'));
    expect(setInputValue).toHaveBeenCalledWith('beta');
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('remembers the commands used, latest first', async () => {
    const h = await renderHook(usePalette, { search: vi.fn() });
    const first = h.renders[0].recordCommandUse;
    await h.run(() => first('list.unpinAll'));
    await h.run(() => first('list.save'));
    expect(h.current.commandMru).toEqual(['list.save', 'list.unpinAll']);
    expect(JSON.parse(store.get(MRU_KEY)!)).toEqual(h.current.commandMru);
  });
});

describe('useKeyboardLayers', () => {
  const paletteOpenRef = { current: false };
  const closePalette = vi.fn();
  const forceFocusOnInput = vi.fn();
  type P = { details?: boolean; settings?: boolean; sendTo?: boolean; decide?: boolean; mode?: SwitcherMode };
  const useLayers = (p: P) =>
    useKeyboardLayers({
      identityUi: { hasOpenLayer: () => !!p.details } as any,
      groupPrompt: null,
      saveListPrompt: null,
      launchPicker: null,
      settingsOpen: !!p.settings,
      sendToOpen: !!p.sendTo,
      decideOpen: !!p.decide,
      paletteOpenRef,
      paletteInputRef: { current: null },
      forceFocusOnInput,
      mode: p.mode ?? 'sessions',
      closePalette,
    });

  it('the first render’s answer is right about a layer opened later', async () => {
    paletteOpenRef.current = false;
    const h = await renderHook(useLayers, {} as P);
    const owns = h.renders[0].layerOwnsKeyboard;
    expect(owns()).toBe(false);
    await h.rerender({ settings: true });
    expect(owns()).toBe(true);
    await h.rerender({ details: true });
    expect(owns()).toBe(true);
    await h.rerender({ sendTo: true });
    expect(owns()).toBe(true);
    await h.rerender({ decide: true });
    expect(owns()).toBe(true);
    await h.rerender({});
    expect(owns()).toBe(false);
    h.renders[0].refocusRespectingLayers();
    expect(forceFocusOnInput).toHaveBeenCalledTimes(1);
  });

  it('the Term tab closes an open palette', async () => {
    paletteOpenRef.current = true;
    const h = await renderHook(useLayers, {} as P);
    expect(closePalette).not.toHaveBeenCalled();
    await h.rerender({ mode: 'terminal' });
    expect(closePalette).toHaveBeenCalledTimes(1);
    paletteOpenRef.current = false;
  });
});

describe('createRowActions', () => {
  const setup = (over: Partial<CreateRowActionsContext> = {}) => {
    const items = () => ({ current: (): any[] => [] });
    const c = {
      terminalGoneMenuItemsRef: items(),
      quickReplyMenuItemsRef: items(),
      backgroundMenuItemsRef: items(),
      pinGroupMenuItemsRef: items(),
      showSessionRef: { current: () => false },
      liveReport: null,
      customTitles: { a: 'Title' },
      flashBanner: vi.fn(),
      refreshLiveReport: vi.fn(async () => undefined),
      fetchClaudeSessions: vi.fn(async () => undefined),
      replyHere: vi.fn(),
      displayedSessions: [session('a'), session('b')],
      setSelectedSessionIndex: vi.fn(),
      sessionMarks: { pins: {}, hidden: [] },
      openGroupPicker: vi.fn(),
      pinGroupNames: ['Work', 'Home'],
      movePinToGroup: vi.fn(async () => undefined),
      expiredSessions: {},
      clearSessionSearchOnShowRef: { current: false },
      backgroundPidOf: (): undefined => undefined,
      ...over,
    } as unknown as CreateRowActionsContext;
    return { c, ...createRowActions(c) };
  };

  it('opening arms the search reset first; an expired row does neither', () => {
    const { c, openSessionRow } = setup({ expiredSessions: { b: true } });
    api.openClaudeSession.mockImplementationOnce(() =>
      expect(c.clearSessionSearchOnShowRef.current).toBe(true),
    );
    openSessionRow(session('a'));
    expect(api.openClaudeSession).toHaveBeenCalledTimes(1);
    c.clearSessionSearchOnShowRef.current = false;
    openSessionRow(session('b'));
    expect(api.openClaudeSession).toHaveBeenCalledTimes(1);
    expect(c.clearSessionSearchOnShowRef.current).toBe(false);
    expect(c.flashBanner).toHaveBeenCalledTimes(1);
  });

  it('⌘↩: attaches a background row, resumes a Desktop row, opens any other', () => {
    const bg = setup({ backgroundPidOf: () => 7 });
    bg.openSessionRowModified(session('a'), 'enter');
    expect(api.attachBackgroundSession).toHaveBeenCalledWith('a', 7);
    const { openSessionRowModified } = setup();
    openSessionRowModified(
      session('a', { entrypoint: 'claude-desktop' }),
      'click',
    );
    expect(api.resumeSessionInTerminal).toHaveBeenCalledTimes(1);
    expect(api.openClaudeSession).not.toHaveBeenCalled();
    openSessionRowModified(session('a'), 'enter');
    expect(api.openClaudeSession).toHaveBeenCalledTimes(1);
  });

  it('the menu refs hold this render’s items', async () => {
    const { c } = setup({
      liveReport: {
        live: [{ pid: 9, sessionId: 'a', terminalGone: true }],
      } as any,
      sessionMarks: { pins: { a: { group: 'Work' } }, hidden: [] } as any,
    });
    const target = { sessionId: 'a' } as any;
    const labels = c.pinGroupMenuItemsRef
      .current(target)
      .map((i: any) => i.label);
    expect(labels).toEqual([
      'Move to group…',
      'Move to Home',
      'Remove from group',
    ]);
    api.stopTerminalGoneSession.mockResolvedValue({ ok: true });
    const stop = c.terminalGoneMenuItemsRef.current(target)[1] as any;
    await stop.run();
    expect(api.stopTerminalGoneSession).toHaveBeenCalledWith(9, 'a', 'Title');
    expect(c.refreshLiveReport).toHaveBeenCalledTimes(1);
    expect(c.fetchClaudeSessions).toHaveBeenCalledTimes(1);
  });
});

describe('command-context', () => {
  it('a process without a session is no selection', () => {
    const build = (row: ListViewSession | undefined, mode = 'sessions', over = {}) =>
      buildCommandState({
        mode: mode as SwitcherMode,
        selectedSessionIndex: 0,
        displayedSessions: row ? [row] : [],
        customTitles: {},
        sessionMarks: { pins: { a: {} as any }, hidden: [] },
        expiredSessions: {},
        backgroundPidOf: () => undefined,
        liveOnlyActive: false,
        roomActive: false,
        pinnedOnlyActive: false,
        isSearchingSessions: false,
        listViewActive: false,
        pinnedOnly: false,
        rexLive: false,
        whyNotLive: null,
        ...over,
        paletteInfo: {
          remoteAccess: 'unknown',
          archive: 'unknown',
          defaultTerminal: 'iterm2',
          ide: 'VSCode',
        },
        pathArray: [],
      }).commandState;
    const state = (row: ListViewSession | undefined, mode = 'sessions') => build(row, mode).selected;
    // The room is the live scope: its sessions can be saved, but the live command has nothing to turn off.
    expect(build(undefined, 'sessions', { liveOnlyActive: true })).toMatchObject({ liveOnly: true, canSaveList: true });
    expect(build(undefined, 'sessions', { liveOnlyActive: true, roomActive: true })).toMatchObject({ liveOnly: false, canSaveList: true });
    expect(state(session('a'))).toMatchObject({ title: 'a', pinned: true });
    expect(state(session('pid:1', { __liveOrphan: true }))).toBeNull();
    expect(state(session('a'), 'projects')).toBeNull();
  });

  const setup = (over: Partial<CreateCommandActionsContext> = {}) => {
    const c = {
      modeRef: { current: 'projects' as SwitcherMode },
      setMode: vi.fn(),
      fetchClaudeSessions: vi.fn(async () => undefined),
      sessionSearchRef2: { current: '' },
      setSessionSearchText: vi.fn(),
      flashBanner: vi.fn(),
      setSearchHelpOpen: vi.fn(),
      toggleSidePanel: vi.fn(),
      showShell: vi.fn(),
      replyToSeveral: vi.fn(),
      showWaiting: vi.fn(),
      showAway: vi.fn(),
      showRoom: vi.fn(),
      decide: vi.fn(),
      ...over,
    } as unknown as CreateCommandActionsContext;
    return { c, ...createCommandActions(c) };
  };

  it('full-text search switches to Sessions and keeps the other terms', () => {
    const { c, commandActions } = setup();
    c.sessionSearchRef2.current = 'title:x';
    commandActions.fullTextSearch();
    expect(c.modeRef.current).toBe('sessions');
    expect(c.fetchClaudeSessions).toHaveBeenCalledTimes(1);
    expect(c.setSessionSearchText).toHaveBeenCalledWith('title:x text:');
    c.sessionSearchRef2.current = 'text:y';
    commandActions.fullTextSearch();
    expect(c.setSessionSearchText).toHaveBeenCalledTimes(1);
    expect(c.fetchClaudeSessions).toHaveBeenCalledTimes(1);
  });

  it('the side panel command goes to Sessions first', () => {
    const { c, commandActions } = setup();
    vi.mocked(c.toggleSidePanel).mockImplementation(() => expect(c.modeRef.current).toBe('sessions'));
    commandActions.toggleSidePanel();
    expect(c.toggleSidePanel).toHaveBeenCalledTimes(1);
  });

  it('so does the room', () => {
    const { c, commandActions } = setup();
    vi.mocked(c.showRoom).mockImplementation(() => expect(c.modeRef.current).toBe('sessions'));
    commandActions.showRoom();
    expect(c.showRoom).toHaveBeenCalledTimes(1);
  });

  it('a command for the Term tab waits for its shell, not for a busy one', async () => {
    const { c, commandActions } = setup();
    api.terminalRunCommand
      .mockResolvedValueOnce({ ok: false, reason: 'not-started' })
      .mockResolvedValueOnce({ ok: true });
    commandActions.runInTerm('git status');
    // The tab may show a pane of Rex: a command is for CodeV's own shell.
    expect(c.showShell).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(150);
    expect(api.terminalRunCommand).toHaveBeenCalledTimes(2);
    expect(c.flashBanner).not.toHaveBeenCalled();
    api.terminalRunCommand.mockResolvedValue({
      ok: false,
      reason: 'busy',
      program: 'vim',
    });
    commandActions.runInTerm('git status');
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.terminalRunCommand).toHaveBeenCalledTimes(3);
    expect(vi.mocked(c.flashBanner).mock.lastCall![0]).toContain('vim');
  });
});
