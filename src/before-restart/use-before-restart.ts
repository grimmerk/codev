/** Whether to offer the sessions from before a restart (before-restart.ts), until it is put away for that restart. */
import { useEffect, useState } from 'react';

import type { SessionList, SessionListMember } from '../session-lists';
import { listBeforeRestart, notOpenYet } from './before-restart';

export const DISMISSED_KEY = 'codev-before-restart-dismissed';
/** The start time is worked out anew at each start of CodeV, and can differ by seconds. */
const SAME_BOOT_MS = 5 * 60_000;

const readDismissed = (): number => {
  try {
    return Number(window.localStorage.getItem(DISMISSED_KEY)) || 0;
  } catch {
    return 0;
  }
};

export interface BeforeRestart {
  list: SessionList;
  /** Of its members, those not open now: what the button opens. */
  missing: SessionListMember[];
  bootAt: number;
}

export const useBeforeRestart = (
  getBootTime: () => Promise<number>,
  facts: {
    lists: readonly SessionList[];
    /** Null until it was looked at: then nothing is said, rather than "none is open". */
    running: ReadonlySet<string> | null;
    expired: Readonly<Record<string, true>>;
  },
): { offer: BeforeRestart | null; dismiss: () => void } => {
  const [bootAt, setBootAt] = useState(0);
  const [dismissed, setDismissed] = useState(readDismissed);
  useEffect(() => {
    getBootTime().then(
      (t) => setBootAt(typeof t === 'number' ? t : 0),
      () => undefined, // an offer less
    );
  }, []);
  const list = bootAt && facts.running && Math.abs(dismissed - bootAt) > SAME_BOOT_MS ? listBeforeRestart(facts.lists, bootAt, Date.now()) : null;
  const missing = list && facts.running ? notOpenYet(list, facts.running, facts.expired) : [];
  return {
    offer: list && missing.length ? { list, missing, bootAt } : null,
    dismiss: () => {
      setDismissed(bootAt);
      try {
        window.localStorage.setItem(DISMISSED_KEY, String(bootAt));
      } catch {
        // It is asked again at the next start.
      }
    },
  };
};
