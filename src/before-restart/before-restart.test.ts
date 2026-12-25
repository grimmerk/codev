import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoLists, withAutoBackup } from '../session-auto-backup';
import type { SessionList } from '../session-lists';
import { renderHook } from '../test-utils/render-hook';
import { listBeforeRestart, notOpenYet, OFFER_MS } from './before-restart';
import { useBeforeRestart } from './use-before-restart';

const BOOT = Date.parse('2026-12-25T01:00:00Z');
const MIN = 60_000;
const NOW = BOOT + 5 * MIN;
const members = (n: number, prefix = 's') => Array.from({ length: n }, (_, k) => ({ sessionId: `${prefix}${k}`, project: '/p', projectName: 'p', pinned: false, lastTimestamp: 1 }));
/** `minutes` before (or, negative, after) the restart. */
const list = (id: string, minutes: number, n: number, over: Partial<SessionList> = {}): SessionList => ({
  id, name: id, kind: 'auto', createdAt: new Date(BOOT - minutes * MIN).toISOString(), members: members(n), ...over,
});
const offered = (lists: SessionList[], now = NOW, boot = BOOT) => listBeforeRestart(lists, boot, now)?.id ?? null;

describe('listBeforeRestart', () => {
  it('is the last backup from before the restart, whatever was written after it', () => {
    expect(offered([list('after', -3, 2), list('last', 40, 9), list('older', 300, 12)])).toBe('last');
  });
  it('is not the thin one that was written while the Mac shut down', () => {
    expect(offered([list('closing', 1, 3), list('full', 6, 11), list('older', 90, 14)])).toBe('full');
  });
  it('an old backup counts too when the set did not change since: a Mac can be off for days', () => {
    expect(offered([list('friday', 3 * 24 * 60, 8)])).toBe('friday');
  });
  it('offers nothing a day later, without a restart, or from a list of the user', () => {
    const lists = [list('last', 40, 9)];
    expect(offered(lists, BOOT + OFFER_MS + 1)).toBeNull();
    expect(offered(lists, NOW, 0)).toBeNull();
    expect(offered([list('mine', 40, 9, { kind: undefined })])).toBeNull();
    expect(offered([list('after', -3, 2)])).toBeNull();
  });
});

describe('the backup that is offered', () => {
  it('does not rotate out while its sessions are opened one after another', () => {
    let store: AutoLists = { version: 1, lists: [list('before', 40, 9)] };
    for (let n = 1; n <= 15; n++) {
      const next = list(`new${n}`, -n, n);
      store = withAutoBackup(store, next, 10, listBeforeRestart(store.lists, BOOT, NOW)?.id).lists;
    }
    expect(store.lists.map((l) => l.id)).toEqual([...Array.from({ length: 10 }, (_, k) => `new${15 - k}`), 'before']);
    // Later it goes like any other.
    store = withAutoBackup(store, list('new16', -16, 16), 10, listBeforeRestart(store.lists, BOOT, BOOT + 2 * OFFER_MS)?.id).lists;
    expect(store.lists).toHaveLength(10);
    expect(store.lists.some((l) => l.id === 'before')).toBe(false);
  });
});

describe('notOpenYet', () => {
  it('leaves out what runs and what cannot be resumed', () => {
    expect(notOpenYet(list('a', 1, 4), new Set(['s0']), { s2: true }).map((m) => m.sessionId)).toEqual(['s1', 's3']);
  });
});

describe('useBeforeRestart', () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    vi.useFakeTimers({ now: NOW });
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mount = async (boot = BOOT, running: Set<string> | null = new Set(['s0'])) => {
    const props = { lists: [list('last', 40, 3)], running, expired: {} as Record<string, true> };
    const h = await renderHook((p: typeof props) => useBeforeRestart(async () => boot, p), props);
    return { h, set: (over: Partial<typeof props>) => h.rerender({ ...props, ...over }) };
  };

  it('offers what is not open yet, and is gone when everything runs again', async () => {
    const { h, set } = await mount();
    expect(h.current.offer?.missing.map((m) => m.sessionId)).toEqual(['s1', 's2']);
    await set({ running: new Set(['s0', 's1', 's2']) });
    expect(h.current.offer).toBeNull();
  });
  it('says nothing before it has looked at what runs', async () => {
    expect((await mount(BOOT, null)).h.current.offer).toBeNull();
  });
  it('stays away for this restart once put away, also when CodeV starts again; not for the next one', async () => {
    const { h } = await mount();
    await h.run(() => h.current.dismiss());
    expect(h.current.offer).toBeNull();
    expect((await mount(BOOT + 3000)).h.current.offer).toBeNull(); // the same start, measured again
    vi.setSystemTime(NOW + 60 * MIN);
    expect((await mount(BOOT + 60 * MIN)).h.current.offer).not.toBeNull();
  });
});
