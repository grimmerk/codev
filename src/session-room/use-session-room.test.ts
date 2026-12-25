import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '../test-utils/render-hook';
import type { WaitingAnswer, WaitingItem } from '../waiting-view/waiting-view';
import { readRoomSetting, ROOM_GAP_MS, ROOM_SETTING_EVENT, ROOM_SETTING_KEY, ROW_GAP_MS, useSessionRoom } from './use-session-room';

const question: WaitingItem = {
  kind: 'question', text: 'Shall I?', context: '', since: '2026-12-25T10:00:00.000Z', putAway: false,
  session: { sessionId: 'a', title: '', account: 'main', projectPath: '/work/acme-shop' },
};
const page = { hidden: false, focus: true };
const stored: Record<string, string> = {};
let listeners: Record<string, ((e: unknown) => void)[]>;

const setup = async (setting?: string) => {
  if (setting) stored[ROOM_SETTING_KEY] = setting;
  const looks: number[] = [];
  let answer: () => Promise<WaitingAnswer> = async () => ({ ok: true, items: [question], warnings: [] });
  const api = {
    scan: () => {
      looks.push(Date.now());
      return answer();
    },
    setAway: vi.fn(async () => undefined),
  };
  const facts = { onSessionsTab: true, changeKey: '', stops: [] as string[], covered: false, otherScopes: ['pinned false'] };
  const h = await renderHook((f: typeof facts) => useSessionRoom(api, f), facts);
  return {
    h, api, looks,
    set: (over: Partial<typeof facts>) => h.rerender(Object.assign(facts, over)),
    wait: (ms: number) => h.run(() => vi.advanceTimersByTimeAsync(ms)),
    fail: (on: boolean) => {
      answer = on ? async () => ({ ok: false, message: 'no answer' }) : async () => ({ ok: true, items: [question], warnings: [] });
    },
  };
};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-25T10:05:00Z') });
  listeners = {};
  Object.assign(page, { hidden: false, focus: true });
  vi.stubGlobal('window', {
    localStorage: { getItem: (k: string) => stored[k] ?? null },
    addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] ??= []).push(f),
    removeEventListener: () => undefined,
  });
  vi.stubGlobal('document', { get hidden() { return page.hidden; }, hasFocus: () => page.focus });
});
afterEach(() => {
  for (const k of Object.keys(stored)) delete stored[k];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the setting', () => {
  it('is off unless it is one of the words this version writes', () => {
    const read = (v?: string) => {
      if (v === undefined) delete stored[ROOM_SETTING_KEY];
      else stored[ROOM_SETTING_KEY] = v;
      return readRoomSetting();
    };
    expect([undefined, 'off', 'on', 'row', 'true', ''].map(read)).toEqual(['off', 'off', 'on', 'row', 'off', 'off']);
  });
});

describe('useSessionRoom', () => {
  it('off, or the chip alone: nothing is looked at until the room is opened', async () => {
    for (const setting of ['off', 'on']) {
      const { h, looks, set, wait } = await setup(setting);
      await set({ stops: ['a idle 1'] });
      await wait(120_000);
      expect(looks).toHaveLength(0);
      expect(h.current).toMatchObject({ active: false, row: false, showChip: setting === 'on' });
      await h.run(() => h.current.show());
      await wait(100);
      expect(looks).toHaveLength(1);
      expect(h.current).toMatchObject({ active: true, row: false, items: [question] });
    }
  });

  it('the row looks at once, then after a stop: 20 seconds apart in front, a minute behind', async () => {
    const { h, looks, set, wait } = await setup('row');
    await wait(100);
    expect(h.current).toMatchObject({ row: true, active: false });
    expect(looks).toHaveLength(1);
    await wait(300_000);
    expect(looks).toHaveLength(1); // nobody stopped
    await set({ stops: ['a idle 1'] });
    await wait(3000);
    expect(looks).toHaveLength(2);
    const gapAfter = async (stops: string[]) => {
      const before = looks[looks.length - 1];
      await set({ stops });
      await wait(90_000);
      return looks[looks.length - 1] - before;
    };
    expect(await gapAfter(['a idle 2'])).toBeLessThan(ROOM_GAP_MS + 1000);
    page.focus = false;
    await set({ stops: ['a idle 3'] });
    await wait(3000); // the last look was long ago: this one comes at once
    expect(Date.now() - looks[looks.length - 1]).toBeLessThan(3000);
    const behind = await gapAfter(['a idle 4']);
    expect(behind).toBeGreaterThanOrEqual(ROW_GAP_MS - 1000);
  });

  it('opened from the row it looks at once, also after a look that failed', async () => {
    const { h, looks, wait, fail } = await setup('row');
    fail(true);
    await wait(100);
    expect(h.current.error).toBe('no answer');
    fail(false);
    await h.run(() => h.current.show());
    await wait(100);
    expect(looks).toHaveLength(2);
    expect(h.current).toMatchObject({ active: true, row: false, error: null });
    await h.run(() => h.current.leave());
    expect(h.current).toMatchObject({ active: false, row: true });
  });

  it('under the conversation it does not look; what stopped meanwhile is one look afterwards', async () => {
    const { h, looks, set, wait } = await setup('on');
    await h.run(() => h.current.show());
    await wait(30_000);
    expect(looks).toHaveLength(1);
    await set({ covered: true });
    await set({ stops: ['a idle 1'] });
    await set({ stops: ['a idle 1', 'b idle 2'] });
    await wait(60_000);
    expect(looks).toHaveLength(1);
    await set({ covered: false });
    await wait(60_000);
    expect(looks).toHaveLength(2);
  });

  it('a question put away in the list is put away here, and not saved twice', async () => {
    const { h, api, wait } = await setup('row');
    await wait(100);
    await h.run(() => h.current.markAway(question, true));
    expect(h.current.items[0].putAway).toBe(true);
    await h.run(() => h.current.markAway(question, false));
    expect(h.current.items[0].putAway).toBe(false);
    expect(api.setAway).not.toHaveBeenCalled();
  });

  it('Settings turns the row on and off at once; another scope closes the room', async () => {
    const { h, set, wait } = await setup();
    await h.run(() => listeners[ROOM_SETTING_EVENT].forEach((f) => f({ detail: 'row' })));
    expect(h.current).toMatchObject({ row: true, showChip: true });
    await h.run(() => h.current.show());
    await set({ otherScopes: ['pinned true'] });
    expect(h.current).toMatchObject({ active: false, row: true });
    await h.run(() => listeners[ROOM_SETTING_EVENT].forEach((f) => f({ detail: 'off' })));
    await wait(100);
    expect(h.current).toMatchObject({ row: false, showChip: false });
  });
});
