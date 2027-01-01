import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { PANEL_SETTING_EVENT, PANEL_SETTING_KEY, PANEL_SHOWN_KEY } from './panel-layout';
import { isRowOf, useSessionPanel } from './use-session-panel';

type Row = { sessionId: string };
const rows = (...ids: string[]): Row[] => ids.map((sessionId) => ({ sessionId }));

let stored: Map<string, string>;
let listeners: Map<string, Set<(e: any) => void>>;
const body = { closest: (): null => null };
const fire = (type: string, e: Record<string, unknown> = {}) =>
  [...(listeners.get(type) ?? [])].forEach((fn) => fn({ type, ...e }));

beforeEach(() => {
  stored = new Map([[PANEL_SETTING_KEY, 'on']]);
  listeners = new Map();
  vi.stubGlobal('document', { body, activeElement: body });
  vi.stubGlobal('window', {
    innerWidth: 1200,
    localStorage: {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
    },
    addEventListener: (t: string, fn: any) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: any) => listeners.get(t)?.delete(fn),
    dispatchEvent: (e: any) => fire(e.type, e),
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The hook with the switcher's side of the deal: the selection it moves. */
const mount = async (first: { rows: Row[]; index: number; scope?: string }) => {
  const searchBox = { current: null as any };
  const picked = { current: first.index };
  const blocked = { current: false };
  const moves: number[] = [];
  const conversation = { current: null as any };
  const said: string[] = [];
  let props = { scope: '', ...first };
  const h = await renderHook((p: typeof props) => useSessionPanel<Row>({
    onSessionsTab: true,
    rows: p.rows,
    selectedIndex: p.index,
    setSelectedIndex: (i) => moves.push(i),
    pickedIndexRef: picked,
    scope: p.scope,
    keysBlocked: () => blocked.current,
    searchBoxRef: searchBox,
    conversationRef: conversation,
    rowFor: (t) => ({ sessionId: t.sessionId, ...(t.accountLabel ? { accountLabel: t.accountLabel } : {}) }),
    reveal: () => undefined,
    notify: (text) => said.push(text),
  }), props);
  return {
    h,
    picked,
    blocked,
    moves,
    conversation,
    said,
    searchBox,
    /** Render new props, then apply the selection the hook asked for, as the switcher does. */
    to: async (next: Partial<typeof props>) => {
      props = { ...props, ...next };
      const before = moves.length;
      await h.rerender(props);
      if (moves.length > before) {
        props = { ...props, index: moves[moves.length - 1] };
        await h.rerender(props);
      }
    },
  };
};

describe('isRowOf', () => {
  it('goes by the id and, when both sides know it, the account', () => {
    const target = { sessionId: 'x', accountLabel: 'main' };
    expect(isRowOf({ sessionId: 'x', accountLabel: 'main' }, target)).toBe(true);
    expect(isRowOf({ sessionId: 'x' }, target)).toBe(true);
    expect(isRowOf({ sessionId: 'x', accountLabel: 'side' }, { sessionId: 'x' })).toBe(true);
    expect(isRowOf({ sessionId: 'x', accountLabel: 'side' }, target)).toBe(false);
    expect(isRowOf({ sessionId: 'y', accountLabel: 'main' }, target)).toBe(false);
    expect(isRowOf({ sessionId: 'x', __liveOrphan: true }, target)).toBe(false);
    expect(isRowOf(null, target)).toBe(false);
  });
});

describe('useSessionPanel', () => {
  it('never takes the session of another account for the one it holds, though both have one id', async () => {
    const [mine, theirs] = [{ sessionId: 'x', accountLabel: 'main' }, { sessionId: 'x', accountLabel: 'side' }];
    const shown = () => (m.h.current.row as typeof mine | null)?.accountLabel;
    const m = await mount({ rows: [...rows('a'), theirs], index: 0 });
    m.conversation.current = { target: { sessionId: 'x', project: '', accountLabel: 'main' }, place: (): null => null, hasDraft: () => false, notify: vi.fn(), close: vi.fn() };
    await m.h.run(() => m.h.current.takeConversation());
    await m.to({ index: m.moves[m.moves.length - 1] });
    expect([m.h.current.held, shown()]).toEqual([true, 'main']);
    await m.to({ rows: [theirs, ...rows('a')] });
    expect([m.h.current.held, shown()]).toEqual([true, 'main']);
    await m.to({ rows: [theirs, mine, ...rows('a')] });
    expect([m.h.current.held, shown()]).toEqual([false, 'main']);
    // Chosen, the other one is shown, and stays when the list moves.
    m.picked.current = 0;
    await m.to({ index: 0 });
    expect(shown()).toBe('side');
    m.picked.current = 0;
    await m.to({ rows: [mine, ...rows('a'), theirs] });
    expect([m.h.current.held, shown()]).toEqual([false, 'side']);
  });

  it('never shows another session, not for one render, when the list moves', async () => {
    const m = await mount({ rows: rows('a', 'b', 'c'), index: 1 });
    expect(m.h.current.row?.sessionId).toBe('b');
    const from = m.h.renders.length;
    await m.to({ rows: rows('b', 'a', 'c') }); // reordered
    await m.to({ rows: rows('a', 'c') }); // answered: gone from is:waiting
    await m.to({ rows: rows('c', 'a') }); // and a refresh after that
    expect(m.h.renders.slice(from).map((r) => r.row?.sessionId)).toEqual(
      m.h.renders.slice(from).map(() => 'b'),
    );
    expect(m.h.current.held).toBe(true);
    expect(m.moves).toEqual([0, -1]);
    // ↓ then goes to a row, and shows it.
    await m.to({ index: m.h.current.step(-1, 1) });
    expect(m.h.current).toMatchObject({ held: false, row: { sessionId: 'c' } });
  });

  it('keeps its session when the app clears the search, not when the person does', async () => {
    const m = await mount({ rows: rows('b'), index: 0, scope: 'query' });
    m.picked.current = -1; // the top result, opened with ↩
    expect(m.h.current.keepSession()).toBe(true);
    await m.to({ rows: rows('a', 'b', 'c'), scope: '' });
    expect(m.h.current.row?.sessionId).toBe('b');
    expect(m.moves).toEqual([1]);
    await m.to({ rows: rows('c', 'a', 'b') }); // and it stays its choice
    expect(m.h.current.row?.sessionId).toBe('b');
    await m.to({ rows: rows('x', 'y', 'z'), scope: 'other' });
    expect(m.h.current.row?.sessionId).toBe('z');
  });

  it('a search result nobody picked is replaced, unless a reply is being written', async () => {
    const m = await mount({ rows: rows('a'), index: 0, scope: 'q' });
    m.picked.current = -1;
    await m.to({ rows: rows('better', 'a') });
    expect(m.h.current.row?.sessionId).toBe('better');
    m.h.current.engage();
    await m.to({ rows: rows('best', 'better', 'a') });
    expect(m.h.current.row?.sessionId).toBe('better');
  });

  it('with the setting off there is no panel, no key and no selection change', async () => {
    stored.clear();
    const m = await mount({ rows: rows('a', 'b'), index: 1 });
    await m.to({ rows: rows('b', 'a') });
    expect(m.h.current).toMatchObject({ enabled: false, visible: false, row: null });
    expect(m.moves).toEqual([]);
    expect(listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(listeners.get('resize')?.size ?? 0).toBe(0);
  });

  it('⇧⌘P hides and shows it and is remembered; not over a dialog', async () => {
    const m = await mount({ rows: rows('a'), index: 0 });
    const key = () => ({
      key: 'P', metaKey: true, shiftKey: true, ctrlKey: false, altKey: false, repeat: false,
      target: body, preventDefault: vi.fn(), stopPropagation: vi.fn(),
    });
    m.blocked.current = true;
    await m.h.run(() => fire('keydown', key()));
    expect(m.h.current.visible).toBe(true);
    m.blocked.current = false;
    await m.h.run(() => fire('keydown', key()));
    expect(m.h.current.visible).toBe(false);
    expect(stored.get(PANEL_SHOWN_KEY)).toBe('0');
    await m.h.run(() => fire('keydown', key()));
    expect(m.h.current.visible).toBe(true);
  });

  describe('⇧⌘P in the ⌘O view', () => {
    const press = (repeat = false) => fire('keydown', {
      key: 'P', metaKey: true, shiftKey: true, ctrlKey: false, altKey: false, repeat,
      target: body, preventDefault: vi.fn(), stopPropagation: vi.fn(),
    });
    const place = { sessionId: 'c', atEnd: false, itemId: '40:0', above: 0.5 };
    const open = (m: Awaited<ReturnType<typeof mount>>, sessionId: string, over = {}) => {
      const view = {
        target: { sessionId, project: '/p' }, place: () => place, hasDraft: () => false,
        isCovered: () => false, notify: vi.fn(), close: vi.fn(() => { m.conversation.current = null; }), ...over,
      };
      m.conversation.current = view;
      m.blocked.current = true; // the view owns the keys
      return view;
    };
    it('leaves the key to a dialog that is open over it', async () => {
      const m = await mount({ rows: rows('a', 'b'), index: 0 });
      const view = open(m, 'b', { isCovered: () => true });
      await m.h.run(() => press());
      expect(view.close).not.toHaveBeenCalled();
      expect(m.h.current.replyRequest).toBe(0);
    });

    /** The key, then the selection it asked for, as the switcher applies it. */
    const move = async (m: Awaited<ReturnType<typeof mount>>) => {
      await m.h.run(() => press());
      if (m.moves.length) await m.to({ index: m.moves[m.moves.length - 1] });
    };

    it.each(['1', '0'])('shows the same session, with the place, when the panel was shown = %s', async (shown) => {
      stored.set(PANEL_SHOWN_KEY, shown);
      const m = await mount({ rows: rows('a', 'b', 'c'), index: 0 });
      const view = open(m, 'c');
      await move(m);
      expect(view.close).toHaveBeenCalledTimes(1);
      expect(m.h.current).toMatchObject({ visible: true, held: false, row: { sessionId: 'c' }, replyRequest: 0 });
      expect(m.h.current.placeRef.current).toEqual(place);
      expect(m.moves[0]).toBe(2);
    });

    it('goes on in the reply box when a reply was being written', async () => {
      const m = await mount({ rows: rows('a'), index: 0 });
      open(m, 'a', { hasDraft: () => true });
      await move(m);
      expect(m.h.current.replyRequest).toBeGreaterThan(0);
      expect(m.moves).toEqual([]); // it was the selected one already
    });

    it('holds a session that is not in the list', async () => {
      stored.set(PANEL_SHOWN_KEY, '0');
      const m = await mount({ rows: rows('a', 'b'), index: -1 });
      open(m, 'gone');
      await move(m);
      expect(m.h.current).toMatchObject({ visible: true, held: true, row: { sessionId: 'gone' } });
    });

    it('stays open in a narrow window and says why', async () => {
      const m = await mount({ rows: rows('a'), index: 0 });
      await m.h.run(() => { (window as any).innerWidth = 650; fire('resize'); });
      const view = open(m, 'a');
      await move(m);
      expect(view.notify).toHaveBeenCalledWith(expect.stringContaining('about 60 px wider'));
      expect(view.close).not.toHaveBeenCalled();
    });
  });

  it('a narrow window: the key says so, and the panel shows once there is room', async () => {
    stored.set(PANEL_SHOWN_KEY, '0');
    const m = await mount({ rows: rows('a'), index: 0 });
    const resize = (w: number) => m.h.run(() => { (window as any).innerWidth = w; fire('resize'); });
    await resize(650);
    await m.h.run(() => m.h.current.toggle());
    await m.h.run(() => m.h.current.toggle());
    expect(m.said).toHaveLength(2);
    await resize(1000);
    expect(m.h.current.visible).toBe(true);
  });

  it('hands ↓ to the list from an empty reply box and from the messages, not from a draft or an open question', async () => {
    const m = await mount({ rows: rows('a'), index: 0 });
    const down = (value: string | undefined, mark: string, inside: string[] = []) => ({
      key: 'ArrowDown', metaKey: false, shiftKey: false, ctrlKey: false, altKey: false,
      target: { value, matches: (s: string) => s === mark, closest: (s: string) => (['[data-session-panel]', ...inside].includes(s) ? {} : null) }, preventDefault: vi.fn(), stopPropagation: vi.fn(),
    });
    const empty = down('', '[data-reply-box]');
    const draft = down('half a reply', '[data-reply-box]');
    const messages = down(undefined, '[data-messages]');
    const ownText = down('', '[data-ask-own]', ['[data-ask-card]', '[data-ask-own]']);
    const option = down(undefined, '[data-ask-option]', ['[data-ask-card]']);
    await m.h.run(() => {
      for (const e of [empty, draft, messages, ownText, option]) fire('keydown', e);
    });
    for (const e of [empty, messages]) expect(e.preventDefault).toHaveBeenCalled();
    for (const e of [draft, ownText, option]) expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it('after another app, a letter begins a search where a question left the keys; not on an open one, after another key, or with an own answer begun', async () => {
    const m = await mount({ rows: rows('a'), index: 0 });
    const at = (...marks: string[]) => ({ matches: (s: string) => marks.includes(s), closest: (s: string) => (['[data-session-panel]', ...marks].includes(s) ? {} : null) });
    m.searchBox.current = { focus: vi.fn() };
    const option = at('[data-ask-card]');
    const messages = at('[data-messages]');
    const ownText = at('[data-ask-card]', '[data-ask-own]');
    const away = (from: object) => {
      (document as any).activeElement = from;
      fire('blur');
    };
    const press = async (target: object, key: string, held = {}) => {
      const e = { key, target, metaKey: false, shiftKey: false, ctrlKey: false, altKey: false, isComposing: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...held };
      m.searchBox.current.focus.mockClear();
      await m.h.run(() => fire('keydown', e));
      // Prevented, the letter would not be in the search box.
      expect(e.preventDefault).not.toHaveBeenCalled();
      return m.searchBox.current.focus.mock.calls.length;
    };
    // The window was never left: the key after a question was meant for it.
    expect(await press(messages, 'q')).toBe(0);
    for (const letter of ['q', 'Q', '\u5bb6']) {
      away(option);
      await press(messages, 'Shift', { shiftKey: true });
      expect(await press(messages, letter)).toBe(1);
    }
    // Meant for the question: the letters after it are, too.
    for (const key of ['1', 'Enter', ' ', 'Tab']) {
      away(option);
      expect([await press(messages, key), await press(messages, 'q')]).toEqual([0, 0]);
    }
    for (const [from, held] of [[option, {}], [ownText, {}], [messages, { metaKey: true }]] as const) {
      away(option);
      expect(await press(from, 'q', held)).toBe(0);
    }
    away(option);
    // A press in the window: from here on the keys are where the person put them.
    fire('pointerdown');
    expect(await press(messages, 'q')).toBe(0);
    // Left in the middle of an own answer, and the question ended meanwhile: the rest of the sentence is no search.
    away(ownText);
    expect(await press(messages, 'q')).toBe(0);
  });

  it('gives way in a narrow window, and comes back', async () => {
    const m = await mount({ rows: rows('a'), index: 0 });
    const resize = (w: number) => m.h.run(() => {
      (window as any).innerWidth = w;
      fire('resize');
    });
    await resize(650);
    expect(m.h.current).toMatchObject({ visible: false, tooNarrow: true });
    await resize(1000);
    expect(m.h.current).toMatchObject({ visible: true, tooNarrow: false });
  });

  it('turning the setting on shows a panel that was hidden', async () => {
    stored = new Map([[PANEL_SHOWN_KEY, '0']]);
    const m = await mount({ rows: rows('a'), index: 0 });
    stored.set(PANEL_SHOWN_KEY, '1');
    await m.h.run(() => fire(PANEL_SETTING_EVENT, { detail: true }));
    expect(m.h.current.visible).toBe(true);
  });
});

describe('replyTo: from another session to this one', () => {
  const T = '0000000t';
  const go = async (rows: Row[], index: number, target: { sessionId: string; accountLabel?: string }) => {
    const m = await mount({ rows, index });
    // The selection the hook asks for is applied in the same render, as React
    // does with two updates of one key press.
    await m.h.run(() => {
      m.h.current.replyTo({ project: '/p', ...target });
      if (m.moves.length) void m.to({ index: m.moves[m.moves.length - 1] });
    });
    return m;
  };

  it('selects its row and asks for the keys', async () => {
    const { h, moves } = await go([{ sessionId: 'a' }, { sessionId: T }], 0, { sessionId: T });
    expect(moves).toEqual([1]);
    expect(h.current.row?.sessionId).toBe(T);
    expect(h.current.replyRequest).toBeGreaterThan(0);
  });

  it('shows one that the list does not', async () => {
    const { h } = await go([{ sessionId: 'a' }], 0, { sessionId: T });
    expect(h.current.row?.sessionId).toBe(T);
    expect(h.current.held).toBe(true);
  });

  it('takes the row of the right account when two have a session with one id', async () => {
    const rows = [{ sessionId: 'a' }, { sessionId: T, accountLabel: 'side' }, { sessionId: T, accountLabel: 'main' }] as Row[];
    expect((await go(rows, 0, { sessionId: T, accountLabel: 'main' })).moves).toEqual([2]);
    expect((await go(rows, 1, { sessionId: T, accountLabel: 'main' })).moves).toEqual([2]);
    expect((await go(rows, 2, { sessionId: T, accountLabel: 'main' })).moves).toEqual([]);
  });
});
