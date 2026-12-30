import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoLists, withAutoBackup } from '../session-auto-backup';
import type { SessionList } from '../session-lists';
import { textOf } from '../switcher/test-elements';
import { renderHook } from '../test-utils/render-hook';
import { listBeforeRestart, notOpenYet, OFFER_MS, parseStarts, Restart, Start } from './before-restart';
import { BeforeRestartNotice } from './BeforeRestartNotice';
import { BACKUP_SETTING_EVENT, OFFERED_KEY, useBeforeRestart } from './use-before-restart';

const MIN = 60_000;
const HOUR = 60 * MIN;
const BOOT = new Date(2026, 11, 25, 9, 12).getTime();
const SHUTDOWN = BOOT - 2 * MIN;
const NOW = BOOT + 5 * MIN;
const RESTART: Restart = { bootAt: BOOT, starts: [{ at: BOOT, shutdownAt: SHUTDOWN }] };
const members = (n: number, prefix = 's') => Array.from({ length: n }, (_, k) => ({ sessionId: `${prefix}${k}`, project: '/p', projectName: 'p', pinned: false, lastTimestamp: 1 }));
/** `minutes` before (or, negative, after) the start of the Mac. */
const list = (id: string, minutes: number, n: number, over: Partial<SessionList> = {}): SessionList => ({
  id, name: id, kind: 'auto', createdAt: new Date(BOOT - minutes * MIN).toISOString(), members: members(n), ...over,
});
const offered = (lists: SessionList[], restart: { bootAt?: number; shutdownAt?: number | null; more?: Start[] } = {}, now = NOW) =>
  listBeforeRestart(lists, { bootAt: restart.bootAt ?? BOOT, starts: [{ at: BOOT, shutdownAt: restart.shutdownAt === undefined ? SHUTDOWN : restart.shutdownAt }, ...(restart.more ?? [])] }, now)?.id ?? null;

describe('parseStarts', () => {
  const line = (what: string, when: string) => `${`${what} time`.padEnd(43)}${when}\n`;
  it('reads each start with the shutdown before it, and none after a crash', () => {
    const out = [
      line('reboot', 'Sat Dec 19 2026 16:52'), line('shutdown', 'Sat Dec 19 2026 16:50'),
      line('reboot', 'Fri Dec 11 2026 21:37'),
      line('reboot', 'Sat Dec  5 2026 07:05'), line('shutdown', 'Sat Dec  5 2026 07:04'), '\nwtmp begins …\n',
    ].join('');
    expect(parseStarts(out)).toEqual([
      { at: new Date(2026, 11, 19, 16, 52).getTime(), shutdownAt: new Date(2026, 11, 19, 16, 50).getTime() },
      { at: new Date(2026, 11, 11, 21, 37).getTime(), shutdownAt: null },
      { at: new Date(2026, 11, 5, 7, 5).getTime(), shutdownAt: new Date(2026, 11, 5, 7, 4).getTime() },
    ]);
    expect(parseStarts('')).toEqual([]);
  });
});

describe('listBeforeRestart', () => {
  it('is the last backup from before the restart, whatever was written after it', () => {
    expect(offered([list('after', -3, 2), list('last', 40, 9), list('older', 300, 12)])).toBe('last');
  });
  it('is not the thin one that was written while windows were closed for the shutdown', () => {
    expect(offered([list('closing', 3, 3), list('full', 6, 11), list('older', 90, 8)])).toBe('full');
    // The full one is as old as the last change of the set: hours, mostly.
    expect(offered([list('closing', 3, 3), list('full', 240, 11), list('older', 300, 14)])).toBe('full');
  });
  it('is the last one when the set was that small for longer than the closing takes', () => {
    expect(offered([list('evening', 60, 3), list('day', 240, 11)])).toBe('evening');
    // The Mac was off all night: the time of the shutdown counts, not that of the start.
    expect(offered([list('evening', 700, 3), list('day', 900, 11)], { shutdownAt: BOOT - 695 * MIN })).toBe('day');
    expect(offered([list('evening', 720, 3), list('day', 900, 11)], { shutdownAt: BOOT - 695 * MIN })).toBe('evening');
  });
  it('is the last one after a crash: nothing was closed one by one', () => {
    expect(offered([list('last', 3, 3), list('full', 6, 11)], { shutdownAt: null })).toBe('last');
  });
  it('is the fullest around the last one when nobody can say whether there was a shutdown', () => {
    const lists = [list('closing', 3, 3), list('full', 6, 11), list('older', 90, 8)];
    const unknown = (starts: Start[]) => listBeforeRestart(lists, { bootAt: BOOT, starts }, NOW)?.id;
    expect(unknown([])).toBe('full');
    // An answer without this start in it is none.
    expect(unknown([{ at: BOOT - 9000 * MIN, shutdownAt: null }])).toBe('full');
  });
  it('restarted twice in a row, it goes by the restart that closed them', () => {
    const lists = [list('closing', 20, 3), list('full', 240, 11)];
    const more = [{ at: BOOT - 15 * MIN, shutdownAt: BOOT - 17 * MIN }, { at: BOOT - 9000 * MIN, shutdownAt: BOOT - 9001 * MIN }];
    expect(offered(lists, { more })).toBe('full');
    // Something was opened in between: the last restart counts.
    expect(offered([list('between', 13, 2), ...lists], { more, shutdownAt: BOOT - 2 * MIN })).toBe('between');
  });
  it('offers nothing a day later, without a restart, from a list of the user, or from weeks ago', () => {
    const lists = [list('last', 40, 9)];
    expect(offered(lists, {}, BOOT + OFFER_MS + 1)).toBeNull();
    expect(offered(lists, { bootAt: 0 })).toBeNull();
    expect(offered([list('mine', 40, 9, { kind: undefined })])).toBeNull();
    expect(offered([list('after', -3, 2)])).toBeNull();
    expect(offered([list('old', 8 * 24 * 60, 9)])).toBeNull();
    expect(offered([list('friday', 3 * 24 * 60, 9)])).toBe('friday');
  });
});

describe('the backup that is offered', () => {
  it('does not rotate out while its sessions are opened one after another, the full one behind a thin one either', () => {
    let store: AutoLists = { version: 1, lists: [list('closing', 3, 2), list('before', 240, 9)] };
    for (let n = 1; n <= 15; n++) {
      store = withAutoBackup(store, list(`new${n}`, -n, n), 10, listBeforeRestart(store.lists, RESTART, NOW)?.id).lists;
    }
    expect(store.lists.map((l) => l.id)).toEqual([...Array.from({ length: 10 }, (_, k) => `new${15 - k}`), 'before']);
    // Later it goes like any other.
    store = withAutoBackup(store, list('new16', -16, 16), 10, listBeforeRestart(store.lists, RESTART, BOOT + 2 * OFFER_MS)?.id).lists;
    expect(store.lists).toHaveLength(10);
    expect(store.lists.some((l) => l.id === 'before')).toBe(false);
  });
});

describe('notOpenYet', () => {
  it('leaves out what ran since and what cannot be resumed', () => {
    expect(notOpenYet(list('a', 1, 4), new Set(['s0']), { s2: true }).map((m) => m.sessionId)).toEqual(['s1', 's3']);
  });
});

describe('useBeforeRestart', () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    vi.useFakeTimers({ now: NOW });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) } }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mount = async (over: { restart?: Restart | null; running?: Set<string> | null; lists?: SessionList[]; used?: Record<string, number> } = {}) => {
    let props = { lists: over.lists ?? [list('last', 40, 3), list('older', 90, 5)], running: over.running === undefined ? new Set(['s0']) : over.running, expired: {} as Record<string, true>, usedAt: (id: string) => over.used?.[id] ?? 0, shownKey: 0 };
    const h = await renderHook((p: typeof props) => useBeforeRestart(async () => (over.restart === undefined ? RESTART : over.restart), p), props);
    const set = async (next: Partial<typeof props>) => {
      props = { ...props, ...next };
      await h.rerender(props);
    };
    return { h, set, missing: () => h.current.offer?.missing.map((m) => m.sessionId) ?? null };
  };

  it('offers what did not run since', async () => {
    const { missing, set } = await mount();
    expect(missing()).toEqual(['s1', 's2']);
    await set({ running: new Set(['s0', 's1']) });
    expect(missing()).toEqual(['s2']);
  });
  it('a session that ran and was closed again is not missing, also after a new start of CodeV', async () => {
    const { missing, set } = await mount();
    await set({ running: new Set(['s0', 's1']) });
    await set({ running: new Set() });
    expect(missing()).toEqual(['s2']);
    expect((await mount({ running: new Set() })).missing()).toEqual(['s2']);
  });
  it('a session that was used since is not missing, also when it ran while nobody looked', async () => {
    expect((await mount({ used: { s1: BOOT + MIN, s2: BOOT - MIN } })).missing()).toEqual(['s2']);
  });
  it('goes when the backups were turned off meanwhile', async () => {
    const now: Parameters<typeof mount>[0] = {};
    const { h, missing, set } = await mount(now);
    now.restart = null;
    await set({ shownKey: 1 });
    expect(missing()).toBeNull();
    // In Settings, over the list: at once.
    now.restart = undefined;
    await h.run(() => window.dispatchEvent(new Event(BACKUP_SETTING_EVENT)));
    expect(missing()).not.toBeNull();
  });
  it('is over when nothing is left, and does not come back', async () => {
    const { missing, set } = await mount();
    await set({ running: new Set(['s0', 's1', 's2']) });
    expect(missing()).toBeNull();
    await set({ running: new Set() });
    expect(missing()).toBeNull();
    expect((await mount({ running: new Set() })).missing()).toBeNull();
  });
  it('what was asked to open is not offered again while it starts', async () => {
    const { h, missing, set } = await mount();
    await h.run(() => h.current.markOpened(['s1', 's2']));
    expect(missing()).toBeNull();
    await set({ running: new Set(['s0']) });
    expect(missing()).toBeNull();
  });
  it('never offers another backup in its place: kept, it is still the one; deleted, there is none', async () => {
    const { missing, set } = await mount();
    await set({ lists: [list('last', 40, 3, { kind: undefined }), list('older', 90, 5)] });
    expect(missing()).toEqual(['s1', 's2']);
    await set({ lists: [list('older', 90, 5)] });
    expect(missing()).toBeNull();
  });
  it('says nothing before it has looked at what runs, or with the backups off', async () => {
    expect((await mount({ running: null })).missing()).toBeNull();
    expect((await mount({ restart: null })).missing()).toBeNull();
    expect(stored.has(OFFERED_KEY)).toBe(false);
  });
  it('stays away for this restart once put away, also when CodeV starts again; not for the next one', async () => {
    const { h, missing } = await mount();
    await h.run(() => h.current.dismiss());
    expect(missing()).toBeNull();
    // The same start, measured again.
    expect((await mount({ restart: { ...RESTART, bootAt: BOOT + 3000 } })).missing()).toBeNull();
    const next = BOOT + 3 * HOUR;
    vi.setSystemTime(next + MIN);
    expect((await mount({ restart: { bootAt: next, starts: [{ at: next, shutdownAt: next - MIN }] } })).missing()).not.toBeNull();
    // The next one can be minutes away.
    vi.setSystemTime(next + 4 * MIN);
    expect((await mount({ restart: { bootAt: next + 3 * MIN, starts: [] } })).missing()).not.toBeNull();
  });
  it('is over after a day', async () => {
    await mount();
    vi.setSystemTime(BOOT + OFFER_MS + 1);
    expect((await mount()).missing()).toBeNull();
  });
});

describe('the line', () => {
  it('says of which backup it is, with the day when it was another one', () => {
    const offer = { list: list('l', 15 * 60, 11), missing: members(8), bootAt: BOOT };
    const text = textOf(BeforeRestartNotice({ offer, reopen: () => undefined, look: () => undefined, dismiss: () => undefined, now: NOW }));
    expect(text).toContain('11 sessions were running at the backup of 12-24 18:12, before this Mac restarted (09:12); 8 not opened since');
  });
});
