/**
 * Reads the load of the sessions while somebody looks: the live scope with
 * `stats` on, in a window on screen. Otherwise nothing is read.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import type { SessionTreeLoad } from '../cli/session-load';
import { LoadAnswer, MANY_NEW, nextReadIn, READ_EVERY_MS, worthTelling } from './load-view';

export const LOAD_ORDER_KEY = 'codev-live-load-order';

const readOrderSetting = (): boolean => {
  try {
    return window.localStorage.getItem(LOAD_ORDER_KEY) === '1';
  } catch {
    return false;
  }
};

type Reading = Extract<LoadAnswer, { ok: true }>;

export const useSessionLoad = (
  read: () => Promise<LoadAnswer>,
  looking: boolean,
  /** Something lies over the list (the palette, a conversation): the figures stay, and are not read again. */
  covered: () => boolean = () => false,
) => {
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const [reading, setReading] = useState<Reading | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [heaviestFirst, setHeaviestFirst] = useState(readOrderSetting);
  /**
   * The order is taken once and then kept: rows that move by themselves would
   * put another session under the key that is about to be pressed.
   */
  const [order, setOrder] = useState<number[] | null>(null);
  /** Sessions whose leavings are on screen. */
  const told = useRef(new Set<string>());
  const [manyNew, setManyNew] = useState(false);
  const wantOrder = useRef(true);
  const heaviestFirstRef = useRef(heaviestFirst);
  heaviestFirstRef.current = heaviestFirst;

  useEffect(() => {
    if (!looking) return undefined;
    let over = false;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      clearTimeout(timer);
      if (busy || document.hidden) return; // looks again when it is seen
      if (coveredRef.current()) {
        timer = setTimeout(look, READ_EVERY_MS);
        return;
      }
      busy = true;
      const answer = await read().catch((): LoadAnswer => ({ ok: false, message: 'the request failed' }));
      busy = false;
      if (over) return;
      if (answer.ok === true) {
        for (const l of worthTelling(answer.report)) told.current.add(l.sessionId);
        if ((answer.report.newPerSecond ?? 0) >= MANY_NEW) setManyNew(true);
        setReading(answer);
        setError(null);
        if (wantOrder.current && heaviestFirstRef.current) {
          wantOrder.current = false;
          setOrder(answer.report.sessions.map((s) => s.pid));
        }
      } else setError(answer.message); // the last figures stay, marked as old
      timer = setTimeout(look, answer.ok === true ? nextReadIn(answer.busyMs) : READ_EVERY_MS * 2);
    };
    const onSeen = () => {
      if (document.hidden) return;
      wantOrder.current = true;
      void look();
    };
    document.addEventListener('visibilitychange', onSeen);
    void look();
    return () => {
      over = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onSeen);
      // Opened again, it must not show figures of another time as those of now.
      setReading(null);
      setError(null);
      setOrder(null);
      wantOrder.current = true;
      told.current.clear();
      setManyNew(false);
    };
  }, [looking]);

  const sortNow = () => setOrder(reading ? reading.report.sessions.map((s) => s.pid) : null);
  const byPid = useMemo(
    (): ReadonlyMap<number, SessionTreeLoad> | null =>
      reading && new Map(reading.report.sessions.map((s) => [s.pid, s])),
    [reading],
  );
  return {
    looking,
    reading,
    error,
    byPid,
    /** About how many new programs a second; null until there were many once, then it stays: a line that comes and goes moves the rows. */
    newPrograms: manyNew ? reading?.report.newPerSecond ?? null : null,
    leftBehind: reading ? worthTelling(reading.report, told.current) : [],
    heaviestFirst,
    /** pids, the heaviest first; null: the list's own order. */
    order: looking && heaviestFirst ? order : null,
    setHeaviestFirst: (on: boolean) => {
      setHeaviestFirst(on);
      wantOrder.current = on && !reading;
      if (on) sortNow();
      else setOrder(null);
      try {
        window.localStorage.setItem(LOAD_ORDER_KEY, on ? '1' : '0');
      } catch {
        // Best effort, like the other toggles of this view.
      }
    },
    sortNow,
  };
};

export type SessionLoadState = ReturnType<typeof useSessionLoad>;
