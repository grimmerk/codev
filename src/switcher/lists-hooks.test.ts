import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSessionListView } from '../session-list-view';
import type { ListViewSession } from '../session-list-view';
import type { SessionList } from '../session-lists';
import { SESSIONS_OPEN_SCOPE_EVENT } from '../sessions-open-scope';
import { renderHook } from '../test-utils/render-hook';
import type { SwitcherMode } from './types';
import { useListChecklist } from './use-list-checklist';
import { useLiveScope, useLiveScopeState } from './use-live-scope';
import {
  useSessionLists,
  useSessionListsState,
  useSessionListsSync,
} from './use-session-lists';

const session = (sessionId: string, over = {}): ListViewSession => ({
  sessionId,
  project: '/w',
  projectName: 'w',
  ...over,
});
const list = (id: string, ids: string[]): SessionList => ({
  id,
  name: `list ${id}`,
  createdAt: '2026-01-01T00:00:00Z',
  members: ids.map((sessionId) => ({
    sessionId,
    project: '/w',
    projectName: 'w',
    pinned: false,
    lastTimestamp: 0,
  })),
});
const report = (...ids: string[]) =>
  ({
    live: ids.map((sessionId) => ({ sessionId, pid: 1 })),
    staleRegistrations: [],
    totalRssKb: 0,
    measuredAt: 0,
  }) as any;
/** Answers that the test gives one by one, in any order. */
const answers = <T>() => {
  const waiting: ((v: T) => void)[] = [];
  return {
    ask: () => new Promise<T>((r) => waiting.push(r)),
    give: (i: number, v: T) => waiting[i](v),
  };
};

const store = new Map<string, string>();
const windowEvents = new EventTarget();
const documentEvents = new EventTarget();
/** The window was asked for, as main says it. */
let opened: (event: unknown) => void;
const choose = (detail: string) =>
  windowEvents.dispatchEvent(Object.assign(new Event(SESSIONS_OPEN_SCOPE_EVENT), { detail }));
let pushLists: (event: unknown, r: any) => void;
const unsubscribe = vi.fn();
const api = {
  onSwitcherOpened: (cb: any) => void (opened = cb),
  getLiveSessions: vi.fn(),
  getSessionLists: vi.fn(),
  onSessionListsUpdated: vi.fn((cb: typeof pushLists) => {
    pushLists = cb;
    return unsubscribe;
  }),
  getSessionsByIds: vi.fn(async (ids: string[]) =>
    ids.map((id) => session(id)),
  ),
  loadSessionEnrichment: vi.fn(async () => ({})),
  loadLastAssistantResponses: vi.fn(async () => ({})),
  loadStoppedLoops: vi.fn(),
  openSessionListMembers: vi.fn(),
  keepSessionList: vi.fn(),
  deleteSessionList: vi.fn(),
  renameSessionList: vi.fn(),
  saveSessionList: vi.fn(),
};
// What SwitcherApp passes in, the same objects in every render.
const outer = {
  resetSelection: vi.fn(),
  showListsNotice: vi.fn(),
  applyEnrichment: vi.fn(),
  setAssistantResponses: vi.fn(),
  sessionSearchRef: { current: { focus: vi.fn() } } as any,
  allSessions: [] as ListViewSession[],
  expired: {} as Record<string, true>,
  empty: {} as Record<string, any>,
  marks: { pins: {}, hidden: [] as string[] },
};
const modeRef = { current: 'sessions' as SwitcherMode };

/** The hooks wired as SwitcherApp wires them. */
const useLists = (p: { mode: SwitcherMode; rows: ListViewSession[]; searching?: boolean }) => {
  const live = useLiveScopeState();
  const lists = useSessionListsState();
  const viewingList =
    lists.sessionLists.find((l) => l.id === lists.viewingListId) ?? null;
  const checklist = useListChecklist({
    ...lists,
    displayedSessions: p.rows,
    listViewActive: !!viewingList,
    viewingList,
    liveSessionIds: () =>
      new Set(live.liveReport?.live.map((l) => l.sessionId!) ?? []),
    isRunning: (s, ids) => ids.has(s.sessionId),
    expiredSessions: outer.expired,
  });
  const { searchesAll, liveOnlyActive } = buildSessionListView({
    sessions: p.rows,
    allSessions: p.rows,
    extraPinnedSessions: [],
    pins: {},
    hidden: [],
    activePids: {},
    hasCustomTitle: () => false,
    hasPrLink: () => false,
    isSearching: !!p.searching,
    pinnedOnly: false,
    pinnedCollapsed: false,
    minorsExpanded: false,
    activeDetectionReady: true,
    liveOnly: live.liveOnly,
    liveFromSetting: live.liveFromSetting,
    viewingList,
  });
  const scope = useLiveScope({ ...live, ...lists, ...outer, ...p, searchesAll, modeRef });
  const actions = useSessionLists({
    ...live,
    ...lists,
    ...scope,
    ...outer,
    displayedSessions: p.rows,
    customTitles: outer.empty,
    branches: outer.empty,
    sessionMarks: outer.marks,
    recaps: outer.empty,
    assistantResponses: outer.empty,
  });
  useSessionListsSync({ ...live, ...lists, ...outer, viewingList });
  return { ...live, ...lists, ...scope, ...actions, ...checklist, searchesAll, liveOnlyActive };
};
const mounted: { unmount: () => Promise<void> }[] = [];
const mount = async (rows: ListViewSession[] = []) => {
  const h = await renderHook(useLists, { mode: 'sessions' as const, rows });
  mounted.push(h);
  return h;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  store.clear();
  modeRef.current = 'sessions';
  api.getLiveSessions.mockResolvedValue(report('a'));
  api.getSessionLists.mockResolvedValue({
    known: true,
    lists: [list('L', ['a', 'b', 'c'])],
  });
  api.loadStoppedLoops.mockResolvedValue({});
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', {
    electronAPI: api,
    localStorage: storage,
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  });
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: documentEvents.addEventListener.bind(documentEvents),
    removeEventListener:
      documentEvents.removeEventListener.bind(documentEvents),
  });
});
afterEach(async () => {
  for (const h of mounted.splice(0)) await h.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useLiveScope', () => {
  it('only the newest live report lands, and a failed look keeps the last', async () => {
    const h = await mount();
    const ps = answers<any>();
    api.getLiveSessions.mockImplementation(ps.ask);
    await h.run(() => {
      void h.current.refreshLiveReport();
      void h.current.refreshLiveReport();
    });
    await h.run(() => ps.give(1, report('new')));
    await h.run(() => ps.give(0, report('old')));
    expect(h.current.liveReport!.live[0].sessionId).toBe('new');
    api.getLiveSessions.mockResolvedValue(null);
    await h.run(() => h.current.refreshLiveReport());
    expect(h.current.liveReport!.live[0].sessionId).toBe('new');
  });

  it('the chip writes the ref at once, and leaves a list', async () => {
    const h = await mount();
    await h.run(() => h.current.openList('L'));
    await h.run(() => {
      h.current.toggleLiveOnly();
      expect(h.current.liveOnlyRef.current).toBe(true);
    });
    expect(h.current.liveOnly).toBe(true);
    expect(h.current.viewingListId).toBeNull();
  });

  it('the listeners set at mount follow a setting changed later', async () => {
    const h = await mount();
    expect(h.current.liveOnly).toBe(false);
    // Chosen on another tab, and opened there: the scope is for Sessions only.
    modeRef.current = 'projects';
    await h.run(() => choose('live'));
    await h.run(() => opened(null));
    expect(h.current.liveOnly).toBe(false);
    modeRef.current = 'sessions';
    await h.run(() => opened(null));
    expect(h.current.liveOnly).toBe(true);
  });

  it('choosing the setting shows it at once, both ways', async () => {
    const h = await mount();
    await h.run(() => choose('live'));
    expect(h.current.liveOnly).toBe(true);
    await h.run(() => choose('all'));
    expect(h.current.liveOnly).toBe(false);
  });

  it('the chip holds until the window is asked for: a click on it or ⌘-Tab is not that', async () => {
    const h = await mount();
    await h.run(() => choose('live'));
    await h.run(() => h.current.toggleLiveOnly());
    expect(h.current.liveOnly).toBe(false);
    // What those two look like in the page.
    await h.run(() => {
      windowEvents.dispatchEvent(new Event('focus'));
      documentEvents.dispatchEvent(new Event('visibilitychange'));
    });
    expect(h.current.liveOnly).toBe(false);
    await h.run(() => opened(null));
    expect(h.current.liveOnly).toBe(true);
  });

  describe('a search', () => {
    const search = (searching: boolean) => ({ mode: 'sessions' as const, rows: [], searching });
    const both = (h: Awaited<ReturnType<typeof mount>>) => [h.current.searchesAll, h.current.liveOnlyActive];

    it('looks at every session while the setting keeps the list to the running ones', async () => {
      const h = await mount();
      await h.run(() => choose('live'));
      expect(both(h)).toEqual([false, true]);
      await h.rerender(search(true));
      expect(both(h)).toEqual([true, false]);
      await h.rerender(search(false));
      expect(both(h)).toEqual([false, true]);
    });

    it('stays among the running ones after a click on the chip', async () => {
      const h = await mount();
      await h.run(() => h.current.toggleLiveOnly());
      await h.rerender(search(true));
      expect(both(h)).toEqual([false, true]);
    });

    it('a click on the chip in the middle of it narrows it, until the next open', async () => {
      const h = await mount();
      await h.run(() => choose('live'));
      await h.rerender(search(true));
      await h.run(() => h.current.toggleLiveOnly());
      expect(both(h)).toEqual([false, true]);
      // The chip is on now, so the next click is the way out.
      await h.run(() => h.current.toggleLiveOnly());
      expect(both(h)).toEqual([false, false]);
      await h.run(() => h.current.toggleLiveOnly());
      await h.run(() => opened(null));
      expect(both(h)).toEqual([true, false]);
    });

    it('an open with the setting All leaves the chip’s scope the chip’s', async () => {
      const h = await mount();
      await h.run(() => h.current.toggleLiveOnly());
      await h.run(() => opened(null));
      await h.rerender(search(true));
      expect(both(h)).toEqual([false, true]);
    });
  });

  it('leaving a list goes back to the running sessions, or to all of them', async () => {
    const h = await mount();
    await h.run(() => h.current.openList('L'));
    await h.run(() => h.current.closeList());
    expect(h.current.liveOnly).toBe(false);
    await h.run(() => choose('live'));
    await h.run(() => h.current.openList('L'));
    expect(h.current.liveOnly).toBe(false);
    await h.run(() => h.current.closeList());
    expect(h.current.liveOnly).toBe(true);
    // Deleted elsewhere while on screen.
    await h.run(() => h.current.openList('L'));
    await h.run(() => pushLists(null, { lists: [] }));
    expect(h.current.viewingListId).toBeNull();
    expect(h.current.liveOnly).toBe(true);
  });

  it('a list on screen now stays, though the listener is from the first render', async () => {
    const h = await mount();
    await h.run(() => choose('live'));
    await h.run(() => h.current.openList('L'));
    await h.run(() => opened(null));
    await h.run(() => choose('live'));
    expect(h.current.viewingListId).toBe('L');
    expect(h.current.liveOnly).toBe(false);
  });
});

describe('saved lists and their store', () => {
  it('a push that lands first wins over the read it overtook', async () => {
    const read = answers<any>();
    api.getSessionLists.mockImplementation(read.ask);
    const h = await mount();
    await h.run(() => pushLists(null, { lists: [list('new', [])] }));
    await h.run(() => read.give(0, { known: true, lists: [] }));
    expect(h.current.sessionLists.map((l) => l.id)).toEqual(['new']);
  });

  it('a store that cannot be read is said, not shown as empty lists', async () => {
    const inspection = {
      parseable: true,
      rawLists: 2,
      rawMembers: 5,
      keptLists: 1,
      keptMembers: 1,
    };
    api.getSessionLists.mockResolvedValue({ known: false, inspection });
    const h = await mount();
    expect(h.current.listsStoreProblem).toEqual(inspection);
    expect(h.current.listsLoaded).toBe(false);
    await h.run(() => pushLists(null, { lists: [] }));
    expect(h.current.listsStoreProblem).toBeNull();
  });

  it('leaves a list that was deleted elsewhere, but not before the lists are known', async () => {
    const read = answers<any>();
    api.getSessionLists.mockImplementation(read.ask);
    const h = await mount();
    await h.run(() => h.current.openList('L'));
    expect(h.current.viewingListId).toBe('L');
    await h.run(() => read.give(0, { known: true, lists: [list('L', [])] }));
    expect(h.current.viewingListId).toBe('L');
    await h.run(() => pushLists(null, { lists: [] }));
    expect(h.current.viewingListId).toBeNull();
  });

  it('fetches members outside the list, and drops an answer for another scope', async () => {
    const h = await mount();
    const byIds = answers<ListViewSession[]>();
    api.getSessionsByIds.mockImplementation(byIds.ask);
    await h.run(() => h.current.openList('L'));
    await h.run(() => pushLists(null, { lists: [list('L', ['z'])] }));
    await h.run(() => byIds.give(1, [session('z')]));
    await h.run(() => byIds.give(0, [session('b')]));
    expect(h.current.extraScopeSessions.map((s) => s.sessionId)).toEqual(['z']);
    expect(h.current.extraScopeSessionsRef.current).toBe(
      h.current.extraScopeSessions,
    );
  });
});

describe('what the user does with lists', () => {
  it('saves the rows on screen when Enter is pressed, without orphans', async () => {
    const h = await mount([session('a')]);
    await h.run(() => h.current.openSaveListPrompt());
    await h.rerender({
      mode: 'sessions',
      rows: [session('b'), session('pid:1', { __liveOrphan: true })],
    });
    api.saveSessionList.mockResolvedValue({
      ok: true,
      lists: { lists: [list('N', ['b'])] },
    });
    await h.run(() => h.current.saveList());
    const [, members] = api.saveSessionList.mock.lastCall!;
    expect(members.map((m: any) => m.sessionId)).toEqual(['b']);
    expect(h.current.saveListPrompt).toBeNull();
    expect(h.current.listsExpanded).toBe(true);
    expect(store.get('codev-lists-expanded')).toBe('1');
  });

  it('renaming keeps the old name when the box is empty', async () => {
    const h = await mount();
    await h.run(() => h.current.openRenameListPrompt('L'));
    expect(h.current.saveListPrompt).toMatchObject({ renameId: 'L' });
    await h.run(() =>
      h.current.setSaveListPrompt((p) => p && { ...p, name: ' ' }),
    );
    await h.run(() => h.current.saveList());
    expect(api.renameSessionList).not.toHaveBeenCalled();
    expect(api.saveSessionList).not.toHaveBeenCalled();
  });

  it('opens members once, with the loops asked for, then forgets the switch', async () => {
    const h = await mount();
    const members = list('L', ['b', 'c']).members;
    const open = answers<any>();
    api.openSessionListMembers.mockImplementation(open.ask);
    await h.run(() => h.current.setRestartLoops(true));
    await h.run(() => {
      void h.current.openListMembers(members, [
        { sessionId: 'b', command: '/loop x' } as any,
      ]);
    });
    await h.run(() => h.current.openListMembers(members, []));
    expect(api.openSessionListMembers).toHaveBeenCalledTimes(1);
    const sent = api.openSessionListMembers.mock.lastCall![0];
    expect(sent.map((m: any) => m.restartLoop)).toEqual(['/loop x', undefined]);
    await h.run(() => open.give(0, { opened: ['b', 'c'], skipped: [] }));
    expect(h.current.restartLoops).toBe(false);
    expect(h.current.openingList).toBe(false);
  });
});

describe('useListChecklist', () => {
  const open = async () => {
    const h = await mount();
    await h.run(() => h.current.openList('L'));
    return h;
  };

  it('has none until a list is viewed; a running member cannot be ticked', async () => {
    const h = await mount();
    expect(h.current.checklist).toBeNull();
    await h.run(() => h.current.openList('L'));
    expect([...h.current.checklist!.tickableIds]).toEqual(['b', 'c']);
    await h.run(() => h.current.toggleMemberTick('a'));
    expect(h.current.untickedMemberIds.size).toBe(0);
    await h.run(() => h.current.toggleMemberTick('b'));
    expect(h.current.checklist!.openCount).toBe(1);
  });

  it('another set disarms the button for good', async () => {
    const h = await open();
    await h.run(() => h.current.setArmedOpenKey(h.current.openKey));
    expect(h.current.armedOpenKey).toBe(h.current.openKey);
    await h.run(() => h.current.toggleMemberTick('b'));
    await h.run(() => h.current.toggleMemberTick('b'));
    expect(h.current.armedOpenKey).toBeNull();
  });

  it('drops the loops of a list that is no longer open', async () => {
    const loops = answers<any>();
    api.loadStoppedLoops.mockImplementation(loops.ask);
    const h = await open();
    await h.run(() => h.current.closeList());
    await h.run(() => loops.give(0, { b: { command: '/loop' } }));
    expect(h.current.stoppedLoops).toEqual({});
  });

  it('asks again when the window is shown, not on every render', async () => {
    const h = await open();
    const asked = api.loadStoppedLoops.mock.calls.length;
    await h.rerender({ mode: 'sessions', rows: [] });
    expect(api.loadStoppedLoops.mock.calls.length).toBe(asked);
    await h.run(() => h.renders[0].setLoopsAsked((n) => n + 1));
    expect(api.loadStoppedLoops.mock.calls.length).toBe(asked + 1);
  });
});
