import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { PANEL_SETTING_EVENT, PANEL_SETTING_KEY, PANEL_SHOWN_KEY } from './panel-layout';
import { useSessionPanel } from './use-session-panel';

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
  const picked = { current: first.index };
  const blocked = { current: false };
  const moves: number[] = [];
  let props = { scope: '', ...first };
  const h = await renderHook((p: typeof props) => useSessionPanel<Row>({
    onSessionsTab: true,
    rows: p.rows,
    selectedIndex: p.index,
    setSelectedIndex: (i) => moves.push(i),
    pickedIndexRef: picked,
    scope: p.scope,
    keysBlocked: () => blocked.current,
    searchBoxRef: { current: null },
  }), props);
  return {
    h,
    picked,
    blocked,
    moves,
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

describe('useSessionPanel', () => {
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

  it('hands ↓ to the list from an empty reply box, and leaves a draft alone', async () => {
    const m = await mount({ rows: rows('a'), index: 0 });
    const down = (value: string) => ({
      key: 'ArrowDown', metaKey: false, shiftKey: false, ctrlKey: false, altKey: false,
      target: { value, closest: () => ({}) }, preventDefault: vi.fn(), stopPropagation: vi.fn(),
    });
    const empty = down('');
    const draft = down('half a reply');
    await m.h.run(() => {
      fire('keydown', empty);
      fire('keydown', draft);
    });
    expect(empty.preventDefault).toHaveBeenCalled();
    expect(draft.preventDefault).not.toHaveBeenCalled();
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
