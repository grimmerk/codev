import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import { useWhoRuns } from './use-who-runs';

const page = { hidden: false };
let told: (() => void)[] = [];
beforeEach(() => {
  page.hidden = false;
  told = [];
  vi.stubGlobal('window', {});
  vi.stubGlobal('document', { get hidden() { return page.hidden; }, addEventListener: (_t: string, f: () => void) => told.push(f), removeEventListener: () => undefined });
});
afterEach(() => void vi.unstubAllGlobals());

const setup = async () => {
  const read = vi.fn();
  const facts = { on: false, covered: false, key: '0 a' };
  const h = await renderHook((f: typeof facts) => useWhoRuns(read, f), facts);
  return {
    read,
    set: (over: Partial<typeof facts>) => h.rerender(Object.assign(facts, over)),
    hide: (hidden: boolean) => h.run(async () => { page.hidden = hidden; told.forEach((f) => f()); }),
  };
};

describe('useWhoRuns', () => {
  it('reads when the room opens, after a look, and when somebody comes or goes', async () => {
    const { read, set } = await setup();
    await set({ key: '0 a b' });
    expect(read).toHaveBeenCalledTimes(0);
    await set({ on: true });
    expect(read).toHaveBeenCalledTimes(1);
    await set({ key: '1 a b' });
    await set({ key: '1 a b c' });
    expect(read).toHaveBeenCalledTimes(3);
    await set({});
    expect(read).toHaveBeenCalledTimes(3);
  });
  it('opened again it reads again, also when nothing has changed', async () => {
    const { read, set } = await setup();
    await set({ on: true });
    await set({ on: false });
    await set({ on: true });
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('under the conversation or the palette nothing starts, and once it is seen again one read is enough', async () => {
    const { read, set } = await setup();
    await set({ on: true });
    await set({ covered: true });
    await set({ key: '0 a b' });
    await set({ key: '1 a b c' });
    expect(read).toHaveBeenCalledTimes(1);
    await set({ covered: false });
    expect(read).toHaveBeenCalledTimes(2);
    // Covered and seen again without a change: nothing to read.
    await set({ covered: true });
    await set({ covered: false });
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('the same in a hidden window', async () => {
    const { read, set, hide } = await setup();
    await set({ on: true });
    await hide(true);
    await set({ key: '2 a' });
    expect(read).toHaveBeenCalledTimes(1);
    await hide(false);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
