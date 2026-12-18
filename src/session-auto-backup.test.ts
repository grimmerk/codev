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
  autoBackupName,
  membersFromRegistrations,
  runningSetKey,
  withAutoBackup,
  withKeptList,
} from './session-auto-backup';
import {
  mutateListsFile,
  normalizeLists,
  readListsFileResult,
  SessionList,
  SessionListMember,
  SessionLists,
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
    const before = lists(list('a1', ['s1', 's2'], { kind: 'auto' }));
    const r = withAutoBackup(before, list('new', ['s2', 's1']));
    expect(r.saved).toBe(false);
    expect(r.lists).toBe(before);
  });

  it('compares with the newest AUTO list, not a newer manual one', () => {
    const before = lists(list('m', ['s9']), list('a1', ['s1'], { kind: 'auto' }));
    expect(withAutoBackup(before, list('new', ['s1'])).saved).toBe(false);
    expect(withAutoBackup(before, list('new', ['s9'])).saved).toBe(true);
  });

  it('writes a changed set first, marked auto', () => {
    const r = withAutoBackup(lists(list('a1', ['s1'], { kind: 'auto' })), list('new', ['s1', 's2']));
    expect(r.saved).toBe(true);
    expect(r.lists.lists.map((l) => [l.id, l.kind])).toEqual([
      ['new', 'auto'],
      ['a1', 'auto'],
    ]);
  });

  it('keeps the newest 10 auto lists and never rotates a manual list', () => {
    let state = lists(list('manual-old', ['m1']));
    for (let i = 0; i < 12; i++) {
      state = withAutoBackup(state, list(`a${i}`, [`s${i}`])).lists;
    }
    const auto = state.lists.filter((l) => l.kind === 'auto').map((l) => l.id);
    expect(auto).toEqual(['a11', 'a10', 'a9', 'a8', 'a7', 'a6', 'a5', 'a4', 'a3', 'a2']);
    expect(state.lists.some((l) => l.id === 'manual-old')).toBe(true);
  });
});

describe('withKeptList', () => {
  it('turns an auto list into a manual one that rotation no longer deletes', () => {
    let state = lists(list('a0', ['s0'], { kind: 'auto' }));
    state = withKeptList(state, 'a0');
    expect(state.lists[0].kind).toBeUndefined();
    for (let i = 1; i <= 11; i++) {
      state = withAutoBackup(state, list(`a${i}`, [`s${i}`])).lists;
    }
    expect(state.lists.some((l) => l.id === 'a0')).toBe(true);
    expect(state.lists.filter((l) => l.kind === 'auto')).toHaveLength(10);
  });

  it('leaves a manual list as it is', () => {
    const state = lists(list('m', ['s1']));
    expect(withKeptList(state, 'm').lists[0]).toEqual(state.lists[0]);
  });
});

describe('store round trip', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-auto-backup-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('keeps kind and background through normalize, and stays authoritative', () => {
    const raw = lists(list('a1', [], { kind: 'auto', members: [member('s1', { background: true })] }));
    const once = normalizeLists(JSON.parse(JSON.stringify(raw)));
    expect(once.lists[0].kind).toBe('auto');
    expect(once.lists[0].members[0].background).toBe(true);
    // The store must accept what it wrote, or every later write is refused.
    expect(isAuthoritativeRead(JSON.parse(JSON.stringify(once)), normalizeLists(once))).toBe(true);
    const file = path.join(dir, 'session-lists.json');
    const res = mutateListsFile(file, (prev) => withAutoBackup(prev, once.lists[0]).lists);
    expect(res.known).toBe(true);
    const back = readListsFileResult(file);
    expect(back.known).toBe(true);
    expect(back.value.lists[0].kind).toBe('auto');
  });
});

describe('membersFromRegistrations', () => {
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
