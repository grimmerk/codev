import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { useWaitingReanchor } from './use-row-selection';

describe('useWaitingReanchor', () => {
  beforeEach(() => void vi.stubGlobal('window', {}));
  afterEach(() => void vi.unstubAllGlobals());

  const mount = async (rows: string[], index: number) => {
    const keyboardIndexRef = { current: index };
    const stepOnRef = { current: false };
    const moves: number[] = [];
    let props = { rows, index };
    const h = await renderHook(
      (p: typeof props) =>
        useWaitingReanchor({
          suppressHoverSelection: () => undefined,
          displayedSessions: p.rows.map((sessionId) => ({ sessionId })),
          selectedSessionIndex: p.index,
          keyboardIndexRef,
          setSelectedSessionIndex: (i) => moves.push(i as number),
          waitingKey: p.rows.join(','),
          stepOnRef,
        }),
      props,
    );
    const set = async (next: string[], at = props.index) => {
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
  });
});
