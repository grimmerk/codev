/** The rows of running sessions as the people of the room. Pure. */
import type { CodexRowData } from '../codex-rows';
import type { ListViewSession, LiveRowInfo } from '../session-list-view';
import type { WaitingItem } from '../waiting-view/waiting-view';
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
  /** The dots' statuses, by session id. */
  statuses: Record<string, string>;
  /** The entries they come from: `timestamp` in unix seconds. */
  entries: Record<string, { status?: string; timestamp?: number } | undefined>;
  liveBySession: Record<string, LiveRowInfo>;
  terminalGone: ReadonlySet<string>;
  items: readonly WaitingItem[];
  lookedAt: number;
}

export const personKey = (s: ListViewSession): string =>
  s.__live && (s.__liveExtra || s.__liveOrphan) ? `live:${s.__live.pid}` : s.sessionId;

export const accountOf = (s: ListViewSession): string => {
  const codex = s.__codex as CodexRowData | undefined;
  return codex ? `${codex.account} (Codex)` : s.accountLabel ?? '';
};

const poseOfRow = (s: ListViewSession, f: PeopleFacts, now: number): PoseResult => {
  const codex = s.__codex as CodexRowData | undefined;
  // The status belongs to a session. Of a second process of the same one it says nothing.
  if (s.__liveExtra) return { pose: 'reading', words: 'another process of a session that is here already', since: 0 };
  const gone = f.terminalGone.has(s.sessionId);
  const status = f.statuses[s.sessionId];
  const entry = f.entries[s.sessionId];
  // `working` with nothing heard for ten minutes is shown as idle: since when, nobody knows.
  const statusAt = codex ? codex.lastActivityMs : entry && (entry.status ?? '') === status ? (entry.timestamp ?? 0) * 1000 : 0;
  return poseOf(
    { status: gone ? undefined : status, statusAt, item: codex ? undefined : itemFor(f.items, s.sessionId, s.accountLabel), lookedAt: f.lookedAt, terminalGone: gone },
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
