import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSessionListView, ListViewSession } from '../session-list-view';
import { renderHook } from '../test-utils/render-hook';
import { isAway, readAway, readWaiting, runWaitingCli, setAway } from '../waiting-service';
import { MIN_GAP_MS, SETTLE_MS, useWaitingView, waitingEmptyMessage, WaitingApi } from './use-waiting-view';
import { askOf, composeWaiting, itemKey, itemMatches, kindLabel, limitKey, WaitingFolds, WaitingItem, waitingRows } from './waiting-view';

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const HOUR = 3_600_000;
const item = (id: string, hoursAgo: number | null, over: Partial<WaitingItem> = {}): WaitingItem => ({
  kind: 'question',
  session: { sessionId: id, title: `t-${id}`, account: 'main', projectPath: '/w/acme' },
  text: `Shall I? ${id}`, context: '', putAway: false, detail: {},
  since: hoursAgo === null ? null : new Date(NOW - hoursAgo * HOUR).toISOString(), ...over,
});
const folds = (over: Partial<WaitingFolds> = {}): WaitingFolds => ({ old: false, away: false, limits: new Set(), ...over });
const ids = (l: { session: { sessionId: string } }[]) => l.map((i) => i.session.sessionId);

describe('composeWaiting', () => {
  const limit = (id: string, h: number, account: string) =>
    item(id, h, { kind: 'usage-limit', text: `limit ${id}`, session: { ...item(id, h).session, account } });
  const all = [
    item('old', 60), item('b', 5), item('unsure', 1, { kind: 'unsure' }), item('a', 2), item('away', 1, { putAway: true }),
    item('notime', null), limit('l1', 3, 'work'), limit('l2', 1, 'work'), limit('l3', 1, 'main'),
  ];

  it('newest first, the unsure ones last; old, away and usage limits are folded and counted', () => {
    const v = composeWaiting(all, folds(), NOW);
    expect(ids(v.shown)).toEqual(['a', 'b', 'unsure']);
    expect([v.old, v.away]).toEqual([2, 1]);
    expect(v.limits).toEqual([
      { key: 'main/holds', account: 'main', count: 1, open: false, text: 'limit l3', reset: null, over: false },
      { key: 'work/holds', account: 'work', count: 2, open: false, text: 'limit l2', reset: null, over: false },
    ]);
  });

  it('a usage limit that ended keeps its line for a day: the sessions stand still until he writes to them', () => {
    const at = (id: string, h: number, text: string) => ({ ...limit(id, h, 'main'), text });
    const over = at('over', 5, "You've hit your weekly limit · resets 8am (UTC)"); // written at 7:00, over at 8:00
    const holds = at('holds', 60, "You've hit your weekly limit · resets Dec 25 at 3pm (UTC)"); // old, and still in force
    const unclear = at('unclear', 60, 'limit reached');
    const v = composeWaiting([over, { ...over, session: { ...over.session, sessionId: 'over2' } }, unclear], folds(), NOW);
    expect(v.limits).toEqual([expect.objectContaining({ count: 2, reset: 'resets 8am', over: true })]);
    expect([v.old, v.shown]).toEqual([1, []]);
    // Another limit of the account still holds: a line each, since these can go on.
    const both = (open: string[] = []) => composeWaiting([over, holds], folds({ limits: new Set(open) }), NOW);
    expect(both().limits).toMatchObject([{ account: 'main', count: 1, reset: 'resets Dec 25 at 3pm', over: false }, { account: 'main', count: 1, reset: 'resets 8am', over: true }]);
    expect(ids(both([limitKey('main', true)]).shown)).toEqual(['over']);
    // Another day later it folds with the old ones.
    const later = composeWaiting([over, unclear], folds(), NOW + 24 * HOUR);
    expect([later.limits, later.old]).toEqual([[], 2]);
    expect(ids(composeWaiting([over, unclear], folds({ old: true }), NOW + 24 * HOUR).shown)).toEqual(['over', 'unclear']);
  });

  it('nothing is lost when everything is unfolded', () => {
    const v = composeWaiting(all, folds({ old: true, away: true, limits: new Set([limitKey('work', false), limitKey('main', false)]) }), NOW);
    expect(v.shown).toHaveLength(all.length);
    expect(ids(v.shown).slice(-1)).toEqual(['away']);
  });

  it('names a question that later turns covered, and a kind it does not know', () => {
    expect(kindLabel(item('a', 1, { detail: { laterTurns: 3 } }))).toBe('asked, 3 automatic turns ago');
    expect(kindLabel(item('a', 1, { detail: { recap: true } }))).toBe('asks, says its recap');
    expect(kindLabel(item('a', 1, { detail: { cutOff: true } }))).toBe('asked, then it was cut off');
    expect(kindLabel(item('a', 1, { kind: 'cut-off' }))).toBe('cut off in a turn');
    expect(kindLabel(item('a', 1, { kind: 'plan-review' }))).toBe('plan-review');
  });
});

describe('the rows', () => {
  it("are the sessions' own, or made from the item; they replace every other scope", () => {
    const loaded: ListViewSession[] = [{ sessionId: 'a', projectName: 'mine', lastTimestamp: 1 }];
    const rows = waitingRows([item('x', 1), item('a', 2)], loaded, (id) => ({ isActive: id === 'a', activePid: id === 'a' ? 7 : undefined }));
    expect(rows.map((r) => [r.sessionId, r.projectName, r.isActive, r.activePid, r.accountLabel])).toEqual([
      ['x', 'acme', false, undefined, 'main'],
      ['a', 'mine', true, 7, undefined],
    ]);
    // Another account's session with the same id is not it.
    const theirs = waitingRows([item('a', 2)], [{ ...loaded[0], accountLabel: 'work' }], () => ({ isActive: false }));
    expect(theirs[0]).toMatchObject({ projectName: 'acme', accountLabel: 'main' });
    const view = (waiting: ListViewSession[] | null) =>
      buildSessionListView({
        sessions: loaded, allSessions: loaded, extraPinnedSessions: [], pins: { a: {} }, hidden: [], activePids: {},
        hasCustomTitle: () => false, hasPrLink: () => false, isSearching: false, pinnedOnly: true, pinnedCollapsed: false,
        minorsExpanded: true, activeDetectionReady: true, liveOnly: true, waitingRows: waiting,
      });
    expect(view(rows)).toMatchObject({ displayedSessions: rows, minorSessions: [], listViewActive: true, visiblePinnedRows: [] });
    expect(view([]).displayedSessions).toEqual([]);
    expect(view(null).liveOnlyActive).toBe(true);
  });
});

describe('searching the list', () => {
  it('by title, folder, account and question, with the operators', () => {
    const i = item('a', 1, { text: 'Deploy now?' });
    const hit = (q: string, live = false) => itemMatches(i, q, { isLive: live });
    for (const q of ['deploy', 't-a', 'acme', 'account:main deploy', 'project:acme', 'title:t-a']) expect(hit(q)).toBe(true);
    for (const q of ['account:work deploy', 'is:live deploy', 'text:deploy', 'other']) expect(hit(q)).toBe(false);
    expect(hit('is:live deploy', true)).toBe(true);
    // The question's words and what the row knows, in one search.
    expect(itemMatches(i, 'deploy is:pinned', { isLive: false, isPinned: true })).toBe(true);
    expect(itemMatches(i, 'deploy is:pinned', { isLive: false })).toBe(false);
  });
});

describe('putting away', () => {
  let file: string;
  beforeEach(() => {
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-away-')), 'waiting-away.json');
  });
  afterEach(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const key = (i: WaitingItem) => ({ key: itemKey(i), kind: i.kind, since: i.since! });

  it('lasts until the session says something new', () => {
    const asked = item('a', 2);
    setAway(file, key(asked), true, NOW);
    expect(isAway(asked, readAway(file))).toBe(true);
    expect(isAway(item('a', 1), readAway(file))).toBe(false); // asked again
    expect(isAway({ ...asked, kind: 'prompt' }, readAway(file))).toBe(false);
    // Out of a recap: the words decide, so another question of the same time is not away.
    const recapped = item('r', 2, { text: '等你決定：舊欄位是否保留', detail: { recap: true } });
    setAway(file, { key: itemKey(recapped), kind: askOf(recapped), since: recapped.since! }, true, NOW);
    expect(isAway(recapped, readAway(file))).toBe(true);
    expect(isAway({ ...recapped, text: '等你決定：上線日' }, readAway(file))).toBe(false);
    expect(fs.readFileSync(file, 'utf-8')).not.toContain('舊欄位');
    expect(isAway(item('b', 2), readAway(file))).toBe(false);
    // The same session id in another account is another session.
    expect(isAway({ ...asked, session: { ...asked.session, account: 'work' } }, readAway(file))).toBe(false);
    // Nothing tells a wait without a time from the next one: never away.
    fs.writeFileSync(file, JSON.stringify({ 'main/a': { since: null, kind: 'unsure', at: new Date(NOW).toISOString() } }));
    expect(isAway(item('a', null, { kind: 'unsure' }), readAway(file))).toBe(false);
    setAway(file, key(asked), true, NOW);
    setAway(file, key(asked), false, NOW);
    expect(readAway(file)).toEqual({});
  });

  it('drops entries from long ago, and a damaged file hides nothing', () => {
    setAway(file, key(item('c', 2)), true, NOW - 100 * 24 * HOUR);
    setAway(file, key(item('b', 2)), true, NOW);
    expect(Object.keys(readAway(file))).toEqual(['main/c', 'main/b']); // still the same question
    fs.rmSync(file);
    setAway(file, key(item('a', 2)), true, NOW - 400 * 24 * HOUR);
    setAway(file, key(item('b', 2)), true, NOW);
    expect(Object.keys(readAway(file))).toEqual(['main/b']);
    fs.writeFileSync(file, '{"b":');
    expect(readAway(file)).toEqual({});
  });

  it('marks the items of an answer; one that cannot be read is an error, not "nothing waits"', async () => {
    setAway(file, key(item('a', 2)), true, NOW);
    const run = async () => JSON.stringify({ items: [item('a', 2), item('b', 2), { kind: 'x' }], warnings: ['one account did not answer'] });
    const r = await readWaiting({ run, awayFile: file });
    expect(r.ok && r.items.map((i) => [i.session.sessionId, i.putAway])).toEqual([['a', true], ['b', false]]);
    expect(r.ok && r.warnings).toEqual(['one account did not answer']);
    for (const bad of [async () => 'oops', async () => '{}', async () => Promise.reject(new Error('no command'))]) {
      expect(await readWaiting({ run: bad, awayFile: file })).toMatchObject({ ok: false });
    }
    await expect(runWaitingCli(process.execPath, '/no/such/cli.js')).rejects.toThrow(/no codev command/);
  });
});

describe('useWaitingView', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.stubGlobal('window', { localStorage: { getItem: (): null => null }, addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('document', { hidden: false });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mount = async (api: Partial<WaitingApi> = {}) => {
    const scan = vi.fn(async () => ({ ok: true as const, warnings: [] as string[], items: [item('a', 1), item('b', 2)] }));
    const away = vi.fn(async () => undefined);
    let props = { onSessionsTab: true, changeKey: '0', scopeKey: 'all', searching: false };
    const h = await renderHook((p: typeof props) => useWaitingView({ scan, setAway: away, ...api }, p), props);
    const wait = (ms: number) => h.run(() => vi.advanceTimersByTimeAsync(ms));
    const set = async (over: Partial<typeof props>) => {
      props = { ...props, ...over };
      await h.rerender(props);
    };
    return { h, scan, away, wait, set };
  };

  it('looks only while it is open: at once, then after changes, with a pause', async () => {
    const { h, scan, wait, set } = await mount();
    await set({ changeKey: '1' });
    await wait(60_000);
    expect(scan).toHaveBeenCalledTimes(0);
    await h.run(() => h.current.show());
    await wait(0);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(ids(h.current.view!.shown)).toEqual(['a', 'b']);
    // Nothing changed: no timer looks again.
    await wait(600_000);
    expect(scan).toHaveBeenCalledTimes(1);
    // A burst of changes is one look.
    for (const k of ['2', '3', '4']) await set({ changeKey: k });
    await wait(SETTLE_MS - 1);
    expect(scan).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(scan).toHaveBeenCalledTimes(2);
    await set({ changeKey: '5' });
    await wait(MIN_GAP_MS - 1);
    expect(scan).toHaveBeenCalledTimes(2);
    await wait(1);
    expect(scan).toHaveBeenCalledTimes(3);
    // Another tab, or closed: quiet.
    await set({ onSessionsTab: false, changeKey: '6' });
    await wait(60_000);
    await set({ onSessionsTab: true });
    await h.run(() => h.current.leave());
    await set({ changeKey: '7' });
    await wait(60_000);
    expect(scan).toHaveBeenCalledTimes(3);
  });

  it('never two looks at once; what changed during one is looked at after it', async () => {
    const answers: ((v: any) => void)[] = [];
    const scan = vi.fn(() => new Promise<any>((r) => answers.push(r)));
    const { h, wait, set } = await mount({ scan });
    await h.run(() => h.current.show());
    await wait(0);
    await set({ changeKey: '1' });
    await wait(60_000);
    expect(scan).toHaveBeenCalledTimes(1);
    await h.run(() => answers[0]({ ok: true, items: [], warnings: [] }));
    await wait(MIN_GAP_MS);
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it('a failed look keeps the last list and says so', async () => {
    let fail = false;
    const { h, wait } = await mount({ scan: async () => (fail ? { ok: false, message: 'no answer' } : { ok: true, warnings: [], items: [item('a', 1)] }) });
    await h.run(() => h.current.show());
    await wait(0);
    fail = true;
    await h.run(() => h.current.refresh());
    await wait(0);
    expect(h.current.error).toBe('no answer');
    expect(ids(h.current.view!.shown)).toEqual(['a']);
  });

  it('opened again within the pause it shows the last answer, and looks after it', async () => {
    const { h, scan, wait } = await mount();
    await h.run(() => h.current.show());
    await wait(0);
    await h.run(() => h.current.leave());
    await h.run(() => h.current.show());
    await wait(MIN_GAP_MS - 1);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(ids(h.current.view!.shown)).toEqual(['a', 'b']);
    await wait(1);
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it('put away while a look is on its way: looks once more, so the old answer does not stay', async () => {
    const answers: ((v: any) => void)[] = [];
    const scan = vi.fn(() => new Promise<any>((res) => answers.push(res)));
    const { h, wait } = await mount({ scan });
    await h.run(() => h.current.show());
    await wait(0);
    await h.run(() => answers[0]({ ok: true, warnings: [], items: [item('a', 1)] }));
    await wait(MIN_GAP_MS);
    await h.run(() => h.current.refresh());
    await h.run(() => h.current.setAway(h.current.view!.shown[0], true));
    await h.run(() => answers[1]({ ok: true, warnings: [], items: [item('a', 1)] })); // read before that
    await wait(MIN_GAP_MS);
    expect(scan).toHaveBeenCalledTimes(3);
  });

  it('a save that fails takes back that question only, not a newer one of the session', async () => {
    let fail: (e: Error) => void = () => undefined;
    let items = [item('a', 5)];
    const { h, wait } = await mount({ scan: async () => ({ ok: true, warnings: [], items }), setAway: () => new Promise((_r, no) => (fail = no)) });
    await h.run(() => h.current.show());
    await wait(0);
    await h.run(() => h.current.setAway(h.current.view!.shown[0], true));
    items = [item('a', 1, { putAway: false })];
    await h.run(() => h.current.refresh());
    await wait(0);
    await h.run(() => fail(new Error('EACCES')));
    expect(h.current.view!.shown.map((i) => i.since)).toEqual([items[0].since]);
  });

  it('an item put away leaves at once and is saved with what it asked', async () => {
    const { h, away, wait } = await mount();
    await h.run(() => h.current.show());
    await wait(0);
    const [a] = h.current.view!.shown;
    await h.run(() => h.current.setAway(a, true));
    expect(ids(h.current.view!.shown)).toEqual(['b']);
    expect(h.current.view!.away).toBe(1);
    expect(away).toHaveBeenCalledWith({ key: 'main/a', kind: 'question', since: a.since }, true);
  });

  it('one that was not saved comes back, and it says so', async () => {
    const { h, wait } = await mount({ setAway: async () => Promise.reject(new Error('EACCES')) });
    await h.run(() => h.current.show());
    await wait(0);
    await h.run(() => h.current.setAway(h.current.view!.shown[0], true));
    expect(ids(h.current.view!.shown)).toEqual(['a', 'b']);
    expect([h.current.note, h.current.error]).toEqual([expect.stringMatching(/Not saved/), null]);
  });

  it('does not look while the window is hidden, and does when it comes back', async () => {
    const { h, scan, wait, set } = await mount();
    await h.run(() => h.current.show());
    await wait(0);
    vi.stubGlobal('document', { hidden: true });
    for (const k of ['1', '2']) {
      await set({ changeKey: k });
      await wait(60_000);
    }
    expect(scan).toHaveBeenCalledTimes(1);
    vi.stubGlobal('document', { hidden: false });
    await set({ changeKey: 'focus' });
    await wait(60_000);
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it('the chip is there unless it was turned off', async () => {
    expect((await mount()).h.current.showChip).toBe(true);
    vi.stubGlobal('window', { localStorage: { getItem: () => 'off' }, addEventListener: () => undefined, removeEventListener: () => undefined });
    const { h, scan } = await mount();
    expect(h.current.showChip).toBe(false);
    expect(scan).not.toHaveBeenCalled(); // and it never looks by itself
  });

  it('begins folded however it is opened', async () => {
    const { h, wait } = await mount({ scan: async () => ({ ok: true, warnings: [], items: [item('old', 99), item('a', 1)] }) });
    await h.run(() => h.current.show());
    await wait(0);
    await h.run(() => h.current.setFolds({ ...h.current.folds, old: true }));
    expect(ids(h.current.view!.shown)).toEqual(['a', 'old']);
    await h.run(() => h.current.show()); // already open: as it is
    expect(ids(h.current.view!.shown)).toEqual(['a', 'old']);
    await h.run(() => h.current.leave());
    await h.run(() => h.current.show());
    expect(ids(h.current.view!.shown)).toEqual(['a']);
  });

  it('another scope leaves it; a search looks into the folds; folded is not "nothing"', async () => {
    const { h, wait, set } = await mount({ scan: async () => ({ ok: true, warnings: [], items: [item('old', 99)] }) });
    await h.run(() => h.current.show());
    await wait(0);
    expect(h.current.view!.shown).toEqual([]);
    expect(waitingEmptyMessage(h.current, false)).toMatch(/folded, above/);
    await set({ searching: true });
    expect(ids(h.current.view!.shown)).toEqual(['old']);
    await set({ scopeKey: 'live' });
    expect(h.current.active).toBe(false);
  });
});
