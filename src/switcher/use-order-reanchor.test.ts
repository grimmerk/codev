import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ListViewSession } from '../session-list-view';
import { renderHook } from '../test-utils/render-hook';
import { rowOf, useOrderReanchor } from './use-order-reanchor';

const row = (sessionId: string, over: object = {}) => ({ sessionId, ...over }) as ListViewSession;

beforeEach(() => void vi.stubGlobal('window', {}));
afterEach(() => void vi.unstubAllGlobals());

const mount = async (ids: string[]) => {
  const pickedIndexRef = { current: -1 };
  const stepOnRef = { current: false };
  const suppress = vi.fn();
  let props = { ids, index: -1, scope: '' };
  const moves: number[] = [];
  const h = await renderHook(
    (p: typeof props) =>
      useOrderReanchor({
        rows: p.ids.map((i) => row(i)),
        selectedIndex: p.index,
        setSelectedIndex: (i) => void moves.push(i as number),
        pickedIndexRef,
        scope: p.scope,
        suppressHoverSelection: suppress,
        stepOnRef,
      }),
    props,
  );
  const set = async (over: Partial<typeof props>) => {
    props = { ...props, ...over };
    await h.rerender(props);
    // As the switcher does: a move is the next render's index.
    if (moves.length && props.index !== moves[moves.length - 1] && over.index === undefined) {
      props = { ...props, index: moves[moves.length - 1] };
      await h.rerender(props);
    }
  };
  return {
    set,
    /** As ↑ ↓ do it. */
    pick: async (index: number) => {
      pickedIndexRef.current = index;
      await set({ index });
    },
    on: () => props.ids[props.index],
    moves,
    suppress,
    pickedIndexRef,
    stepOnRef,
  };
};

describe('useOrderReanchor', () => {
  it('↩ and r stay with the picked session, wherever the others go', async () => {
    const m = await mount(['a', 'b', 'c', 'd']);
    await m.pick(1);
    await m.set({ ids: ['d', 'a', 'b', 'c'] });
    expect([m.on(), m.pickedIndexRef.current]).toEqual(['b', 2]);
    await m.set({ ids: ['b', 'd', 'a', 'c'] });
    expect([m.on(), m.pickedIndexRef.current]).toEqual(['b', 0]);
    await m.set({ ids: ['new', 'b', 'd', 'a', 'c'] });
    expect(m.on()).toBe('b');
    expect(m.suppress).toHaveBeenCalledTimes(3); // no hover from the rows that moved under the pointer
  });

  it('a selection nobody picked is a place: the first row stays the first row', async () => {
    const m = await mount(['a', 'b']);
    await m.set({ index: 0 });
    await m.set({ ids: ['new', 'a', 'b'] });
    expect(m.moves).toEqual([]);
  });

  it('typing a search chooses its best match, also when row 0 was picked before, and when more is found later', async () => {
    const m = await mount(['a', 'b', 'c']);
    await m.pick(0);
    await m.set({ ids: ['c', 'a'], index: 0, scope: 'x' });
    await m.set({ ids: ['b', 'c', 'a'] });
    expect(m.moves).toEqual([]);
  });

  it('a row picked in the results is kept when more is found', async () => {
    const m = await mount(['a', 'b', 'c']);
    await m.set({ ids: ['c', 'a'], index: 0, scope: 'x' });
    await m.pick(1);
    await m.set({ ids: ['b', 'c', 'a'] });
    expect(m.on()).toBe('a');
  });

  it('another scope begins anew', async () => {
    const m = await mount(['a', 'b', 'c']);
    await m.pick(0);
    await m.set({ ids: ['c', 'b', 'a'], scope: 'live' });
    expect(m.moves).toEqual([]);
  });

  it('its session left the list: the one in its place was not picked, so `r` does not reply to it', async () => {
    const m = await mount(['a', 'b', 'c']);
    await m.pick(1);
    await m.set({ ids: ['a', 'c'] });
    expect([m.moves, m.pickedIndexRef.current]).toEqual([[], -1]);
  });

  it('unless it was put away on purpose: then `d` goes on with the next one, while there is one', async () => {
    const m = await mount(['a', 'b', 'c']);
    await m.pick(1);
    m.stepOnRef.current = true;
    await m.set({ ids: ['a', 'c'] });
    expect(m.pickedIndexRef.current).toBe(1);
    await m.set({ ids: ['a'] });
    expect(m.pickedIndexRef.current).toBe(-1);
  });

  it('two rows with one session id: the one of that account and process, or none', () => {
    const rows = [row('s', { accountLabel: 'main' }), row('x'), row('s', { accountLabel: 'work' }), row('s', { accountLabel: 'work', __live: { pid: 7 } })];
    expect(rowOf(rows, { sessionId: 's', account: 'work', pid: undefined })).toBe(2);
    expect(rowOf(rows, { sessionId: 's', account: 'work', pid: 7 })).toBe(3);
    expect(rowOf(rows, { sessionId: 's', account: 'other', pid: undefined })).toBe(-1);
    // Known by its process only until the list is read: the same row afterwards.
    expect(rowOf([row('y'), row('z')], { sessionId: 'z', account: '', pid: 4 })).toBe(1);
  });
});
