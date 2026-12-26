import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildChecklist, openSetKey } from '../list-checklist';
import type { ListViewSession } from '../session-list-view';
import type { SessionList } from '../session-lists';
import { stepIndex } from '../session-panel/panel-selection';
import { SessionPanelButton } from '../session-panel/SessionPanel';
import { createGroupHeaders } from './group-headers';
import { ListViewHeader } from './ListViewHeader';
import { PinnedHeader } from './PinnedHeader';
import { SavedListsZone } from './SavedListsZone';
import { SessionNotices } from './SessionNotices';
import { SessionScopeChips } from './SessionScopeChips';
import { SearchBoxContext, SessionSearchBox } from './SessionSearchBox';
import { elementsOf, fakeEvent, textOf, theElement } from './test-elements';

vi.mock('./electron-actions', () => ({ hideApp: vi.fn() }));

const session = (sessionId: string, over = {}): ListViewSession => ({
  sessionId,
  project: `/w/${sessionId}`,
  projectName: sessionId,
  ...over,
});
const chip = (tree: any, text: string) =>
  theElement(tree, (e) => e.props.role === 'button' && textOf(e) === text);

/** The side panel, off: ↑ ↓ go as they do without it. */
const panel = (over = {}) => ({
  enabled: false,
  visible: false,
  tooNarrow: false,
  toggle: vi.fn(),
  row: null as any,
  held: false,
  step: (index: number, delta: 1 | -1) => stepIndex(null, index, delta, 3),
  ...over,
});

describe('SessionSearchBox', () => {
  const rows = ['a', 'b', 'c'].map((id) => session(id));
  const setup = (over: Partial<SearchBoxContext> = {}) => {
    const c = {
      sessionSearchRef: { current: null },
      sessionSearchValue: '',
      openPalette: vi.fn(),
      setSessionSearchText: vi.fn(),
      identityUi: { handleKey: vi.fn(() => false) },
      withSearchJump: (t: any) => t,
      displayedSessions: rows,
      selectedSessionIndex: 1,
      customTitles: {},
      expiredSessions: {},
      liveBySession: {},
      layerOwnsKeyboard: vi.fn(() => false),
      focusOpenLayer: vi.fn(),
      keyboardIndexRef: { current: 1 },
      setQuickReply: vi.fn(),
      replyHere: vi.fn(),
      sessionPanel: panel(),
      checklist: null,
      toggleMemberTick: vi.fn(),
      quickReply: null,
      setSessionSearchValue: vi.fn(),
      sessionSearchRef2: { current: '' },
      setSelectedSessionIndex: vi.fn(),
      scheduleDeepSearch: vi.fn(),
      setSessions: vi.fn(),
      allSessions: rows,
      projectGroups: [],
      setProjectCollapsed: vi.fn(),
      openSessionRowModified: vi.fn(),
      openSessionRow: vi.fn(),
      openGroupPicker: vi.fn(),
      toggleHide: vi.fn(),
      togglePin: vi.fn(),
      searchBoxPadRight: 12,
      sortByMatch: false,
      sortByMatchRef: { current: false },
      setSortByMatch: vi.fn(),
      isSearchingSessions: false,
      openSaveListPrompt: vi.fn(),
      liveOnlyActive: false,
      pinnedOnlyActive: false,
      listViewActive: false,
      ...over,
    } as unknown as SearchBoxContext;
    const tree = SessionSearchBox({ searchBoxContext: c });
    const input = theElement(tree, (e) => e.type === 'input');
    const press = (key: string, more = {}) => {
      const e = fakeEvent({ key, nativeEvent: {}, ...more });
      input.props.onKeyDown(e);
      return e;
    };
    return { c, tree, input, press };
  };
  /** What the last updater given to a setter makes of `was`. */
  const updated = (setter: unknown, was: number) =>
    vi.mocked(setter as (u: any) => void).mock.lastCall![0](was);

  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });

  it('↑↓ stay inside the list and mark the row as picked by the keyboard', () => {
    const { c, press } = setup();
    press('ArrowDown');
    expect(updated(c.setSelectedSessionIndex, 1)).toBe(2);
    expect(c.keyboardIndexRef.current).toBe(2);
    expect(updated(c.setSelectedSessionIndex, 2)).toBe(2);
    press('ArrowUp');
    expect(updated(c.setSelectedSessionIndex, 0)).toBe(-1);
    expect(c.keyboardIndexRef.current).toBe(-1);
  });

  it('r, and ⌥R in a search, reply to the session the side panel holds, which has no row', () => {
    const gone = session('gone');
    const held = { selectedSessionIndex: -1, keyboardIndexRef: { current: -1 }, sessionPanel: panel({ row: gone, held: true }) };
    const empty = setup(held);
    empty.press('r');
    expect(empty.c.replyHere).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'gone' }));
    const search = setup({ ...held, sessionSearchValue: 'is:waiting' });
    search.press('r');
    expect(search.c.replyHere).not.toHaveBeenCalled(); // the next letter of the search
    search.press('®', { altKey: true, code: 'KeyR' });
    expect(search.c.replyHere).toHaveBeenCalledTimes(1);
  });

  it('⌘D, ⇧⌘D and ⌘G need a selected row', () => {
    const none = setup({ selectedSessionIndex: -1 });
    none.press('d', { metaKey: true });
    none.press('d', { metaKey: true, shiftKey: true });
    none.press('g', { metaKey: true });
    expect(none.c.togglePin).not.toHaveBeenCalled();
    expect(none.c.toggleHide).not.toHaveBeenCalled();
    expect(none.c.openGroupPicker).not.toHaveBeenCalled();

    const one = setup();
    one.press('d', { metaKey: true });
    expect(one.c.togglePin).toHaveBeenCalledWith(rows[1]);
    one.press('d', { metaKey: true, shiftKey: true });
    expect(one.c.toggleHide).toHaveBeenCalledWith(rows[1]);
    one.press('g', { metaKey: true });
    expect(one.c.openGroupPicker).toHaveBeenCalledWith(rows[1]);
  });

  it('↩ without a selection opens the first row', () => {
    const { c, press } = setup({ selectedSessionIndex: -1 });
    press('Enter');
    expect(c.openSessionRow).toHaveBeenCalledWith(rows[0]);
    press('Enter', { metaKey: true });
    expect(c.openSessionRowModified).toHaveBeenCalledWith(rows[0], 'enter');
  });

  it('a session the side panel keeps after it left the list is what ↩ opens and the copy keys read', () => {
    const gone = session('gone');
    const { c, press } = setup({
      selectedSessionIndex: -1,
      sessionPanel: panel({ row: gone, held: true }),
    });
    press('Enter');
    expect(c.openSessionRow).toHaveBeenCalledWith(gone);
    press('Enter', { metaKey: true });
    expect(c.openSessionRowModified).toHaveBeenCalledWith(gone, 'enter');
    expect(vi.mocked(c.identityUi.handleKey).mock.lastCall![1]).toMatchObject({ sessionId: 'gone' });
  });

  it('↑ ↓ go where the side panel says; `r` asks for its reply box', () => {
    const { c, press } = setup({ sessionPanel: panel({ step: () => 7 }) });
    press('ArrowDown');
    expect(updated(c.setSelectedSessionIndex, 1)).toBe(7);
    c.keyboardIndexRef.current = 1;
    press('r', { code: 'KeyR' });
    expect(vi.mocked(c.replyHere).mock.lastCall![0]).toMatchObject({ sessionId: 'b' });
    expect(c.setQuickReply).not.toHaveBeenCalled();
  });

  it('an open layer gets the key; the list under it does nothing', () => {
    const { c, press } = setup({ layerOwnsKeyboard: () => true });
    expect(press('d', { metaKey: true }).calls).toEqual(['preventDefault']);
    expect(c.focusOpenLayer).toHaveBeenCalledTimes(1);
    expect(c.togglePin).not.toHaveBeenCalled();
  });

  it('Esc clears the text first, and the whole list is back', () => {
    const { c, press } = setup({
      sessionSearchValue: 'x',
      sessionSearchRef2: { current: 'x' },
    });
    press('Escape');
    expect(c.setSessionSearchValue).toHaveBeenCalledWith('');
    expect(c.sessionSearchRef2.current).toBe('');
    expect(c.scheduleDeepSearch).toHaveBeenCalledWith('');
    expect(c.setSessions).toHaveBeenCalledWith(rows);
  });

  it('a leading > opens the palette, other text is a search', () => {
    const { c, input } = setup();
    const change = (value: string) =>
      input.props.onChange({ target: { value }, nativeEvent: {} });
    change('>');
    expect(c.openPalette).toHaveBeenCalledTimes(1);
    expect(c.setSessionSearchText).not.toHaveBeenCalled();
    change('gizmo');
    expect(c.setSessionSearchText).toHaveBeenCalledWith('gizmo');
  });

  it('the by-match chip writes the ref the search reads, and the state', () => {
    const { c, tree } = setup({ isSearchingSessions: true });
    chip(tree, 'by match').props.onClick();
    expect(c.sortByMatchRef.current).toBe(true);
    expect(c.setSortByMatch).toHaveBeenCalledWith(true);
  });
});

describe('SessionScopeChips', () => {
  const setup = (over = {}) => {
    const props = {
      searchHelpOpen: false,
      setSearchHelpOpen: vi.fn(),
      groupByProject: false,
      toggleGroupByProject: vi.fn(),
      liveOnlyActive: false,
      searchesAll: false,
      liveReport: null as any,
      memorySummary: '',
      staleCount: 0,
      toggleLiveOnly: vi.fn(),
      liveCount: 3,
      waitingCount: 0,
      waitingView: { showChip: false, active: false } as Parameters<typeof SessionScopeChips>[0]['waitingView'],
      awayView: { showChip: false, active: false, toggle: vi.fn() },
      room: { shown: false, active: false, toggle: vi.fn() },
      sessionSearchValue: '',
      toggleWaitingScope: vi.fn(),
      memoryWarning: null as any,
      liveStats: false,
      setLiveStats: vi.fn(),
      listsExpanded: false,
      sessionLists: [] as SessionList[],
      setListsExpanded: vi.fn(),
      setConfirmDeleteListId: vi.fn(),
      listViewActive: false,
      viewingList: null as SessionList | null,
      listedCount: 2,
      foldedCount: 0,
      isSearchingSessions: false,
      displayedRssKb: 2048,
      pinnedOnlyActive: false,
      displayedSessions: [session('a')],
      sessions: [session('a'), session('b')],
      codexListed: 0,
      sessionPanel: panel(),
      ...over,
    };
    const tree = SessionScopeChips(props);
    return { props, tree, text: textOf(tree) };
  };

  it('has the side panel’s button only while its setting is on', () => {
    const buttons = (tree: any) => elementsOf(tree).filter( (e) => e.type === SessionPanelButton);
    expect(buttons(setup().tree)).toHaveLength(0);
    expect(buttons(setup({ sessionPanel: panel({ enabled: true }) }).tree)).toHaveLength(1);
  });

  it('has no chip for the room unless it was asked for; the chip opens and closes it', () => {
    const hidden = setup();
    expect(elementsOf(hidden.tree).some((e: any) => textOf(e) === 'room')).toBe(false);
    const toggle = vi.fn();
    const { tree } = setup({ room: { shown: true, active: true, toggle } });
    const chip = elementsOf(tree).find((e: any) => e.props?.role === 'button' && textOf(e) === 'room') as any;
    expect(chip.props['aria-pressed']).toBe(true);
    chip.props.onClick();
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('the live chip says when a search looks past the running sessions', () => {
    const chip = (over: Parameters<typeof setup>[0]) =>
      theElement(setup({ isSearchingSessions: true, ...over }).tree, (e) => /live/.test(textOf(e.props.children)) && !!e.props['data-tip']);
    const past = chip({ searchesAll: true }).props;
    expect(past['aria-pressed']).toBe(false);
    expect(past['data-tip']).toContain('Searching every session, running ones first');
    expect(setup({ isSearchingSessions: true, searchesAll: true }).text).toContain('2 sessions');
    expect(chip({}).props['data-tip']).toContain('Show only sessions with a running process');
  });

  it('counts what is on screen in each scope', () => {
    expect(setup().text).toContain('2 sessions');
    expect(setup({ pinnedOnlyActive: true }).text).toContain('1 session');
    // Codex rows are on screen too, also when the search (is:codex) leaves no other.
    expect(setup({ codexListed: 3 }).text).toContain('5 sessions');
    expect(setup({ sessions: [], codexListed: 1 }).text).toContain('1 session');
    expect(setup({ liveOnlyActive: true }).text).toContain('2MB');
    expect(setup({ liveOnlyActive: true }).text).not.toContain('sessions');
    const viewingList = { members: [1, 2, 3] };
    expect(setup({ listViewActive: true, viewingList }).text).toContain(
      '2 of 3 in list',
    );
  });

  it('keeps the waiting chip while its own filter is on', () => {
    expect(setup().text).not.toContain('waiting');
    expect(setup({ waitingCount: 2 }).text).toContain('2 waiting');
    expect(setup({ sessionSearchValue: 'is:waiting' }).text).toContain(
      'none waiting',
    );
  });
});

describe('ListViewHeader', () => {
  const list = {
    id: 'L',
    name: 'Morning',
    createdAt: '2026-01-01T00:00:00Z',
    members: ['a', 'b'].map((id) => ({
      sessionId: id,
      project: '',
      projectName: id,
      pinned: false,
      lastTimestamp: 0,
    })),
  } as SessionList;
  const setup = (over = {}) => {
    const checklist = buildChecklist({
      members: list.members,
      unticked: new Set(),
      isRunning: (m) => m.sessionId === 'a',
      isExpired: () => false,
      loopOf: () => undefined,
      shownIds: new Set(['a', 'b']),
    });
    const props = {
      viewingList: list,
      openRenameListPrompt: vi.fn(),
      checklist,
      liveReport: null as any,
      openKey: openSetKey('L', checklist, []),
      armedOpenKey: null as string | null,
      openingList: false,
      loopsToRestart: [],
      openListMembers: vi.fn(async () => undefined),
      setArmedOpenKey: vi.fn(),
      keepList: vi.fn(async () => undefined),
      closeList: vi.fn(),
      tickAllMembers: vi.fn(),
      restartLoops: false,
      setRestartLoops: vi.fn(),
      ...over,
    };
    const tree = ListViewHeader(props);
    const open = theElement(
      tree,
      (e) => e.props.role === 'button' && 'aria-disabled' in e.props,
    );
    return { props, tree, open };
  };

  it('the first press arms, only the second opens the members', () => {
    const first = setup();
    first.open.props.onClick(fakeEvent());
    expect(first.props.setArmedOpenKey).toHaveBeenCalledWith(
      first.props.openKey,
    );
    expect(first.props.openListMembers).not.toHaveBeenCalled();

    const second = setup({ armedOpenKey: first.props.openKey });
    second.open.props.onClick(fakeEvent());
    expect(second.props.openListMembers).toHaveBeenCalledWith(
      [list.members[1]],
      [],
    );
  });

  it('an armed press for another set does not open', () => {
    const { open, props } = setup({ armedOpenKey: 'some other set' });
    open.props.onClick(fakeEvent());
    expect(props.openListMembers).not.toHaveBeenCalled();
  });

  it('offers to keep an auto backup only', () => {
    expect(textOf(setup().tree)).not.toContain('keep');
    const auto = { ...list, kind: 'auto' as const };
    const { tree, props } = setup({ viewingList: auto });
    chip(tree, 'keep').props.onClick(fakeEvent());
    expect(props.keepList).toHaveBeenCalledWith('L');
  });
});

describe('SavedListsZone', () => {
  it('deletes on the second press of the same list', () => {
    const lists = ['one', 'two'].map((id) => ({
      id,
      name: id,
      createdAt: '2026-01-01T00:00:00Z',
      members: [],
    })) as SessionList[];
    const setup = (confirmDeleteListId: string | null) => {
      const props = {
        manualLists: lists,
        openList: vi.fn(),
        openRenameListPrompt: vi.fn(),
        confirmDeleteListId,
        deleteList: vi.fn(async () => undefined),
        setConfirmDeleteListId: vi.fn(),
        autoLists: [] as SessionList[],
        autoBackupsExpanded: false,
        setAutoBackupsExpanded: vi.fn(),
      };
      const del = theElement(
        SavedListsZone(props),
        (e) => e.props['aria-label'] === 'Delete list two',
      );
      del.props.onClick(fakeEvent());
      return props;
    };
    for (const armed of [null, 'one']) {
      const props = setup(armed);
      expect(props.setConfirmDeleteListId).toHaveBeenCalledWith('two');
      expect(props.deleteList).not.toHaveBeenCalled();
    }
    expect(setup('two').deleteList).toHaveBeenCalledWith('two');
  });
});

describe('PinnedHeader', () => {
  const setup = (over = {}) => {
    const props = {
      canGroupPins: true,
      togglePinnedCollapsed: vi.fn(),
      pinnedCollapsed: false,
      isSearchingSessions: false,
      displayedSessions: [session('a')],
      pinnedRows: [session('a'), session('b')],
      confirmUnpinAll: false,
      unpinAll: vi.fn(async () => undefined),
      armUnpinAll: vi.fn(),
      pinnedOnlyActive: false,
      togglePinnedOnly: vi.fn(),
      ...over,
    };
    return { props, tree: PinnedHeader(props) };
  };

  it('unpin all asks first', () => {
    const first = setup();
    chip(first.tree, 'unpin all').props.onClick();
    expect(first.props.armUnpinAll).toHaveBeenCalledTimes(1);
    expect(first.props.unpinAll).not.toHaveBeenCalled();
    const second = setup({ confirmUnpinAll: true });
    chip(second.tree, 'unpin all 2?').props.onClick();
    expect(second.props.unpinAll).toHaveBeenCalledTimes(1);
  });

  it('counts the matches while searching', () => {
    expect(textOf(setup({ isSearchingSessions: true }).tree)).toContain(
      '1 of 2',
    );
  });
});

describe('createGroupHeaders', () => {
  const setup = (confirmGroupAction: any = null) => {
    const c = {
      setProjectCollapsed: vi.fn(),
      setSelectedSessionIndex: vi.fn(),
      displayedSessions: [session('a'), session('b')],
      confirmGroupAction,
      togglePinGroupCollapsed: vi.fn(),
      openRenamePinGroup: vi.fn(),
      runGroupAction: vi.fn(async () => undefined),
    };
    return { c, ...createGroupHeaders(c) };
  };

  it('a project header folds, and selects a row that exists', () => {
    const { c, renderProjectGroupHeader } = setup();
    const header = renderProjectGroupHeader({
      key: 'widgets',
      count: 3,
      collapsed: false,
      headerIndex: 9,
      liveCount: 0,
    } as any);
    header.props.onClick();
    expect(c.setProjectCollapsed).toHaveBeenCalledWith('widgets', true);
    expect(c.setSelectedSessionIndex).toHaveBeenCalledWith(1);
  });

  it('only the armed group and action asks for the second press', () => {
    const section = {
      group: 'Work',
      sessionIds: ['a'],
      collapsed: false,
      headerIndex: 0,
    } as any;
    const { renderPinGroupHeader } = setup({
      group: 'Work',
      action: 'ungroup',
    });
    expect(textOf(renderPinGroupHeader(section))).toContain('ungroup?');
    expect(textOf(renderPinGroupHeader(section))).not.toContain('unpin 1?');
    const other = renderPinGroupHeader({ ...section, group: 'Home' });
    expect(textOf(other)).not.toContain('ungroup?');
  });
});

describe('SessionNotices', () => {
  it('shows each line only when there is something to say', () => {
    const props = {
      isFullTextSearch: false,
      fullText: null as any,
      parsedSearch: { ignored: [] as string[] } as any,
      listsStoreProblem: null as any,
      listsNotice: null as string | null,
      pinsUndo: null as any,
      undoUnpinAll: vi.fn(async () => undefined),
    };
    const lines = (over = {}) =>
      elementsOf(SessionNotices({ ...props, ...over })).filter(
        (e) => e.type === 'div',
      ).length;
    expect(lines()).toBe(0);
    expect(lines({ listsNotice: 'Not saved' })).toBe(1);
    expect(lines({ isFullTextSearch: true })).toBe(1);
    expect(lines({ pinsUndo: { count: 2 } })).toBe(1);
  });
});
