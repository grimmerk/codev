import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { useWaitingReanchor } from './use-row-selection';

describe('useWaitingReanchor', () => {
  beforeEach(() => void vi.stubGlobal('window', {}));
  afterEach(() => void vi.unstubAllGlobals());

  /** `work:a` is a row of "Waiting for you" of that account. */
  const row = (r: string) => (r.includes(':') ? { sessionId: r.split(':')[1], accountLabel: r.split(':')[0], __waiting: {} } : { sessionId: r });
  const mount = async (rows: string[], index: number) => {
    const m = await mountRows(rows.map(row), index);
    return { ...m, set: (next: string[], at?: number) => m.set(next.map(row), at) };
  };
  const mountRows = async (rows: any[], index: number) => {
    const keyboardIndexRef = { current: index };
    const stepOnRef = { current: false };
    const moves: number[] = [];
    let props = { rows, index };
    const h = await renderHook(
      (p: typeof props) =>
        useWaitingReanchor({
          suppressHoverSelection: () => undefined,
          displayedSessions: p.rows,
          selectedSessionIndex: p.index,
          keyboardIndexRef,
          setSelectedSessionIndex: (i) => moves.push(i as number),
          waitingKey: JSON.stringify(p.rows),
          stepOnRef,
        }),
      props,
    );
    const set = async (next: any[], at = props.index) => {
      props = { rows: next, index: at };
      await h.rerender(props);
    };
    return { set, moves, keyboardIndexRef, stepOnRef };
  };

  it('follows its session when rows come in above it', async () => {
    const m = await mount(['a', 'b'], 0);
    await m.set(['new', 'a', 'b']);
    expect(m.moves).toEqual([1]);
    expect(m.keyboardIndexRef.current).toBe(1);
  });

  it('a selection set together with the new rows is a choice, and stays', async () => {
    const m = await mount(['a', 'b'], 1);
    await m.set(['b', 'a'], -1);
    expect(m.moves).toEqual([]);
  });

  it('its session left: the next row is not picked, unless it was put away', async () => {
    const m = await mount(['a', 'b'], 0);
    await m.set(['b']);
    expect(m.keyboardIndexRef.current).toBe(-1);
    const n = await mount(['a', 'b'], 0);
    n.stepOnRef.current = true;
    await n.set(['b']);
    expect([n.keyboardIndexRef.current, n.stepOnRef.current]).toEqual([0, false]);
    // The last one: there is no next row.
    const o = await mount(['a'], 0);
    o.stepOnRef.current = true;
    await o.set([]);
    expect(o.keyboardIndexRef.current).toBe(-1);
  });

  it('a put-away that moved no row leaves no permission behind', async () => {
    const m = await mount(['b', 'a', 'c'], 1);
    m.stepOnRef.current = true;
    await m.set(['b', 'a', 'c']);
    await m.set(['b', 'c']); // later, and for another reason
    expect(m.keyboardIndexRef.current).toBe(-1);
  });

  it('a second process of one session is a row of its own', async () => {
    const first = { sessionId: 'a' };
    const second = { sessionId: 'a', __liveExtra: true, __live: { pid: 7 } };
    const m = await mountRows([first, second], 0);
    await m.set([second, first]);
    expect(m.moves).toEqual([1]);
    const n = await mountRows([first, second], 1);
    await n.set([second, first]);
    expect(n.moves).toEqual([0]);
  });

  it('two accounts with one session id are two rows', async () => {
    const m = await mount(['main:a', 'work:a'], 0);
    await m.set(['new', 'main:a', 'work:a']);
    expect(m.moves).toEqual([1]);
  });
});
