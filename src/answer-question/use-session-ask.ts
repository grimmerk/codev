/** The question a session waits with, for the view that shows the session. Asked when something changed, never on a timer. */
import { useEffect, useRef, useState } from 'react';

import type { SessionAsk } from '../session-asks';

/** `known`: main has answered; before that nothing says that no question is open. `over`: the question that was shown is not open any more. */
export type ShownAsk = Pick<SessionAsk, 'ask' | 'why'> & { known: boolean; over?: { id: string; text: string } };

const NOTHING: ShownAsk = { ask: null, why: '', known: false };

export const useSessionAsk = (
  sessionId: string,
  /** The transcript the view shows; null: nothing here can be answered. */
  transcript: string | null,
  /** Changes when the session starts or stops waiting. */
  turn: string,
): ShownAsk => {
  const [now, setNow] = useState<ShownAsk>(NOTHING);
  const shown = useRef<string | undefined>(undefined);
  const asked = useRef(0);
  useEffect(() => {
    if (!transcript) {
      asked.current++; // an answer on its way is for before
      shown.current = undefined;
      setNow(NOTHING);
      return undefined;
    }
    let here = true;
    const read = () => {
      const mine = ++asked.current;
      window.electronAPI.sessionAsk(sessionId, transcript, shown.current).then(
        (got) => {
          // Two answers can change places on the way: the later question counts.
          if (!here || !got || mine !== asked.current) return;
          const id = shown.current;
          shown.current = got.ask?.id;
          const next: ShownAsk = { ask: got.ask, why: got.why, known: true, ...(got.over && id ? { over: { id, text: got.over } } : {}) };
          setNow((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
        },
        () => undefined, // the next change asks again
      );
    };
    read();
    const stop = window.electronAPI.onSessionAsksChanged(read);
    return () => {
      here = false;
      stop();
    };
  }, [sessionId, transcript, turn]);
  return now;
};
