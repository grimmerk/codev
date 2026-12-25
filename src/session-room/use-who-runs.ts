/**
 * Reads again who runs, for the room: a `ps`, so only when something says that
 * it may have changed, and never while nobody can see the room.
 */
import { useEffect, useRef, useState } from 'react';

export const useWhoRuns = (
  read: () => void,
  facts: {
    on: boolean;
    /** Something lies over the room. */
    covered: boolean;
    /** Changes after a look, and when a session was registered or signed off. */
    key: string;
  },
): void => {
  const [seen, setSeen] = useState(() => !document.hidden);
  useEffect(() => {
    const update = () => setSeen(!document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  /** What was read for. What changes meanwhile is read once, when the room is seen again. */
  const readFor = useRef<string | null>(null);
  useEffect(() => {
    if (!facts.on) readFor.current = null;
    else if (seen && !facts.covered && readFor.current !== facts.key) {
      readFor.current = facts.key;
      read();
    }
  }, [facts.on, facts.covered, facts.key, seen]);
};
