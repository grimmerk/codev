/**
 * State of the room: open or not, its chip, and who asks. It opens only when
 * it is asked for, and reads only while it is open in a window on screen: the
 * look is the one of "Waiting for you" (use-waiting-view.ts), with its pauses.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { SessionNames } from '../live-names';
import { useWaitingView, WaitingApi } from '../waiting-view/use-waiting-view';

export const ROOM_SETTING_KEY = 'codev-session-room';
export const ROOM_SETTING_EVENT = 'codev-session-room-changed';

/** `on`: the chip. `row`: the chip and the thin row above the list. */
export type RoomSettingValue = 'off' | 'on' | 'row';

/** Off unless it was turned on. */
export const readRoomSetting = (): RoomSettingValue => {
  try {
    const v = window.localStorage.getItem(ROOM_SETTING_KEY);
    return v === 'on' || v === 'row' ? v : 'off';
  } catch {
    return 'off';
  }
};

/** Something is there that was not there before. What has gone does not count. */
export const hasNew = (before: readonly string[], now: readonly string[]): boolean => now.some((s) => !before.includes(s));

/**
 * The sessions in which no turn runs, each with the time it stopped. A new
 * one here is worth a look: it may ask something, or stand at a limit. A
 * session that begins to work only leaves the list, and starts none.
 */
export const stopsOf = (
  statuses: Record<string, string>,
  entries: Record<string, { timestamp?: number } | undefined>,
  registered: SessionNames,
): string[] => [
  ...Object.entries(registered).flatMap(([id, r]) => (r.status && r.status !== 'busy' ? [`${id} ${r.status} ${r.statusAt}`] : [])),
  // One source for each session, or every stop would count twice.
  ...Object.entries(statuses).flatMap(([id, dot]) => (dot !== 'working' && !registered[id]?.status ? [`${id} ${dot} ${entries[id]?.timestamp ?? 0}`] : [])),
];

/** A session stopped after the look began, so the look cannot know what it asks. */
export const stoppedSince = (
  statuses: Record<string, string>,
  entries: Record<string, { timestamp?: number } | undefined>,
  registered: SessionNames,
  lookedAt: number,
): boolean =>
  Object.values(registered).some((r) => !!r.status && r.status !== 'busy' && (r.statusAt ?? 0) > lookedAt) ||
  Object.entries(statuses).some(([id, dot]) => dot !== 'working' && !registered[id]?.status && (entries[id]?.timestamp ?? 0) * 1000 > lookedAt);

/** A dot is newer than the last read of its session's registration (room-facts.ts does not use that one then). */
export const awaitsRead = (entries: Record<string, { timestamp?: number } | undefined>, names: SessionNames, readAt: number): boolean =>
  Object.keys(names).some((id) => (entries[id]?.timestamp ?? 0) * 1000 + 1000 > readAt && !!entries[id]?.timestamp);

/** Who runs, and what each says about itself: when this is the same, nobody in the room has changed. */
const wordsOf = (names: SessionNames): string =>
  Object.keys(names)
    .sort()
    .map((id) => `${id} ${names[id].startedAt} ${names[id].status ?? ''} ${names[id].statusAt ?? ''}`)
    .join('|');

/**
 * The registrations as `useLiveNames` reads them every few seconds anyway.
 * Kept in a ref: only an open room draws again when one of them changed.
 */
export const useRegistered = () => {
  const last = useRef<{ names: SessionNames; at: number; words: string }>({ names: {}, at: 0, words: '' });
  const wanted = useRef(false);
  /** The room drew without the last answer, because a dot was newer: the next one is drawn also when it says the same. */
  const awaited = useRef(false);
  const [, setChanges] = useState(0);
  return {
    last,
    wanted,
    awaited,
    onRead: (names: SessionNames, begun: number) => {
      const words = wordsOf(names);
      const changed = words !== last.current.words;
      last.current = { names, at: begun, words };
      if ((changed || awaited.current) && wanted.current) setChanges((n) => n + 1);
    },
  };
};

/** A look costs a second of processor time or more. The room stays open for long, so it looks half as often as the list. */
export const ROOM_GAP_MS = 20_000;
/** The thin row is there all the time: less often while the window is behind others. */
export const ROW_GAP_MS = 60_000;

export const useSessionRoom = (
  api: WaitingApi,
  facts: {
    onSessionsTab: boolean;
    /** Changes when the window comes back. */
    changeKey: string;
    /** stopsOf(). */
    stops: readonly string[];
    /** Something lies over the room (the conversation, the palette): nobody sees it, so no look starts. */
    covered: boolean;
    /** The scopes, on or off: a change of one leads out of the room. */
    otherScopes: readonly string[];
  },
) => {
  const [setting, setSetting] = useState(readRoomSetting);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onChange = (e: Event) => setSetting((e as CustomEvent<RoomSettingValue>).detail);
    window.addEventListener(ROOM_SETTING_EVENT, onChange);
    return () => window.removeEventListener(ROOM_SETTING_EVENT, onChange);
  }, []);
  const active = open && facts.onSessionsTab;
  const row = setting === 'row' && !open && facts.onSessionsTab;
  const reads = open || setting === 'row';
  const [stopped, setStopped] = useState(0);
  const stops = useRef(facts.stops);
  useEffect(() => {
    if ((active || row) && facts.covered) return; // kept for the moment it is seen again
    if ((active || row) && hasNew(stops.current, facts.stops)) setStopped((n) => n + 1);
    stops.current = facts.stops;
  }, [facts.stops.join('|'), facts.covered]);
  const asks = useWaitingView(api, { onSessionsTab: facts.onSessionsTab, changeKey: `${facts.changeKey} ${stopped}`, scopeKey: 'room', searching: true, minGapMs: open || document.hasFocus() ? ROOM_GAP_MS : ROW_GAP_MS });
  useEffect(() => {
    if (reads) asks.show();
    else asks.leave();
  }, [reads]);
  const scopes = useRef(facts.otherScopes);
  // Layout: no frame with the other list's rows as animals.
  useLayoutEffect(() => {
    if (hasNew(scopes.current, facts.otherScopes)) setOpen(false);
    scopes.current = facts.otherScopes;
  }, [facts.otherScopes.join('|')]);
  return {
    showChip: setting !== 'off' || open,
    active,
    /** The thin row is on screen. */
    row,
    /** What the sessions ask, as of `lookedAt` (0: not looked yet). */
    items: asks.items ?? [],
    lookedAt: asks.lookedAt,
    error: asks.error,
    warnings: asks.warnings,
    show: () => {
      setOpen(true);
      // With the row the look is on already, and its last one may be old, or have failed.
      if (row) asks.refresh();
    },
    /** "Waiting for you" put this question away, or took it back. */
    markAway: asks.markAway,
    leave: () => setOpen(false),
  };
};

export type SessionRoomState = ReturnType<typeof useSessionRoom>;
