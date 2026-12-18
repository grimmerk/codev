/**
 * Auto backups of the running sessions (study 1218 § T3): a saved list
 * (session-lists.ts, issue #145) that CodeV writes by itself, so that after a
 * crash, a reboot or a closed terminal window the set of sessions that was
 * running can be reopened in one step.
 *
 * - An auto list is an ordinary list with `kind: 'auto'`, in the same store.
 * - Written when the running set changes (after 60 s without a further
 *   change), every 15 minutes, and before CodeV quits.
 * - A set identical to the newest auto list is not written again.
 * - The newest 10 auto lists are kept; manual lists are never rotated.
 * - "Keep" turns an auto list into a manual one (rotation no longer sees it).
 *
 * Pure helpers first (unit-tested), the scheduler below takes every effect
 * (capture, save, clock) as a dependency so fake timers drive it in tests.
 */

import type { SessionList, SessionListMember, SessionLists } from './session-lists';

export const AUTO_BACKUP_KEEP = 10;
/** Quiet time after the last change of the running set before a write. */
export const AUTO_BACKUP_DEBOUNCE_MS = 60_000;
/** Safety-net write: catches anything the change detection missed. */
export const AUTO_BACKUP_INTERVAL_MS = 15 * 60_000;
/** How often the running set is looked at (registration files + one `ps`). */
export const AUTO_BACKUP_POLL_MS = 20_000;

/**
 * The identity of a running set: account and session id of each member,
 * sorted. Titles and timestamps change while a session runs; they must not
 * make an unchanged set look new (96 identical lists a day otherwise).
 */
export const runningSetKey = (
  members: Pick<SessionListMember, 'sessionId' | 'accountLabel'>[],
): string =>
  [...new Set(members.map((m) => `${m.accountLabel ?? ''}\u0000${m.sessionId}`))]
    .sort()
    .join('\n');

export const isAutoList = (l: Pick<SessionList, 'kind'>): boolean => l.kind === 'auto';

/** Lists are stored newest first; the first auto one is the newest. */
export const newestAutoList = (lists: SessionLists): SessionList | undefined =>
  lists.lists.find(isAutoList);

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `auto · 2026-12-18 14:05 · 7 sessions`, in local time. */
export const autoBackupName = (at: Date, count: number): string =>
  `auto · ${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ` +
  `${pad2(at.getHours())}:${pad2(at.getMinutes())} · ${count} session${count === 1 ? '' : 's'}`;

/**
 * Add one auto list: skipped (`saved: false`, lists unchanged) when its set
 * equals the newest auto list's, otherwise prepended, and the auto lists past
 * `keep` dropped, oldest first. Manual lists are never touched.
 */
export const withAutoBackup = (
  lists: SessionLists,
  list: SessionList,
  keep: number = AUTO_BACKUP_KEEP,
): { lists: SessionLists; saved: boolean } => {
  const newest = newestAutoList(lists);
  if (newest && runningSetKey(newest.members) === runningSetKey(list.members)) {
    return { lists, saved: false };
  }
  const auto: SessionList = { ...list, kind: 'auto' };
  const next = [auto, ...lists.lists.filter((l) => l.id !== auto.id)];
  let autoSeen = 0;
  const kept = next.filter((l) => !isAutoList(l) || ++autoSeen <= Math.max(1, keep));
  return { lists: { version: 1, lists: kept }, saved: true };
};

/** "Keep": the list stays where it is, as a manual list. */
export const withKeptList = (lists: SessionLists, id: string): SessionLists => ({
  version: 1,
  lists: lists.lists.map((l) => {
    if (l.id !== id || !isAutoList(l)) return l;
    const { kind: _kind, ...manual } = l;
    return manual;
  }),
});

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
 * A failed look (null) changes nothing; an empty set is never written.
 */
export class AutoBackupScheduler {
  private lastKey: string | null = null;
  private lastMembers: SessionListMember[] | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;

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
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.pollTimer = this.intervalTimer = this.debounceTimer = null;
  }

  /** Look at the running set; a change arms the debounced write. */
  async poll(): Promise<void> {
    if (this.polling || !this.deps.enabled()) return;
    this.polling = true;
    try {
      const members = await this.deps.capture();
      if (!members) return;
      const key = runningSetKey(members);
      this.lastMembers = members;
      if (key === this.lastKey) return;
      this.lastKey = key;
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.write('change');
      }, this.deps.debounceMs ?? AUTO_BACKUP_DEBOUNCE_MS);
    } catch (err) {
      console.error('[auto-backup] capture failed:', err);
    } finally {
      this.polling = false;
    }
  }

  /** Timer write: a fresh look first, then write what it saw. */
  private async flush(reason: AutoBackupReason): Promise<void> {
    if (!this.deps.enabled()) return;
    await this.poll();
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
