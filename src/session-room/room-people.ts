/** The rows of running sessions as the people of the room. Pure. */
import type { CodexRowData } from '../codex-rows';
import type { SessionNames } from '../live-names';
import type { ListViewSession, LiveRowInfo } from '../session-list-view';
import { OLD_MS, WaitingItem, waitingRows } from '../waiting-view/waiting-view';
import { animalOf, CLOTHS, LooksStore } from './looks';
import type { Look } from './people';
import { hex } from './pixels';
import { itemFor, poseOf, PoseResult } from './room-facts';

export interface RoomPerson {
  /** One process, one person: the session id, or the process for a second one of the same session. */
  key: string;
  row: ListViewSession;
  title: string;
  project: string;
  /** `main`, or `main (Codex)`: what the colour of the clothes stands for. */
  account: string;
  codex: boolean;
  /** How long its process has run, in seconds. */
  uptime: number;
  ghost: boolean;
  is: PoseResult;
}

export interface PeopleFacts {
  titles: Record<string, string>;
  /** The dots, by session id. */
  statuses: Record<string, string>;
  /** The entries they come from: `timestamp` in unix seconds. */
  entries: Record<
    string,
    | { status?: string; timestamp?: number; scanned?: true; state?: string }
    | undefined
  >;
  /** Claude Code's own word (live-names.ts), and when it was read. */
  registered: SessionNames;
  registeredAt: number;
  liveBySession: Record<string, LiveRowInfo>;
  terminalGone: ReadonlySet<string>;
  items: readonly WaitingItem[];
  lookedAt: number;
}

/** A row that stands for one process is that process; any other is its session. */
export const personKey = (s: ListViewSession): string => (s.__live ? `live:${s.__live.pid}` : s.sessionId);

/** Who is there, whatever the order: another text when somebody comes or goes, and the rows move under the selection. */
export const whoIsHere = (rows: readonly ListViewSession[]): string => rows.map(personKey).sort().join(',');

export const accountOf = (s: ListViewSession): string => {
  const codex = s.__codex as CodexRowData | undefined;
  return codex ? `${codex.account} (Codex)` : s.accountLabel ?? '';
};

const poseOfRow = (s: ListViewSession, f: PeopleFacts, now: number): PoseResult => {
  // The status belongs to a session. Of a second process of the same one it says nothing.
  if (s.__liveExtra) return { pose: 'reading', words: 'another process of a session that is here already', since: 0 };
  const dot = f.statuses[s.sessionId];
  const codex = s.__codex as CodexRowData | undefined;
  if (codex) {
    // Codex's own daemon says it, with the time of the thread's last change.
    const own = dot === 'idle' ? { status: 'idle', at: codex.lastActivityMs, startedAt: 0, readAt: Infinity } : undefined;
    return poseOf({ dot, dotAt: codex.lastActivityMs, own, lookedAt: f.lookedAt, terminalGone: false }, now);
  }
  const entry = f.entries[s.sessionId];
  const reg = f.registered[s.sessionId];
  return poseOf(
    {
      dot,
      dotAt: (entry?.timestamp ?? 0) * 1000,
      dotGuessed: dot === 'idle' && entry?.status === 'working',
      // A program in the Term tab says `idle` when it starts, and `done` after a turn.
      dotWithoutTurn: entry?.scanned || entry?.state === 'idle',
      processSince: reg?.startedAt,
      own: reg?.status ? { status: reg.status, at: reg.statusAt ?? 0, startedAt: reg.startedAt, readAt: f.registeredAt } : undefined,
      item: itemFor(f.items, s.sessionId, s.accountLabel),
      lookedAt: f.lookedAt,
      terminalGone: f.terminalGone.has(s.sessionId),
    },
    now,
  );
};

export const roomPeople = (rows: readonly ListViewSession[], f: PeopleFacts, now: number): RoomPerson[] =>
  rows.map((s) => {
    const live = s.__live ?? f.liveBySession[s.sessionId];
    return {
      key: personKey(s),
      row: s,
      title: f.titles[s.sessionId] || s.firstUserMessage || s.projectName || s.sessionId,
      project: s.projectName || '',
      account: accountOf(s),
      codex: !!s.__codex,
      uptime: live?.uptimeSec ?? 0,
      ghost: f.terminalGone.has(s.sessionId),
      is: poseOfRow(s, f, now),
    };
  });

/**
 * The order of the chairs: who was here first. New ones come after those that
 * have a chair, the longest running of them first.
 */
export const chairOrder = (before: readonly string[], people: readonly RoomPerson[]): string[] => {
  const here = new Set(people.map((p) => p.key));
  const kept = before.filter((k) => here.has(k));
  const known = new Set(kept);
  const added = people.filter((p) => !known.has(p.key)).sort((a, b) => b.uptime - a.uptime || (a.key < b.key ? -1 : 1));
  return [...kept, ...added.map((p) => p.key)];
};

/** Whole days, as the plant on its table grows. */
export const daysOf = (p: Pick<RoomPerson, 'uptime'>): number => Math.floor(p.uptime / 86_400);

export const lookOf = (p: RoomPerson, looks: LooksStore): Look => ({
  ...animalOf(looks.sessions[p.row.sessionId] ?? 0),
  cloth: hex(CLOTHS[looks.accounts[p.account] ?? 0]),
  dungarees: p.codex,
});

/**
 * The rows with only what runs now marked as running. The list keeps a row
 * lit until it is read again; the live report is newer, and in the room a
 * session that has ended must go.
 */
export const onlyRunning = (rows: readonly ListViewSession[], liveBySession: Record<string, LiveRowInfo>): ListViewSession[] =>
  rows.map((s) => (s.isActive && !s.__codex && !(s.sessionId in liveBySession) ? { ...s, isActive: false, activePid: undefined } : s));

/**
 * Background sessions that wait for an answer although Claude Code has stopped
 * their process: they need the user as much as the others, so they are in the
 * room too. A reply starts them again.
 */
export const stoppedButAsking = (
  items: readonly WaitingItem[],
  loaded: readonly ListViewSession[],
  liveBySession: Record<string, LiveRowInfo>,
  now: number,
): ListViewSession[] =>
  waitingRows(
    items.filter(
      (i) =>
        !i.putAway && i.session.live === false && i.session.background && !(i.session.sessionId in liveBySession) &&
        // Forgotten jobs stay away: there may be many, and nothing of them runs.
        !!i.since && now - Date.parse(i.since) <= OLD_MS,
    ),
    loaded,
    () => ({ isActive: false, activePid: undefined }),
  ).map(({ __waiting: _asked, ...s }) => s as ListViewSession);
