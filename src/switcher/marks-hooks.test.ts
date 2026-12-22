import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ListViewSession } from '../session-list-view';
import { renderHook } from '../test-utils/render-hook';
import { PIN_GROUPS_COLLAPSED_KEY, UNPIN_ALL_UNDO_MS } from './constants';
import type { MarksState } from './types';
import { useListsNotice } from './use-lists-notice';
import {
  useSessionMarksActions,
  useSessionMarksState,
  useSessionMarksSync,
} from './use-session-marks';

const pin = (group: string | null = null) => ({
  pinnedAt: '2026-01-01T00:00:00Z',
  cwd: '/w',
  group,
});
const session = (sessionId: string): ListViewSession => ({
  sessionId,
  project: '/w',
  projectName: 'w',
});
/** An answer the test gives when it wants to. */
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

const store = new Map<string, string>();
let push: (event: unknown, m: any) => void;
const unsubscribe = vi.fn();
const api = {
  getSessionMarks: vi.fn(),
  onSessionMarksUpdated: vi.fn((cb: typeof push) => {
    push = cb;
    return unsubscribe;
  }),
  getSessionsByIds: vi.fn(async (ids: string[]) => ids.map(session)),
  loadSessionEnrichment: vi.fn(async () => ({})),
  loadLastAssistantResponses: vi.fn(async () => ({})),
  pinSession: vi.fn(),
  unpinSession: vi.fn(),
  unpinSessions: vi.fn(),
  restorePins: vi.fn(),
  setPinGroup: vi.fn(),
  renamePinGroup: vi.fn(),
  deletePinGroup: vi.fn(),
  hideSession: vi.fn(),
  unhideSession: vi.fn(),
};
// What SwitcherApp passes in, the same objects in every render.
const outer = {
  suppressHoverSelection: vi.fn(),
  resetSelection: vi.fn(),
  showListsNotice: vi.fn(),
  setSelectedSessionIndex: vi.fn(),
  applyEnrichment: vi.fn(),
  setAssistantResponses: vi.fn(),
  sessionSearchRef: { current: { focus: vi.fn() } } as any,
  allSessions: [] as ListViewSession[],
};

/** The three hooks wired as SwitcherApp wires them. */
const useMarks = (p: { displayedSessions: ListViewSession[] }) => {
  const state = useSessionMarksState();
  const actions = useSessionMarksActions({
    ...state,
    ...outer,
    hiddenSet: new Set(state.sessionMarks.hidden),
    hasPins: Object.keys(state.sessionMarks.pins).length > 0,
  });
  useSessionMarksSync({
    ...state,
    ...outer,
    displayedSessions: p.displayedSessions,
  });
  return { ...state, ...actions };
};
const mount = (displayedSessions: ListViewSession[] = []) =>
  renderHook(useMarks, { displayedSessions });
const ok = (marks: MarksState, more = {}) => ({ ok: true, marks, ...more });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  store.clear();
  api.getSessionMarks.mockResolvedValue({
    known: true,
    pins: { a: pin('Work'), b: pin() },
    hidden: [],
  });
  vi.stubGlobal('window', { electronAPI: api });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('loading the marks', () => {
  it('a push that lands first wins over the read it overtook', async () => {
    const read = deferred<any>();
    api.getSessionMarks.mockReturnValue(read.promise);
    const h = await mount();
    await h.run(() => push(null, { pins: { new: pin() }, hidden: [] }));
    await h.run(() => read.resolve({ known: true, pins: {}, hidden: [] }));
    expect(Object.keys(h.current.sessionMarks.pins)).toEqual(['new']);
    expect(h.current.marksLoaded).toBe(true);
  });

  it('subscribes once and lets go at unmount', async () => {
    const h = await mount();
    await h.rerender({ displayedSessions: [session('a')] });
    expect(api.onSessionMarksUpdated).toHaveBeenCalledTimes(1);
    expect(api.getSessionMarks).toHaveBeenCalledTimes(1);
    await h.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('pinned-only survives a store that could not be read, not an empty one', async () => {
    store.set('codev-pinned-only', '1');
    api.getSessionMarks.mockResolvedValue({ known: false, pins: {} });
    const unknown = await mount();
    expect(unknown.current.pinnedOnly).toBe(true);
    expect(store.get('codev-pinned-only')).toBe('1');

    api.getSessionMarks.mockResolvedValue({ known: true, pins: {} });
    const empty = await mount();
    expect(empty.current.pinnedOnly).toBe(false);
    expect(store.get('codev-pinned-only')).toBe('0');
  });

  it('fetches the pinned sessions the list does not hold, once per set', async () => {
    const h = await mount();
    expect(api.getSessionsByIds.mock.calls).toEqual([[['a', 'b']]]);
    expect(h.current.extraPinnedSessions.map((s) => s.sessionId)).toEqual([
      'a',
      'b',
    ]);
    expect(h.current.extraPinnedSessionsRef.current).toBe(
      h.current.extraPinnedSessions,
    );
    // The same pins in a new object, as any change of a group brings.
    await h.run(() => push(null, { pins: { b: pin(), a: pin() }, hidden: [] }));
    expect(api.getSessionsByIds).toHaveBeenCalledTimes(1);
  });
});

describe('pin and hide', () => {
  it('a pin that is there is removed, and the selection follows its session', async () => {
    const h = await mount([session('x'), session('a')]);
    api.unpinSession.mockResolvedValue(ok({ pins: { b: pin() }, hidden: [] }));
    await h.run(() => h.current.togglePin(session('a')));
    expect(api.unpinSession).toHaveBeenCalledWith('a');
    expect(api.pinSession).not.toHaveBeenCalled();
    expect(outer.setSelectedSessionIndex).toHaveBeenLastCalledWith(1);
    expect(h.current.reanchorSelectionRef.current).toBeNull();
  });

  it('a session that left the list only clamps the selection', async () => {
    const h = await mount([session('x')]);
    api.hideSession.mockResolvedValue(ok({ pins: {}, hidden: ['a'] }));
    await h.run(() => h.current.toggleHide(session('a')));
    const clamp = outer.setSelectedSessionIndex.mock.lastCall![0];
    expect([0, 5].map(clamp)).toEqual([0, 0]);
  });
});

describe('unpin all and its undo', () => {
  const unpinned = () => {
    api.unpinSessions.mockResolvedValue(
      ok({ pins: {}, hidden: [] }, { removed: { a: pin('Work'), b: pin() } }),
    );
  };

  it('sends the pins of this render, and offers the undo for its time only', async () => {
    unpinned();
    const h = await mount();
    await h.run(() => h.current.unpinAll());
    expect(api.unpinSessions).toHaveBeenCalledWith(['a', 'b']);
    expect(h.current.pinsUndo?.count).toBe(2);
    await h.run(() => vi.advanceTimersByTime(UNPIN_ALL_UNDO_MS - 1));
    expect(h.current.pinsUndo).not.toBeNull();
    await h.run(() => vi.advanceTimersByTime(1));
    expect(h.current.pinsUndo).toBeNull();
  });

  it('the undo puts the records and pinned-only back', async () => {
    unpinned();
    const h = await mount();
    await h.run(() => h.current.togglePinnedOnly());
    await h.run(() => h.current.unpinAll());
    // No pins left: the effect switched the scope off.
    expect(h.current.pinnedOnly).toBe(false);
    api.restorePins.mockResolvedValue(
      ok({ pins: { a: pin('Work'), b: pin() }, hidden: [] }),
    );
    await h.run(() => h.current.undoUnpinAll());
    expect(api.restorePins).toHaveBeenCalledWith({ a: pin('Work'), b: pin() });
    expect(h.current.pinnedOnly).toBe(true);
    expect(h.current.pinsUndo).toBeNull();
  });

  it('says why when the store refuses, and changes nothing', async () => {
    api.unpinSessions.mockResolvedValue({
      ok: false,
      error: 'marks store unreadable',
    });
    const h = await mount();
    await h.run(() => h.current.unpinAll());
    expect(outer.showListsNotice.mock.lastCall![0]).toContain(
      'session-marks.json',
    );
    expect(Object.keys(h.current.sessionMarks.pins)).toEqual(['a', 'b']);
  });

  it('the armed button disarms by itself', async () => {
    const h = await mount();
    await h.run(() => h.current.armUnpinAll());
    expect(h.current.confirmUnpinAll).toBe(true);
    await h.run(() => vi.advanceTimersByTime(4000));
    expect(h.current.confirmUnpinAll).toBe(false);
  });
});

describe('pin groups', () => {
  it('moves the selected pin, and unfolds the group it lands in', async () => {
    store.set(PIN_GROUPS_COLLAPSED_KEY, '["Work"]');
    const h = await mount();
    expect([...h.current.collapsedPinGroups]).toEqual(['Work']);
    api.setPinGroup.mockResolvedValue(
      ok({ pins: { a: pin('Work'), b: pin('Work') }, hidden: [] }),
    );
    await h.run(() => h.current.openGroupPicker(session('b')));
    expect(h.current.groupPrompt).toMatchObject({ pinned: true, active: -1 });
    await h.run(() => h.current.submitGroupPrompt({ value: 'Work' }));
    expect(api.setPinGroup).toHaveBeenCalledWith(['b'], 'Work');
    expect([...h.current.collapsedPinGroups]).toEqual([]);
    expect(store.get(PIN_GROUPS_COLLAPSED_KEY)).toBe('[]');
    expect(h.current.groupPrompt).toBeNull();
  });

  it('pins an unpinned session straight into the group, in one write', async () => {
    const h = await mount();
    api.pinSession.mockResolvedValue(
      ok({ pins: { c: pin('New') }, hidden: [] }),
    );
    await h.run(() => h.current.openGroupPicker(session('c')));
    await h.run(() =>
      h.current.setGroupPrompt((p) => p && { ...p, name: ' New ' }),
    );
    await h.run(() => h.current.submitGroupPrompt());
    expect(api.pinSession).toHaveBeenCalledWith(
      'c',
      expect.objectContaining({ group: 'New' }),
    );
    expect(api.setPinGroup).not.toHaveBeenCalled();
  });

  it('a renamed group stays folded under its new name', async () => {
    store.set(PIN_GROUPS_COLLAPSED_KEY, '["Work"]');
    const h = await mount();
    api.renamePinGroup.mockResolvedValue(
      ok({ pins: { a: pin('Office') }, hidden: [] }),
    );
    await h.run(() => h.current.openRenamePinGroup('Work'));
    await h.run(() =>
      h.current.setGroupPrompt((p) => p && { ...p, name: 'Office' }),
    );
    await h.run(() => h.current.submitGroupPrompt());
    expect(api.renamePinGroup).toHaveBeenCalledWith('Work', 'Office');
    expect([...h.current.collapsedPinGroups]).toEqual(['Office']);
  });

  it('ungroup acts on the second press of the same button only', async () => {
    const h = await mount();
    api.deletePinGroup.mockResolvedValue(ok({ pins: {}, hidden: [] }));
    const section = { group: 'Work', sessionIds: ['a'] } as any;
    await h.run(() => h.current.runGroupAction(section, 'unpin'));
    await h.run(() => h.current.runGroupAction(section, 'ungroup'));
    expect(api.deletePinGroup).not.toHaveBeenCalled();
    expect(api.unpinSessions).not.toHaveBeenCalled();
    await h.run(() => h.current.runGroupAction(section, 'ungroup'));
    expect(api.deletePinGroup).toHaveBeenCalledWith('Work');
    expect(h.current.confirmGroupAction).toBeNull();
  });
});

describe('useListsNotice', () => {
  it('a second notice gets its own six seconds', async () => {
    const h = await renderHook(() => useListsNotice(), undefined);
    await h.run(() => h.renders[0].showListsNotice('one'));
    await h.run(() => vi.advanceTimersByTime(5000));
    await h.run(() => h.renders[0].showListsNotice('two'));
    await h.run(() => vi.advanceTimersByTime(5000));
    expect(h.current.listsNotice).toBe('two');
    await h.run(() => vi.advanceTimersByTime(1000));
    expect(h.current.listsNotice).toBeNull();
  });
});
