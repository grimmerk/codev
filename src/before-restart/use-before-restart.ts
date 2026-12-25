/**
 * Whether to offer the sessions from before a restart (before-restart.ts). One
 * restart, one backup: which one, what of it has run since, and whether it is
 * done with are kept in the window's storage, so that the offer does not come
 * back when a reopened session is closed again, or turn into an older backup.
 */
import { useEffect, useRef, useState } from 'react';

import type { SessionList, SessionListMember } from '../session-lists';
import { listBeforeRestart, notOpenYet, OFFER_MS, Offered, Restart } from './before-restart';

export const OFFERED_KEY = 'codev-before-restart';
/** The automatic backups were turned on or off in Settings, which lies over the list in the same window. */
export const BACKUP_SETTING_EVENT = 'codev-auto-backup-changed';
/** The start time is worked out anew at each start of CodeV, and can differ by seconds. No Mac starts twice within a minute. */
const SAME_BOOT_MS = 60_000;

const readOffered = (): Offered | null => {
  try {
    const o = JSON.parse(window.localStorage.getItem(OFFERED_KEY) ?? 'null');
    return typeof o?.bootAt === 'number' && typeof o.listId === 'string' && Array.isArray(o.opened) ? { ...o, done: o.done === true } : null;
  } catch {
    return null;
  }
};

export interface BeforeRestart {
  list: SessionList;
  /** Of its members, those that did not run since: what the button opens. */
  missing: SessionListMember[];
  bootAt: number;
}

export const useBeforeRestart = (
  /** Null when the automatic backups are off. */
  getRestart: () => Promise<Restart | null>,
  facts: {
    lists: readonly SessionList[];
    /** Null until it was looked at: then nothing is said, rather than "none is open". */
    running: ReadonlySet<string> | null;
    /** When a session last got a message, epoch ms; 0 when not known. One used since ran since, also when nobody saw it. */
    usedAt: (sessionId: string) => number;
    /** Changes when the window comes back: the backups may have been turned off meanwhile. */
    shownKey: unknown;
    expired: Readonly<Record<string, true>>;
  },
): {
  offer: BeforeRestart | null;
  dismiss: () => void;
  /** These were launched: however long they take to start, they are not offered again. */
  markOpened: (ids: string[]) => void;
} => {
  const [restart, setRestart] = useState<Restart | null>(null);
  const [stored, setStored] = useState(readOffered);
  /** For `markOpened`, which comes when all launches are through: other sessions may have been seen meanwhile. */
  const latest = useRef<Offered | null>(null);
  useEffect(() => {
    const ask = () => void getRestart().then(setRestart, () => undefined); // an offer less
    ask();
    window.addEventListener(BACKUP_SETTING_EVENT, ask);
    return () => window.removeEventListener(BACKUP_SETTING_EVENT, ask);
  }, [facts.shownKey]);

  const save = (next: Offered): void => {
    setStored(next);
    try {
      window.localStorage.setItem(OFFERED_KEY, JSON.stringify(next));
    } catch {
      // It is offered again at the next start.
    }
  };

  latest.current = stored;
  const mine = stored && restart && Math.abs(stored.bootAt - restart.bootAt) <= SAME_BOOT_MS ? stored : null;
  const list = !restart || !facts.running || mine?.done
    ? null
    : mine
      ? (Date.now() - restart.bootAt <= OFFER_MS && facts.lists.find((l) => l.id === mine.listId)) || null
      : listBeforeRestart(facts.lists, restart, Date.now());
  const opened = new Set([...(mine?.opened ?? []), ...(list && restart && facts.running ? list.members.map((m) => m.sessionId).filter((id) => facts.running?.has(id) || facts.usedAt(id) > restart.bootAt) : [])]);
  const missing = list ? notOpenYet(list, opened, facts.expired) : [];

  // What was seen is remembered: which backup, and what of it has run.
  const key = list ? `${list.id}\n${[...opened].sort().join('\n')}\n${missing.length}` : '';
  useEffect(() => {
    if (!list || !restart) return;
    const done = missing.length === 0;
    if (!mine || done || opened.size !== mine.opened.length) save({ bootAt: restart.bootAt, listId: list.id, opened: [...opened], done });
  }, [key]);

  return {
    offer: list && restart && missing.length ? { list, missing, bootAt: restart.bootAt } : null,
    dismiss: () => {
      if (list && restart) save({ bootAt: restart.bootAt, listId: list.id, opened: [...opened], done: true });
    },
    markOpened: (ids) => {
      const now = latest.current;
      if (now) save({ ...now, opened: [...new Set([...now.opened, ...ids])] });
    },
  };
};
