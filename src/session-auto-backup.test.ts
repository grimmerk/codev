import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isAuthoritativeRead } from './atomic-json-store';
import { formatBackgroundResumeCommand } from './cli/session-identity';
import {
  AUTO_BACKUP_DEBOUNCE_MS,
  AUTO_BACKUP_INTERVAL_MS,
  AUTO_BACKUP_POLL_MS,
  AutoBackupScheduler,
  AutoLists,
  autoBackupName,
  combineLists,
  keptManualList,
  membersFromRegistrations,
  mutateAutoListsFile,
  normalizeAutoLists,
  readAutoListsFileResult,
  runningSetKey,
  withAutoBackup,
  withKeptAutoList,
  withKeptManualList,
  withoutAutoList,
  withRenamedAutoList,
} from './session-auto-backup';
import {
  mutateListsFile,
  normalizeLists,
  readListsFileResult,
  SessionList,
  SessionListMember,
  SessionLists,
  withList,
} from './session-lists';

const member = (id: string, extra: Partial<SessionListMember> = {}): SessionListMember => ({
  sessionId: id,
  project: `/work/${id}`,
  projectName: id,
  pinned: false,
  lastTimestamp: 1,
  ...extra,
});

const list = (
  id: string,
  ids: string[],
  extra: Partial<SessionList> = {},
): SessionList => ({
  id,
  name: id,
  createdAt: '2026-12-18T00:00:00.000Z',
  members: ids.map((m) => member(m)),
  ...extra,
});

const lists = (...ls: SessionList[]): SessionLists => ({ version: 1, lists: ls });
const autos = (...ls: SessionList[]): AutoLists => ({
  version: 1,
  lists: ls.map((l) => ({ ...l, kind: 'auto' as const })),
});
/** Every key anywhere in a JSON value. */
const allKeys = (v: unknown): string[] =>
  v && typeof v === 'object'
    ? Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => [
        ...(Array.isArray(v) ? [] : [k]),
        ...allKeys(x),
      ])
    : [];

describe('runningSetKey', () => {
  it('ignores order, titles and timestamps, but not the account', () => {
    const a = [member('s1', { title: 'x' }), member('s2')];
    const b = [member('s2', { lastTimestamp: 99 }), member('s1', { title: 'y' })];
    expect(runningSetKey(a)).toBe(runningSetKey(b));
    expect(runningSetKey([member('s1', { accountLabel: 'work' })])).not.toBe(
      runningSetKey([member('s1')]),
    );
  });
});

describe('withAutoBackup', () => {
  it('skips a set identical to the newest auto list', () => {
    const before = autos(list('a1', ['s1', 's2']));
    const r = withAutoBackup(before, list('new', ['s2', 's1']));
    expect(r.saved).toBe(false);
    expect(r.lists).toBe(before);
  });

  it('writes a changed set first, marked auto', () => {
    const r = withAutoBackup(autos(list('a1', ['s1'])), list('new', ['s1', 's2']));
    expect(r.saved).toBe(true);
    expect(r.lists.lists.map((l) => [l.id, l.kind])).toEqual([
      ['new', 'auto'],
      ['a1', 'auto'],
    ]);
  });

  it('keeps the newest 10', () => {
    let state: AutoLists = autos();
    for (let i = 0; i < 12; i++) {
      state = withAutoBackup(state, list(`a${i}`, [`s${i}`])).lists;
    }
    expect(state.lists.map((l) => l.id)).toEqual(['a11', 'a10', 'a9', 'a8', 'a7', 'a6', 'a5', 'a4', 'a3', 'a2']);
  });
});

describe('Keep', () => {
  const newest = list('a2', ['s1', 's2'], { createdAt: '2026-12-18T02:00:00.000Z' });
  const older = list('a1', ['s1'], { createdAt: '2026-12-18T01:00:00.000Z' });

  it('keeping the newest backup does not let the same set be written again', () => {
    const state = withKeptAutoList(autos(newest, older), 'a2');
    expect(state.lists.map((l) => l.id)).toEqual(['a1']);
    expect(withAutoBackup(state, list('n', ['s2', 's1'])).saved).toBe(false);
    // A different set is written as usual, and from then on the newest
    // auto list is the reference again.
    const next = withAutoBackup(state, list('n', ['s3'], { createdAt: '2026-12-18T03:00:00.000Z' }));
    expect(next.saved).toBe(true);
    expect(withAutoBackup(next.lists, list('m', ['s1', 's2'])).saved).toBe(true);
  });

  it('keeping an older backup leaves the newest as the reference', () => {
    const state = withKeptAutoList(autos(newest, older), 'a1');
    expect(withAutoBackup(state, list('n', ['s1'])).saved).toBe(true);
    expect(withAutoBackup(state, list('n', ['s1', 's2'])).saved).toBe(false);
  });

  it('places the kept list among the manual lists by time, without auto fields', () => {
    const auto = autos(list('a', [], {
      createdAt: '2026-12-18T02:00:00.000Z',
      members: [member('s1', { background: true })],
    })).lists[0];
    const kept = keptManualList(auto)!;
    const manual = lists(
      list('m3', ['x'], { createdAt: '2026-12-18T03:00:00.000Z' }),
      list('m1', ['y'], { createdAt: '2026-12-18T01:00:00.000Z' }),
    );
    const next = withKeptManualList(manual, kept);
    expect(next.lists.map((l) => l.id)).toEqual(['m3', 'a', 'm1']);
    expect(next.lists[1].kind).toBeUndefined();
    expect(next.lists[1].members[0].background).toBeUndefined();
  });
});

describe('combineLists', () => {
  it('shows manual lists first, then auto ones marked auto, each id once', () => {
    const c = combineLists(lists(list('m', ['x']), list('a1', ['s1'])), autos(list('a1', ['s1']), list('a2', ['s2'])));
    expect(c.lists.map((l) => [l.id, l.kind])).toEqual([
      ['m', undefined],
      ['a1', undefined],
      ['a2', 'auto'],
    ]);
  });
});

describe('auto store', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-auto-backup-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('keeps kind, background and lastKept through normalize, and stays authoritative', () => {
    const file = path.join(dir, 'session-auto-lists.json');
    const entry = list('a1', [], { members: [member('s1', { background: true })] });
    let res = mutateAutoListsFile(file, (prev) => withAutoBackup(prev, entry).lists);
    expect(res.known).toBe(true);
    res = mutateAutoListsFile(file, (prev) => withKeptAutoList(withAutoBackup(prev, list('a2', ['s9'])).lists, 'a2'));
    expect(res.known).toBe(true);
    const back = readAutoListsFileResult(file);
    // The store must accept what it wrote, or every later write is refused.
    expect(back.known).toBe(true);
    expect(back.value.lists[0]).toMatchObject({ id: 'a1', kind: 'auto' });
    expect(back.value.lists[0].members[0].background).toBe(true);
    expect(back.value.lastKept?.key).toBe(runningSetKey([member('s9')]));
  });

  it('keeps one member per session id, and stays authoritative', () => {
    const raw = autos(list('a', [], { members: [member('s1'), member('s1', { accountLabel: 'work' })] }));
    const once = normalizeAutoLists(JSON.parse(JSON.stringify(raw)));
    expect(once.lists[0].members).toHaveLength(1);
    expect(isAuthoritativeRead(JSON.parse(JSON.stringify(once)), normalizeAutoLists(once))).toBe(true);
  });

  it('renames and deletes in the auto store only', () => {
    const state = autos(list('a1', ['s1']), list('a2', ['s2']));
    expect(withRenamedAutoList(state, 'a1', 'before the update').lists[0]).toMatchObject({
      name: 'before the update',
      kind: 'auto',
    });
    expect(withoutAutoList(state, 'a1').lists.map((l) => l.id)).toEqual(['a2']);
  });
});

describe('compatibility with older builds (session-lists.json)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-auto-backup-compat-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('after backups and a Keep, an older-shape reader sees only normal lists and may edit them', () => {
    const manualFile = path.join(dir, 'session-lists.json');
    const autoFile = path.join(dir, 'session-auto-lists.json');
    mutateListsFile(manualFile, (prev) => withList(prev, list('mine', ['m1'])));
    const backup = list('auto1', [], {
      createdAt: '2026-12-19T00:00:00.000Z',
      members: [member('b1', { background: true, accountLabel: 'work' }), member('t1')],
    });
    mutateAutoListsFile(autoFile, (prev) => withAutoBackup(prev, backup).lists);
    // Keep: the manual store first, then out of the auto store.
    const auto = readAutoListsFileResult(autoFile).value.lists[0];
    const kept = keptManualList(auto)!;
    expect(mutateListsFile(manualFile, (prev) => withKeptManualList(prev, kept)).known).toBe(true);
    expect(mutateAutoListsFile(autoFile, (prev) => withKeptAutoList(prev, 'auto1')).known).toBe(true);

    // An older build reads session-lists.json with the saved-list normalizer
    // alone, which knows neither `kind` nor `background`.
    const raw = JSON.parse(fs.readFileSync(manualFile, 'utf-8'));
    expect(allKeys(raw)).not.toContain('kind');
    expect(allKeys(raw)).not.toContain('background');
    expect(isAuthoritativeRead(raw, normalizeLists(raw))).toBe(true);
    const read = readListsFileResult(manualFile);
    expect(read.known).toBe(true);
    expect(read.value.lists.map((l) => l.id).sort()).toEqual(['auto1', 'mine']);
    expect(readAutoListsFileResult(autoFile).value.lists).toEqual([]);
  });

  it('a backup never touches session-lists.json', () => {
    const manualFile = path.join(dir, 'session-lists.json');
    const autoFile = path.join(dir, 'session-auto-lists.json');
    mutateListsFile(manualFile, (prev) => withList(prev, list('mine', ['m1'])));
    const before = fs.readFileSync(manualFile, 'utf-8');
    mutateAutoListsFile(autoFile, (prev) => withAutoBackup(prev, list('a', ['s1'])).lists);
    expect(fs.readFileSync(manualFile, 'utf-8')).toBe(before);
  });
});

describe('membersFromRegistrations', () => {
  it('keeps one member per session id, as every list does', () => {
    const m = membersFromRegistrations(
      [
        { sessionId: 's', cwd: '/w', accountLabel: 'main', accountIsAnchor: true },
        { sessionId: 's', cwd: '/w', accountLabel: 'work' },
      ],
      1,
    );
    expect(m.map((x) => x.accountLabel)).toEqual([undefined]);
  });

  it('flags background sessions, drops the anchor label and duplicates', () => {
    const m = membersFromRegistrations(
      [
        { sessionId: 'a', cwd: '/w/proj', accountLabel: 'main', accountIsAnchor: true, kind: 'interactive' },
        { sessionId: 'b', cwd: '/w/other', accountLabel: 'work', kind: 'bg', name: 'nightly' },
        { sessionId: 'b', cwd: '/w/other', accountLabel: 'work', kind: 'bg' },
      ],
      5,
    );
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({ sessionId: 'a', projectName: 'proj', lastTimestamp: 5 });
    expect(m[0].accountLabel).toBeUndefined();
    expect(m[0].background).toBeUndefined();
    expect(m[1]).toMatchObject({ sessionId: 'b', accountLabel: 'work', title: 'nightly', background: true });
  });
});

describe('autoBackupName', () => {
  it('names the local time and the count', () => {
    expect(autoBackupName(new Date(2026, 11, 18, 9, 5), 7)).toBe('auto · 2026-12-18 09:05 · 7 sessions');
    expect(autoBackupName(new Date(2026, 0, 2, 23, 59), 1)).toBe('auto · 2026-01-02 23:59 · 1 session');
  });
});

describe('formatBackgroundResumeCommand', () => {
  it('continues the session with --bg under its own account', () => {
    expect(formatBackgroundResumeCommand('abc', null)).toBe(
      'env -u CLAUDE_CONFIG_DIR claude --bg --resume abc',
    );
    expect(formatBackgroundResumeCommand('abc', '/Users/me/.claude-work')).toBe(
      "CLAUDE_CONFIG_DIR='/Users/me/.claude-work' command claude --bg --resume abc",
    );
  });
});

describe('AutoBackupScheduler', () => {
  let current: SessionListMember[] | null;
  let saves: { ids: string[]; reason: string }[];
  let enabled: boolean;
  let scheduler: AutoBackupScheduler;

  beforeEach(() => {
    vi.useFakeTimers();
    current = [member('s1')];
    saves = [];
    enabled = true;
    scheduler = new AutoBackupScheduler({
      capture: async () => current,
      save: (ms, reason) => saves.push({ ids: ms.map((m) => m.sessionId), reason }),
      enabled: () => enabled,
    });
  });
  afterEach(() => {
    scheduler.stop();
    vi.useRealTimers();
  });

  it('writes once, 60 s after the last change of a burst', async () => {
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    current = [member('s1'), member('s2')];
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_POLL_MS); // change seen, debounce re-armed
    expect(saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS - 1);
    expect(saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(saves).toEqual([{ ids: ['s1', 's2'], reason: 'change' }]);
  });

  it('does not write again while the set stays the same, until the interval', async () => {
    scheduler.start();
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS);
    expect(saves).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_INTERVAL_MS - AUTO_BACKUP_DEBOUNCE_MS - 1);
    expect(saves).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(saves.map((x) => x.reason)).toEqual(['change', 'interval']);
  });

  it('writes the last seen set synchronously before quit', async () => {
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    current = null; // a failed look must not erase what was seen
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_POLL_MS);
    scheduler.beforeQuit();
    expect(saves).toEqual([{ ids: ['s1'], reason: 'quit' }]);
    // The pending debounce was cancelled: no second write after quit.
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS);
    expect(saves).toHaveLength(1);
  });

  it('skips the interval write when the fresh look fails', async () => {
    scheduler.start();
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS);
    expect(saves).toHaveLength(1);
    current = null;
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_INTERVAL_MS - AUTO_BACKUP_DEBOUNCE_MS);
    expect(saves.map((x) => x.reason)).toEqual(['change']);
  });

  it('waits for a look already in flight instead of skipping the interval write', async () => {
    let release: (v: SessionListMember[]) => void = () => undefined;
    let looks = 0;
    const slow = new AutoBackupScheduler({
      capture: () => {
        looks += 1;
        return new Promise((r) => (release = r));
      },
      save: (ms, reason) => saves.push({ ids: ms.map((m) => m.sessionId), reason }),
      enabled: () => true,
      pollMs: AUTO_BACKUP_INTERVAL_MS * 10,
      debounceMs: AUTO_BACKUP_INTERVAL_MS * 10,
    });
    slow.start(); // look 1 starts and hangs
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_INTERVAL_MS); // interval fires during it
    expect(looks).toBe(1);
    release([member('s1')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(saves).toEqual([{ ids: ['s1'], reason: 'interval' }]);
    slow.stop();
  });

  it('discards a look still in flight when stopped', async () => {
    let release: (v: SessionListMember[]) => void = () => undefined;
    const slow = new AutoBackupScheduler({
      capture: () => new Promise((r) => (release = r)),
      save: (ms, reason) => saves.push({ ids: ms.map((m) => m.sessionId), reason }),
      enabled: () => true,
    });
    slow.start();
    slow.stop();
    release([member('late')]);
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS + 1);
    slow.beforeQuit();
    expect(saves).toEqual([]);
  });

  it('never writes an empty set', async () => {
    current = [];
    scheduler.start();
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_INTERVAL_MS);
    scheduler.beforeQuit();
    expect(saves).toEqual([]);
  });

  it('writes nothing when turned off', async () => {
    enabled = false;
    scheduler.start();
    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_INTERVAL_MS);
    scheduler.beforeQuit();
    expect(saves).toEqual([]);
  });
});

describe('launchListMember (restore)', () => {
  it('continues a background member with claude --bg, others in the terminal', async () => {
    const { launchListMember } = await import('./claude-session-utility');
    const calls: string[] = [];
    const deps = {
      openInTerminal: async (m: { sessionId: string }) => {
        calls.push(`terminal:${m.sessionId}`);
      },
      runBackground: async (line: string) => {
        calls.push(`bg:${line}`);
      },
      backgroundLine: (m: { sessionId: string }) => `claude --bg --resume ${m.sessionId}`,
    };
    expect(await launchListMember({ sessionId: 'b1', project: '/w', background: true }, deps)).toBe('background');
    expect(await launchListMember({ sessionId: 't1', project: '/w' }, deps)).toBe('terminal');
    expect(calls).toEqual(['bg:claude --bg --resume b1', 'terminal:t1']);
  });
});
