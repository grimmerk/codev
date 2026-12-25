/**
 * Auto backups of the running sessions (study 1218 § T3): saved lists
 * (session-lists.ts, issue #145) that CodeV writes by itself, so that after a
 * crash, a reboot or a closed terminal window the set of sessions that was
 * running can be reopened in one step.
 *
 * - Auto lists live in their OWN file, session-auto-lists.json, beside
 *   session-lists.json. An older CodeV build reads session-lists.json as
 *   authoritative only when normalizing it changes nothing; a field it does
 *   not know (`kind`, `background`) would make it refuse every save, rename
 *   and delete of the person's own lists. So session-lists.json never holds
 *   one (docs/session-auto-backup-design.md § Compatibility).
 * - Written when the running set changes (after 60 s without a further
 *   change), every 15 minutes, and before CodeV quits.
 * - A set identical to the newest backup (or to the backup just kept, when
 *   no backup is newer) is not written again.
 * - The newest 10 auto lists are kept; manual lists are never rotated.
 * - "Keep" moves an auto list into session-lists.json as an ordinary list,
 *   with only the fields older builds know.
 *
 * Pure helpers first (unit-tested), the fs layer next, the scheduler last; it
 * takes every effect (capture, save, clock) as a dependency so fake timers
 * drive it in tests.
 */

import * as path from 'path';

import {
  mutateStoreFile,
  readStoreResult,
  StoreRead,
  watchStoreFile,
} from './atomic-json-store';
import { currentConfigDir } from './instance';
import {
  normalizeList,
  normalizeMember,
  type SessionList,
  type SessionListMember,
  type SessionLists,
} from './session-lists';

export const AUTO_BACKUP_KEEP = 10;
/** Quiet time after the last change of the running set before a write. */
export const AUTO_BACKUP_DEBOUNCE_MS = 60_000;
/** Safety-net write: catches anything the change detection missed. */
export const AUTO_BACKUP_INTERVAL_MS = 15 * 60_000;
/** How often the running set is looked at (registration files + one `ps`). */
export const AUTO_BACKUP_POLL_MS = 20_000;

/**
 * The auto-lists store. `lastKept` remembers the set of the backup most
 * recently kept (moved to session-lists.json): without it, keeping the
 * newest backup would let the very next interval write the same set again.
 */
export interface AutoLists {
  version: 1;
  lists: SessionList[];
  lastKept?: { key: string; createdAt: string };
}

export const emptyAutoLists = (): AutoLists => ({ version: 1, lists: [] });

/** One member's identity in a backup: account and session id. */
const memberKey = (m: Pick<SessionListMember, 'sessionId' | 'accountLabel'>): string =>
  `${m.accountLabel ?? ''}\u0000${m.sessionId}`;

/**
 * The identity of a running set: account and session id of each member,
 * sorted. Titles and timestamps change while a session runs; they must not
 * make an unchanged set look new (96 identical lists a day otherwise).
 */
export const runningSetKey = (
  members: Pick<SessionListMember, 'sessionId' | 'accountLabel'>[],
): string => [...new Set(members.map(memberKey))].sort().join('\n');

export const isAutoList = (l: Pick<SessionList, 'kind'>): boolean => l.kind === 'auto';

/**
 * One auto list as stored: the saved-list rules for every field (members
 * one per session id, as in every other list, the running check and the
 * restore), plus `kind: 'auto'` and each member's `background` flag.
 */
export const normalizeAutoList = (raw: unknown): SessionList | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const base = normalizeList({ ...r, members: [] });
  if (!base) return null;
  const members: SessionListMember[] = [];
  const seen = new Set<string>();
  if (Array.isArray(r.members)) {
    for (const item of r.members) {
      const m = normalizeMember(item);
      if (!m || seen.has(m.sessionId)) continue;
      seen.add(m.sessionId);
      if ((item as Record<string, unknown>).background === true) m.background = true;
      members.push(m);
    }
  }
  return { ...base, members, kind: 'auto' };
};

/** Coerce unknown JSON into a valid auto-lists store. */
export const normalizeAutoLists = (raw: unknown): AutoLists => {
  const out = emptyAutoLists();
  if (!raw || typeof raw !== 'object') return out;
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.lists)) {
    const seen = new Set<string>();
    for (const item of obj.lists) {
      const l = normalizeAutoList(item);
      if (!l || seen.has(l.id)) continue;
      seen.add(l.id);
      out.lists.push(l);
    }
  }
  const kept = obj.lastKept as Record<string, unknown> | undefined;
  if (kept && typeof kept.key === 'string' && typeof kept.createdAt === 'string') {
    out.lastKept = { key: kept.key, createdAt: kept.createdAt };
  }
  return out;
};

/**
 * The set a new backup is compared with: the newest auto list's, or the
 * kept list's when it is newer than every auto list left.
 */
const referenceKey = (auto: AutoLists): string | undefined => {
  const newest = auto.lists[0];
  const kept = auto.lastKept;
  if (newest && (!kept || newest.createdAt >= kept.createdAt)) {
    return runningSetKey(newest.members);
  }
  return kept?.key;
};

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `auto · 2026-12-18 14:05 · 7 sessions`, in local time. */
export const autoBackupName = (at: Date, count: number): string =>
  `auto · ${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ` +
  `${pad2(at.getHours())}:${pad2(at.getMinutes())} · ${count} session${count === 1 ? '' : 's'}`;

/**
 * Add one auto list: skipped (`saved: false`, store unchanged) when its set
 * equals the reference set (see `referenceKey`), otherwise prepended, and the
 * auto lists past `keep` dropped, oldest first, but for `protectedId`.
 */
export const withAutoBackup = (
  auto: AutoLists,
  list: SessionList,
  keep: number = AUTO_BACKUP_KEEP,
  /** Stays whatever its age: the set from before a restart, while it is offered (before-restart.ts). */
  protectedId?: string,
): { lists: AutoLists; saved: boolean } => {
  if (referenceKey(auto) === runningSetKey(list.members)) {
    return { lists: auto, saved: false };
  }
  const entry: SessionList = { ...list, kind: 'auto' };
  const next = [entry, ...auto.lists.filter((l) => l.id !== entry.id)].filter(
    (l, i) => i < Math.max(1, keep) || l.id === protectedId,
  );
  return { lists: { ...auto, version: 1, lists: next }, saved: true };
};

export const withoutAutoList = (auto: AutoLists, id: string): AutoLists => ({
  ...auto,
  lists: auto.lists.filter((l) => l.id !== id),
});

export const withRenamedAutoList = (auto: AutoLists, id: string, name: string): AutoLists => {
  const lists = auto.lists.map((l) => (l.id === id ? normalizeAutoList({ ...l, name }) ?? l : l));
  return { ...auto, lists };
};

/**
 * "Keep", step 1: the list as session-lists.json stores it — through that
 * store's own normalizer, which keeps only the fields older builds know
 * (no `kind`, no `background`), so their authoritative check still passes.
 */
export const keptManualList = (list: SessionList): SessionList | null => normalizeList(list);

/**
 * "Keep", step 2: placed among the manual lists by its time (they are
 * stored newest first), replacing any list with the same id.
 */
export const withKeptManualList = (manual: SessionLists, kept: SessionList): SessionLists => {
  const rest = manual.lists.filter((l) => l.id !== kept.id);
  const at = rest.findIndex((l) => l.createdAt < kept.createdAt);
  const lists = at < 0 ? [...rest, kept] : [...rest.slice(0, at), kept, ...rest.slice(at)];
  return { version: 1, lists };
};

/** "Keep", step 3: out of the auto store, its set remembered for dedupe. */
export const withKeptAutoList = (auto: AutoLists, id: string): AutoLists => {
  const list = auto.lists.find((l) => l.id === id);
  if (!list) return auto;
  return {
    ...withoutAutoList(auto, id),
    lastKept: { key: runningSetKey(list.members), createdAt: list.createdAt },
  };
};

/**
 * What the UI gets: the manual lists, then the auto lists (marked `kind:
 * 'auto'`). An auto list whose id is already a manual list — a Keep whose
 * second write failed — is shown once, as the manual list.
 */
export const combineLists = (manual: SessionLists, auto: AutoLists): SessionLists => {
  const ids = new Set(manual.lists.map((l) => l.id));
  return {
    version: 1,
    lists: [
      ...manual.lists,
      ...auto.lists.filter((l) => !ids.has(l.id)).map((l) => ({ ...l, kind: 'auto' as const })),
    ],
  };
};

// --- fs layer (path-based, testable; default-path wrappers below) ---

export const AUTO_LISTS_FILENAME = 'session-auto-lists.json';

export const readAutoListsFileResult = (filePath: string): StoreRead<AutoLists> =>
  readStoreResult(filePath, normalizeAutoLists, emptyAutoLists);

export const mutateAutoListsFile = (
  filePath: string,
  mutate: (auto: AutoLists) => AutoLists,
): StoreRead<AutoLists> => mutateStoreFile(filePath, normalizeAutoLists, emptyAutoLists, mutate);

const defaultAutoListsPath = (): string => path.join(currentConfigDir(), AUTO_LISTS_FILENAME);

export const readAutoListsResult = (): StoreRead<AutoLists> =>
  readAutoListsFileResult(defaultAutoListsPath());

export const mutateAutoLists = (mutate: (auto: AutoLists) => AutoLists): StoreRead<AutoLists> =>
  mutateAutoListsFile(defaultAutoListsPath(), mutate);

export const watchAutoLists = (
  onChange: (auto: AutoLists) => void,
  onError?: (err: Error) => void,
): (() => void) =>
  watchStoreFile(defaultAutoListsPath(), readAutoListsFileResult, onChange, onError);

// --- capture: registrations → members (pure) ---

export interface RunningRegistration {
  sessionId: string;
  cwd: string;
  accountLabel: string;
  accountIsAnchor?: boolean;
  kind?: string;
  name?: string;
}

/**
 * One member per running session. The anchor account carries no label, as
 * the rows do (a label would make a restore look the account up by name).
 * A background session (`claude --bg`) is flagged, so a restore uses
 * `claude --bg --resume` instead of opening a terminal tab.
 */
export const membersFromRegistrations = (
  regs: RunningRegistration[],
  now: number,
): SessionListMember[] => {
  const seen = new Set<string>();
  const out: SessionListMember[] = [];
  for (const r of regs) {
    // One member per session id, as lists, the running check and the
    // restore identify sessions (a UUID under two accounts is one copied
    // conversation, not two).
    if (!r.sessionId || seen.has(r.sessionId)) continue;
    seen.add(r.sessionId);
    const member: SessionListMember = {
      sessionId: r.sessionId,
      project: r.cwd || '',
      projectName: (r.cwd || '').split('/').filter(Boolean).pop() || r.sessionId.slice(0, 8),
      pinned: false,
      lastTimestamp: now,
    };
    if (r.accountLabel && !r.accountIsAnchor) member.accountLabel = r.accountLabel;
    if (r.name && r.name.trim()) member.title = r.name;
    if (r.kind === 'bg') member.background = true;
    out.push(member);
  }
  return out;
};

// --- scheduler ---

export type AutoBackupReason = 'change' | 'interval' | 'quit';

export interface AutoBackupDeps {
  /** The running sessions now; null when they could not be looked at. */
  capture: () => Promise<SessionListMember[] | null>;
  /** Write one auto list (dedupe and rotation happen in the store mutation). */
  save: (members: SessionListMember[], reason: AutoBackupReason) => void;
  enabled: () => boolean;
  debounceMs?: number;
  intervalMs?: number;
  pollMs?: number;
}

/**
 * Drives the three triggers. Change detection is a poll (registration files
 * and one `ps` for their pids, the shared running rule), because sessions
 * start and stop in other programs; a changed set (re)arms the debounce, so
 * a burst of launches is one write. The quit write uses the last set the
 * poll saw — `before-quit` cannot wait for a `ps` — at most one poll old.
 * A failed look (null) changes nothing, and the interval write after one is
 * skipped; an empty set is never written. `stop()` also disowns a look still
 * in flight, so it cannot arm a write after the scheduler was stopped.
 */
export class AutoBackupScheduler {
  private lastKey: string | null = null;
  private lastMembers: SessionListMember[] | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  /** The look in flight, so a timer write can wait for it instead of skipping. */
  private inflight: Promise<boolean> | null = null;
  /** Bumped by `stop()`: a look that started before it is discarded. */
  private generation = 0;

  constructor(private readonly deps: AutoBackupDeps) {}

  start(): void {
    this.stop();
    this.pollTimer = setInterval(() => void this.poll(), this.deps.pollMs ?? AUTO_BACKUP_POLL_MS);
    this.intervalTimer = setInterval(
      () => void this.flush('interval'),
      this.deps.intervalMs ?? AUTO_BACKUP_INTERVAL_MS,
    );
    void this.poll();
  }

  stop(): void {
    this.generation += 1;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.pollTimer = this.intervalTimer = this.debounceTimer = null;
  }

  /**
   * Look at the running set; a change arms the debounced write. True when
   * this look saw the set (false: skipped, failed, or stopped meanwhile).
   */
  poll(): Promise<boolean> {
    if (this.inflight) return this.inflight;
    if (!this.deps.enabled()) return Promise.resolve(false);
    this.inflight = this.look().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async look(): Promise<boolean> {
    const generation = this.generation;
    try {
      const members = await this.deps.capture();
      if (generation !== this.generation || !this.deps.enabled()) return false;
      if (!members) return false;
      const key = runningSetKey(members);
      this.lastMembers = members;
      if (key === this.lastKey) return true;
      this.lastKey = key;
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.write('change');
      }, this.deps.debounceMs ?? AUTO_BACKUP_DEBOUNCE_MS);
      return true;
    } catch (err) {
      console.error('[auto-backup] capture failed:', err);
      return false;
    }
  }

  /**
   * Timer write: a fresh look first (or the one already in flight), then
   * write what it saw — nothing when the look failed, so a stale set is never
   * written as a new backup.
   */
  private async flush(reason: AutoBackupReason): Promise<void> {
    if (!this.deps.enabled()) return;
    if (!(await this.poll())) return;
    this.write(reason);
  }

  /** Synchronous: the last set seen, for `before-quit`. */
  beforeQuit(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    this.write('quit');
  }

  private write(reason: AutoBackupReason): void {
    if (!this.deps.enabled()) return;
    const members = this.lastMembers;
    if (!members || members.length === 0) return;
    try {
      this.deps.save(members, reason);
    } catch (err) {
      console.error('[auto-backup] save failed:', err);
    }
  }
}
