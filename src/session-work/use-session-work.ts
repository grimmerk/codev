/** The background work of the session on screen and what it handed over, for the lines above its reply box. */
import { useEffect, useState } from 'react';

import { store } from '../open-questions/use-open-questions';
import type { SessionWork } from '../session-work-service';

const POLL_MS = 3000;
/** Rows fly past in the side panel: only a session that stays is read. */
const FIRST_MS = 400;

/** Both lists are closed until they are opened, and stay as they were left. */
const OPEN_KEY = { work: 'codev-session-work-open', handed: 'codev-session-handed-open' } as const;
export type WorkList = keyof typeof OPEN_KEY;

const readOpen = (list: WorkList): boolean => {
  try {
    return window.localStorage.getItem(OPEN_KEY[list]) === '1';
  } catch {
    return false;
  }
};

const NOTHING: SessionWork = { work: [], handed: [], partial: false, more: false };

export const useSessionWork = (
  sessionId: string,
  /** The transcript; null when there is none to follow. */
  file: string | null,
): { now: SessionWork; open: Record<WorkList, boolean>; fold: (list: WorkList) => void } => {
  const [now, setNow] = useState(NOTHING);
  const [open, setOpen] = useState(() => ({ work: readOpen('work'), handed: readOpen('handed') }));
  useEffect(() => {
    if (!file) return;
    let here = true;
    let asking = false;
    const ask = async () => {
      if (asking || document.hidden) return;
      asking = true;
      try {
        const got = await window.electronAPI.sessionWork(sessionId, file, open.work);
        // No answer is not "nothing": what is shown stays. The same answer is the same object.
        if (here && got) setNow((was) => (JSON.stringify(was) === JSON.stringify(got) ? was : got));
      } catch {
        // the next tick asks again
      } finally {
        asking = false;
      }
    };
    const first = setTimeout(ask, now === NOTHING ? FIRST_MS : 0);
    const timer = setInterval(ask, POLL_MS);
    return () => {
      here = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [sessionId, file, open.work]);
  return {
    now,
    open,
    fold: (list) => {
      store(OPEN_KEY[list], open[list] ? '0' : '1');
      setOpen((was) => ({ ...was, [list]: !open[list] }));
    },
  };
};
