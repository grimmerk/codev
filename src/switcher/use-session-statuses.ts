/**
 * The dot of each running session, from the status hook’s entries.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5a). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useEffect, useRef, useState } from 'react';
import { deriveDotStatuses, sameStatuses } from '../session-dot-status';

/** The colour depends on the clock too, so a timer derives it again each minute. */
export const useSessionStatuses = () => {
  const [sessionStatuses, setSessionStatuses] = useState<Record<string, string>>({});
  // Read by the search matcher (is:waiting / working / idle), which runs from
  // timeouts: a ref, written in an effect like the other mirrored state.
  const sessionStatusesRef = useRef<Record<string, string>>({});
  useEffect(() => {
    sessionStatusesRef.current = sessionStatuses;
  }, [sessionStatuses]);

  // The hook statuses as last received. The dot colour is a function of the
  // clock as well (the stale-working rule, #110), so it is re-derived from
  // these on a timer — nothing else fires while a session just sits.
  const rawStatusesRef = useRef<Record<string, any>>({});
  // The same entries, for what a row shows beyond the colour: the Term tab's
  // program-reported state and line (OSC 7501, src/program-status.ts).
  const [statusEntries, setStatusEntries] = useState<Record<string, any>>({});
  const applyStatuses = (rawStatuses: Record<string, any>) => {
    rawStatusesRef.current = rawStatuses;
    setStatusEntries(rawStatuses);
    setSessionStatuses(deriveDotStatuses(rawStatuses));
  };
  useEffect(() => {
    const timer = setInterval(() => {
      const next = deriveDotStatuses(rawStatusesRef.current);
      setSessionStatuses((prev) => (sameStatuses(prev, next) ? prev : next));
    }, 60_000);
    return () => clearInterval(timer);
  }, []);
  return {
    sessionStatuses,
    sessionStatusesRef,
    rawStatusesRef,
    statusEntries,
    applyStatuses,
  };
};
