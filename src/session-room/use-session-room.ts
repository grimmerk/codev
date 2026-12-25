/**
 * State of the room: open or not, its chip, and who asks. It opens only when
 * it is asked for, and reads only while it is open in a window on screen: the
 * look is the one of "Waiting for you" (use-waiting-view.ts), with its pauses.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useWaitingView, WaitingApi } from '../waiting-view/use-waiting-view';

export const ROOM_SETTING_KEY = 'codev-session-room';
export const ROOM_SETTING_EVENT = 'codev-session-room-changed';

/** Off unless it was turned on. */
export const readRoomSetting = (): boolean => {
  try {
    return window.localStorage.getItem(ROOM_SETTING_KEY) === 'on';
  } catch {
    return false;
  }
};

/** Whether the person went to another scope: one is on now that was not before. Leaving one is no such thing. */
export const wentElsewhere = (before: readonly string[], now: readonly string[]): boolean => now.some((s) => !before.includes(s));

/**
 * What a new look depends on. A turn that begins asks nothing yet; one that
 * ends may. So the sessions at work are left out: with many of them, each
 * change of each would start a look.
 */
export const lookKey = (statuses: Record<string, string>, entries: Record<string, { timestamp?: number } | undefined>): string =>
  Object.keys(statuses)
    .filter((id) => statuses[id] !== 'working')
    .sort()
    .map((id) => `${id}:${statuses[id]}:${entries[id]?.timestamp ?? 0}`)
    .join('|');

export const useSessionRoom = (
  api: WaitingApi,
  facts: { onSessionsTab: boolean; changeKey: string; otherScopes: readonly string[] },
) => {
  const [chip, setChip] = useState(readRoomSetting);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onChange = (e: Event) => setChip((e as CustomEvent<boolean>).detail === true);
    window.addEventListener(ROOM_SETTING_EVENT, onChange);
    return () => window.removeEventListener(ROOM_SETTING_EVENT, onChange);
  }, []);
  const asks = useWaitingView(api, { onSessionsTab: facts.onSessionsTab, changeKey: facts.changeKey, scopeKey: 'room', searching: true });
  useEffect(() => {
    if (open) asks.show();
    else asks.leave();
  }, [open]);
  // Who runs at all: nothing tells CodeV that a session began or ended, so
  // the room asks when something else changed, and once a minute.
  const [minute, setMinute] = useState(0);
  const active = open && facts.onSessionsTab;
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => {
      if (!document.hidden) setMinute((n) => n + 1);
    }, 60_000);
    return () => clearInterval(timer);
  }, [active]);
  const scopes = useRef(facts.otherScopes);
  // Layout: no frame with the other list's rows as animals.
  useLayoutEffect(() => {
    if (wentElsewhere(scopes.current, facts.otherScopes)) setOpen(false);
    scopes.current = facts.otherScopes;
  }, [facts.otherScopes.join('|')]);
  return {
    showChip: chip || open,
    active,
    /** Changes when the running sessions should be counted again. */
    beat: active ? `${minute} ${asks.lookedAt}` : '',
    /** What the sessions ask, as of `lookedAt` (0: not looked yet). */
    items: asks.items ?? [],
    lookedAt: asks.lookedAt,
    error: asks.error,
    warnings: asks.warnings,
    show: () => setOpen(true),
    leave: () => setOpen(false),
  };
};

export type SessionRoomState = ReturnType<typeof useSessionRoom>;
