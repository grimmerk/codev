import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isLeftBehind } from '../quote-reply/left-behind';
import type { ListViewSession } from '../session-list-view';
import {
  registerSwitcherListeners,
  RegisterSwitcherListenersContext,
} from './register-listeners';
import type { SwitcherMode } from './types';

vi.mock('./electron-actions', () => ({
  hideApp: vi.fn(),
  saveWorkingFolder: vi.fn(async () => ({ status: 'ok' })),
}));

/** An element of the side panel: `is`, inside what `within` names besides. */
const inThePanel = (is: string, value?: string, within: string[] = []) => ({
  value,
  matches: (q: string) => q === is,
  closest(q: string) {
    return [is, '[data-session-panel]', ...within].includes(q) ? this : null;
  },
});

const session = (sessionId: string, over = {}): ListViewSession => ({
  sessionId,
  project: `/w/${sessionId}`,
  projectName: sessionId,
  ...over,
});

/** Every `on…` channel's callback, as main would call it. */
let pushes: Record<string, (event: unknown, ...args: any[]) => any>;
let calls: string[];
const reads: Record<string, unknown> = {
  getAccounts: { ok: true, accounts: [1, 2] },
  getSessionStatuses: {},
  getShortcuts: {},
  getAppMode: 'menubar',
  getDefaultSwitcherMode: 'sessions',
  getSessionPreview: null,
  detectActiveIDEProjects: [],
};
const refreshSessionPreview = vi.fn();
let documentEvents: EventTarget;
let windowEvents: EventTarget;
/** What the page has selected; the side panel's text can be. */
let selection: any;

/** A setter that behaves like React's, over a plain variable. */
const cell = <T>(value: T) => {
  const c = {
    value,
    set: vi.fn((u: any) => {
      c.value = typeof u === 'function' ? u(c.value) : u;
    }),
  };
  return c;
};

beforeEach(() => {
  vi.useFakeTimers();
  refreshSessionPreview.mockReset().mockResolvedValue({});
  pushes = {};
  calls = [];
  documentEvents = new EventTarget();
  windowEvents = new EventTarget();
  const electronAPI = new Proxy(
    {},
    {
      get: (_t, name: string) => {
        if (/^on[A-Z]/.test(name))
          return (cb: any) => {
            if (pushes[name]) throw new Error(`${name} registered twice`);
            pushes[name] = cb;
          };
        if (name === 'refreshSessionPreview') return refreshSessionPreview;
        return async () => {
          calls.push(name);
          return reads[name];
        };
      },
    },
  );
  const bound = (t: EventTarget) => ({
    addEventListener: t.addEventListener.bind(t),
    removeEventListener: t.removeEventListener.bind(t),
  });
  selection = null;
  vi.stubGlobal('window', { electronAPI, getSelection: () => selection, ...bound(windowEvents) });
  vi.stubGlobal('document', {
    // The target of a key pressed with nothing focused.
    body: documentEvents,
    ...bound(documentEvents),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const setup = async (
  over: Partial<RegisterSwitcherListenersContext> = {},
  mode: SwitcherMode = 'sessions',
) => {
  const cells = {
    all: cell<ListViewSession[]>([]),
    shown: cell<ListViewSession[]>([]),
    banner: cell<string | null>(null),
    search: cell('old'),
    selected: cell(3),
    minors: cell(true),
    multi: cell(false),
  };
  const fns = {
    fetchClaudeSessions: vi.fn(async () => undefined),
    fetchRecentProjectRecord: vi.fn(async () => undefined),
    fetchWorkingFolderAndUpdate: vi.fn(async () => undefined),
    scheduleDeepSearch: vi.fn(),
    applyStatuses: vi.fn(),
    focusOpenLayer: vi.fn(),
    refocusRespectingLayers: vi.fn(),
    layerOwnsKeyboard: vi.fn(() => false),
    applySearchFilter: vi.fn((rows: any[], q: string) =>
      rows.filter((s) => s.sessionId.includes(q)),
    ),
  };
  const palette = { open: vi.fn(), close: vi.fn() };
  const ctx = {
    ...fns,
    optionPress: { current: false },
    modeRef: { current: mode },
    paletteActionsRef: { current: palette },
    sessionSearchRef: { current: null },
    showProjectsTabRef: { current: true },
    setMode: vi.fn(),
    setIsMultiAccountUI: cells.multi.set,
    initialMode: mode,
    idleSeenRef: { current: null },
    allSessionsRef: { current: [] as ListViewSession[] },
    setAssistantResponses: vi.fn(),
    setAllSessions: cells.all.set,
    setSessions: cells.shown.set,
    sessionSearchRef2: { current: '' },
    setQuickSwitcherShortcut: vi.fn(),
    setCommandPaletteShortcut: vi.fn(),
    bannerTimeoutRef: { current: null },
    setModeBanner: cells.banner.set,
    setCurrentAppMode: vi.fn(),
    paletteOpenRef: { current: false },
    setActiveIDEFolders: vi.fn(),
    setMinorsExpanded: cells.minors.set,
    clearSessionSearchOnShowRef: { current: false },
    keepPanelSessionRef: { current: () => false },
    setSessionSearchValue: cells.search.set,
    setSelectedSessionIndex: cells.selected.set,
    setLoopsAsked: vi.fn(),
    setSessionPreview: vi.fn(),
    ignoreMouseEnterRef: { current: false },
    pointerNowRef: { current: { x: 1, y: 1 } },
    pointerAnchorRef: { current: { x: 1, y: 1 } },
    setWorkingPathInfoArray: vi.fn(),
    updateWorkingPathUIAndList: vi.fn(async () => undefined),
    setPathInfoArray: vi.fn(),
    setProjectBranches: vi.fn(),
    ...over,
  } as unknown as RegisterSwitcherListenersContext;
  const cleanup = registerSwitcherListeners(ctx);
  await vi.advanceTimersByTimeAsync(0);
  for (const f of Object.values(fns)) f.mockClear();
  vi.mocked(ctx.setMode).mockClear();
  return { ctx, cells, palette, cleanup };
};
const press = (key: string, more = {}) => {
  const e = Object.assign(new Event('keydown', { cancelable: true }), {
    key,
    keyCode: 0,
    ...more,
  });
  documentEvents.dispatchEvent(e);
  return e;
};

describe('registerSwitcherListeners', () => {
  it('registers each of the 15 pushes from main once', async () => {
    // A second registration of one throws (see electronAPI above).
    await setup();
    expect(Object.keys(pushes)).toHaveLength(15);
  });

  it('reads the list once when it opens on Sessions, the default tab too', async () => {
    let asked = 0;
    const fetchClaudeSessions = async () => void asked++;
    await setup({ fetchClaudeSessions });
    expect(asked).toBe(1);
  });

  it('the cleanup takes the two key listeners away', async () => {
    const { ctx, cleanup } = await setup();
    press('2', { metaKey: true });
    expect(ctx.setMode).toHaveBeenCalledTimes(1);
    cleanup();
    press('3', { metaKey: true });
    expect(ctx.setMode).toHaveBeenCalledTimes(1);
  });

  describe('keys', () => {
    it('Tab goes to the other tab, by the mode of now', async () => {
      const { ctx } = await setup();
      press('Tab');
      expect(ctx.modeRef.current).toBe('projects');
      expect(ctx.fetchClaudeSessions).not.toHaveBeenCalled();
      press('Tab');
      expect(ctx.modeRef.current).toBe('sessions');
      expect(ctx.fetchClaudeSessions).toHaveBeenCalledTimes(1);
      ctx.modeRef.current = 'terminal';
      press('Tab');
      expect(ctx.modeRef.current).toBe('terminal');
    });

    it('a hidden Projects tab is skipped, also when it was hidden later', async () => {
      const { ctx } = await setup();
      ctx.showProjectsTabRef.current = false;
      press('Tab');
      expect(ctx.modeRef.current).toBe('sessions');
      expect(ctx.setMode).not.toHaveBeenCalled();
    });

    it('under an open layer no key switches tabs; Tab goes back into it', async () => {
      const { ctx } = await setup({ layerOwnsKeyboard: () => true });
      press('1', { metaKey: true });
      expect(ctx.setMode).not.toHaveBeenCalled();
      expect(press('Tab').defaultPrevented).toBe(true);
      expect(ctx.focusOpenLayer).toHaveBeenCalledTimes(1);
      expect(ctx.modeRef.current).toBe('sessions');
    });

    it('⌘K opens the palette of the latest render, not on the Term tab', async () => {
      const { ctx, palette } = await setup();
      const later = { open: vi.fn(), close: vi.fn() };
      ctx.paletteActionsRef.current = later;
      const k = () => press('k', { metaKey: true });
      k();
      ctx.modeRef.current = 'terminal';
      k();
      expect(later.open.mock.calls).toEqual([['']]);
      expect(palette.open).not.toHaveBeenCalled();
    });
  });

  describe('the window is shown', () => {
    it('refreshes by the tab of now, and pauses the hover selection', async () => {
      const { ctx, cells } = await setup();
      await pushes.onFocusWindow(null);
      expect(ctx.fetchClaudeSessions).toHaveBeenCalledTimes(1);
      expect(ctx.fetchRecentProjectRecord).toHaveBeenCalledTimes(1);
      expect(cells.minors.value).toBe(false);
      expect(ctx.pointerAnchorRef.current).toBeNull();
      expect(ctx.ignoreMouseEnterRef.current).toBe(true);
      vi.advanceTimersByTime(300);
      expect(ctx.ignoreMouseEnterRef.current).toBe(false);
      expect(ctx.refocusRespectingLayers).toHaveBeenCalledTimes(1);

      ctx.modeRef.current = 'terminal';
      await pushes.onFocusWindow(null);
      expect(ctx.fetchClaudeSessions).toHaveBeenCalledTimes(1);
      expect(ctx.fetchRecentProjectRecord).toHaveBeenCalledTimes(1);
    });

    it('leaves a reply being written, or text selected, in the side panel alone', async () => {
      const { ctx } = await setup();
      const show = async () => {
        await pushes.onFocusWindow(null);
        vi.advanceTimersByTime(300);
        return vi.mocked(ctx.refocusRespectingLayers).mock.calls.length;
      };
      const inPanel = inThePanel('[data-reply-box]', 'half a reply');
      (document as any).activeElement = inPanel;
      expect(await show()).toBe(0);
      // Asked for by its key: what is typed next is a search.
      pushes.onSwitcherOpened(null);
      vi.advanceTimersByTime(100);
      expect(ctx.refocusRespectingLayers).toHaveBeenCalledTimes(1);
      vi.mocked(ctx.refocusRespectingLayers).mockClear();
      (document as any).activeElement = null;
      selection = { anchorNode: { parentElement: inPanel }, toString: () => 'copied' };
      expect(await show()).toBe(0);
      // Asked for by its key: `q` of a search must not quote what is still selected.
      const removeAllRanges = vi.fn();
      selection = { anchorNode: { parentElement: inPanel }, toString: () => 'copied', removeAllRanges };
      pushes.onSwitcherOpened(null);
      vi.advanceTimersByTime(100);
      expect(removeAllRanges).toHaveBeenCalledTimes(1);
      expect(ctx.refocusRespectingLayers).toHaveBeenCalledTimes(1);
      vi.mocked(ctx.refocusRespectingLayers).mockClear();
      // A caret left there selects nothing.
      selection = { anchorNode: { parentElement: inPanel }, toString: () => '' };
      expect(await show()).toBe(1);
    });

    it('a letter typed over text that was selected before the window was left begins a search', async () => {
      const { ctx, cleanup } = await setup();
      const inPanel = {
        closest: (q: string) => (q === '[data-session-panel]' ? {} : null),
      };
      const removeAllRanges = vi.fn();
      const select = (parentElement: unknown = inPanel) => {
        selection = {
          anchorNode: { parentElement },
          toString: () => 'copied',
          removeAllRanges,
        };
      };
      /** What a key did to the selection, and whether the search box got it. */
      const after = (key: string, more = {}) => {
        removeAllRanges.mockClear();
        vi.mocked(ctx.refocusRespectingLayers).mockClear();
        // Heard on the window: the conversation lets no key get to the document.
        windowEvents.dispatchEvent(
          Object.assign(new Event('keydown'), { key, ...more }),
        );
        return [
          removeAllRanges.mock.calls.length,
          vi.mocked(ctx.refocusRespectingLayers).mock.calls.length,
        ];
      };
      const pressIn = (target: unknown) => {
        const e = new Event('pointerdown');
        Object.defineProperty(e, 'target', { value: target });
        documentEvents.dispatchEvent(e);
      };
      pressIn(inPanel);
      select();
      // Just selected: `q` is the conversation's (QuoteLayer).
      expect([after('q'), isLeftBehind(inPanel as any)]).toEqual([
        [0, 0],
        false,
      ]);

      windowEvents.dispatchEvent(new Event('blur'));
      await pushes.onFocusWindow(null);
      vi.advanceTimersByTime(300);
      expect(ctx.refocusRespectingLayers).not.toHaveBeenCalled(); // still there to copy
      expect(isLeftBehind(inPanel as any)).toBe(true);
      expect([
        after('c', { metaKey: true }),
        after('ArrowDown'),
        after(' '),
      ]).toEqual([
        [0, 0],
        [0, 0],
        [0, 0],
      ]);
      expect([after('q'), after('t')]).toEqual([
        [1, 1],
        [1, 1],
      ]);
      vi.mocked(ctx.layerOwnsKeyboard).mockReturnValue(true);
      expect(after('q')).toEqual([0, 0]);
      vi.mocked(ctx.layerOwnsKeyboard).mockReturnValue(false);
      select({ closest: () => null }); // in the full conversation view, where no search is typed
      expect(after('q')).toEqual([0, 0]);

      select();
      pressIn({ closest: () => null });
      expect(after('q')).toEqual([1, 1]);
      pressIn(inPanel);
      expect(after('q')).toEqual([0, 0]);

      windowEvents.dispatchEvent(new Event('blur'));
      cleanup();
      expect(after('q')).toEqual([0, 0]);
    });

    it('an empty reply box left focused does not take the next search; one just clicked keeps the focus', async () => {
      const { ctx } = await setup();
      const box = { ...inThePanel('[data-reply-box]', ''), closest: (q: string) => (q.includes('[data-session-panel]') ? {} : null) };
      (document as any).activeElement = box;
      const press = new Event('pointerdown');
      Object.defineProperty(press, 'target', { value: box });
      documentEvents.dispatchEvent(press);
      await pushes.onFocusWindow(null);
      vi.advanceTimersByTime(300);
      expect(ctx.refocusRespectingLayers).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2000);
      await pushes.onFocusWindow(null);
      vi.advanceTimersByTime(300);
      expect(ctx.refocusRespectingLayers).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['an option', inThePanel('[data-ask-option]', undefined, ['[data-ask-card]'])],
      ['an empty own text', inThePanel('[data-ask-own]', '', ['[data-ask-card]'])],
      ['the messages, where a question that ended left them', inThePanel('[data-messages]')],
    ])('another app and back, with the keys on %s: they stay out of the search box', async (_what, at) => {
      const { ctx } = await setup();
      (document as any).activeElement = at;
      await pushes.onFocusWindow(null);
      vi.advanceTimersByTime(300);
      expect(ctx.refocusRespectingLayers).not.toHaveBeenCalled();
    });

    it('the shortcut asks for a search: it takes the keys from the messages, not from an open question', async () => {
      const { ctx } = await setup();
      const open = (at: unknown) => {
        vi.mocked(ctx.refocusRespectingLayers).mockClear();
        (document as any).activeElement = at;
        pushes.onSwitcherOpened(null);
        vi.advanceTimersByTime(100);
        return vi.mocked(ctx.refocusRespectingLayers).mock.calls.length;
      };
      expect(open(inThePanel('[data-ask-option]', undefined, ['[data-ask-card]']))).toBe(0);
      expect(open(inThePanel('[data-ask-own]', 'half', ['[data-ask-card]']))).toBe(0);
      expect(open(inThePanel('[data-messages]'))).toBe(1);
      expect(open(inThePanel('[data-reply-box]', 'half a reply'))).toBe(1);
    });

    it('leaves the selection to the side panel when it keeps its session', async () => {
      const { ctx, cells } = await setup();
      ctx.clearSessionSearchOnShowRef.current = true;
      ctx.keepPanelSessionRef.current = () => true;
      const was = cells.selected.value;
      await pushes.onFocusWindow(null);
      expect(cells.search.value).toBe('');
      expect(cells.selected.value).toBe(was);
    });

    it('clears the search only after a session was opened, and once', async () => {
      const { ctx, cells } = await setup();
      const rows = [session('a')];
      ctx.allSessionsRef.current = rows;
      ctx.sessionSearchRef2.current = 'old';
      await pushes.onFocusWindow(null);
      expect(ctx.sessionSearchRef2.current).toBe('old');

      ctx.clearSessionSearchOnShowRef.current = true;
      await pushes.onFocusWindow(null);
      expect(cells.search.value).toBe('');
      expect(ctx.sessionSearchRef2.current).toBe('');
      expect(cells.selected.value).toBe(-1);
      expect(cells.shown.value).toBe(rows);
      expect(vi.mocked(ctx.scheduleDeepSearch).mock.calls).toEqual([['']]);
      expect(ctx.clearSessionSearchOnShowRef.current).toBe(false);
    });
  });

  describe('a status push', () => {
    const idle = (timestamp: number) => ({ status: 'idle', timestamp });

    it('re-reads only the sessions whose turn just ended', async () => {
      const { ctx, cells } = await setup();
      const rows = [
        session('a', { lastTimestamp: 5000 }),
        session('b', { lastTimestamp: 1000 }),
      ];
      ctx.allSessionsRef.current = rows;
      cells.all.value = rows;
      cells.shown.value = rows;
      pushes.onSessionStatusesUpdated(null, { a: idle(1), b: idle(1) });
      vi.advanceTimersByTime(300);
      refreshSessionPreview.mockClear();
      refreshSessionPreview.mockResolvedValue({
        b: { lastUserMessage: 'new', lastAssistantMessage: 'r' },
      });
      pushes.onSessionStatusesUpdated(null, { a: idle(1), b: idle(9) });
      expect(refreshSessionPreview).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(300);
      expect(refreshSessionPreview.mock.calls).toEqual([[[rows[1]]]]);
      // Its time is the Stop hook's, so it is the newest row now.
      expect(cells.all.value.map((s) => s.sessionId)).toEqual(['b', 'a']);
      expect(cells.all.value[0].lastUserMessage).toBe('new');
      expect(ctx.allSessionsRef.current).toBe(cells.all.value);
    });

    it('keeps the rows filtered by the text of the moment it lands', async () => {
      const { ctx, cells } = await setup();
      const rows = [session('a'), session('b')];
      ctx.allSessionsRef.current = rows;
      cells.all.value = rows;
      cells.shown.value = rows;
      ctx.idleSeenRef.current = {};
      refreshSessionPreview.mockResolvedValue({ a: {} });
      pushes.onSessionStatusesUpdated(null, { a: idle(9) });
      ctx.sessionSearchRef2.current = 'b';
      await vi.advanceTimersByTimeAsync(300);
      expect(cells.shown.value.map((s) => s.sessionId)).toEqual(['b']);
      expect(cells.all.value).toHaveLength(2);
    });
  });

  describe('the other pushes', () => {
    it('⌃⌘K closes an open palette, and does not open over a layer', async () => {
      const { ctx, palette } = await setup({}, 'terminal');
      ctx.paletteOpenRef.current = true;
      pushes.onCommandPaletteShortcut(null, { toggle: true });
      expect(palette.close).toHaveBeenCalledTimes(1);

      ctx.paletteOpenRef.current = false;
      vi.mocked(ctx.layerOwnsKeyboard).mockReturnValue(true);
      pushes.onCommandPaletteShortcut(null, { toggle: true });
      expect(palette.open).not.toHaveBeenCalled();

      vi.mocked(ctx.layerOwnsKeyboard).mockReturnValue(false);
      ctx.modeRef.current = 'terminal';
      pushes.onCommandPaletteShortcut(null, { toggle: true });
      expect(ctx.modeRef.current).toBe('sessions');
      expect(palette.open).toHaveBeenCalledTimes(1);
    });

    it('leaves only the Term tab, and only for a tab it knows', async () => {
      const { ctx } = await setup({}, 'projects');
      ctx.modeRef.current = 'projects';
      pushes.onQuickSwitcherLeaveTerminal(null, 'sessions');
      expect(ctx.modeRef.current).toBe('projects');
      ctx.modeRef.current = 'terminal';
      pushes.onQuickSwitcherLeaveTerminal(null, 'something else');
      expect(ctx.modeRef.current).toBe('terminal');
      pushes.onQuickSwitcherLeaveTerminal(null, 'sessions');
      expect(ctx.modeRef.current).toBe('sessions');
    });

    it('the menu-bar banner names the shortcut last pushed, then goes', async () => {
      const { cells } = await setup();
      pushes.onShortcutsUpdated(null, {
        quickSwitcher: 'Command+Control+U',
      });
      pushes.onAppModeChanged(null, 'menubar');
      expect(cells.banner.value).toMatch(/⌘U|U/);
      vi.advanceTimersByTime(4000);
      pushes.onSwitchNotice(null, 'a notice');
      vi.advanceTimersByTime(4000);
      expect(cells.banner.value).toBe('a notice');
      vi.advanceTimersByTime(4000);
      expect(cells.banner.value).toBeNull();
    });

    it('the account hint follows the number of accounts on focus', async () => {
      const { cells } = await setup();
      expect(cells.multi.value).toBe(true);
      reads.getAccounts = { ok: true, accounts: [1] };
      windowEvents.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect(cells.multi.value).toBe(false);
      reads.getAccounts = { ok: true, accounts: [1, 2] };
    });
  });
});
