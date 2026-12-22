/**
 * The red line under the search box that says why a write was refused; it
 * goes away by itself.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useRef, useState } from 'react';

/** One notice at a time; a new one restarts its six seconds. */
export const useListsNotice = () => {
  const [listsNotice, setListsNotice] = useState<string | null>(null);

  // A refused write must be visible. The store refuses (rather than
  // overwrites) when it cannot trust what is on disk; the first live test
  // hit that and saw nothing at all, which read as "the button is broken".
  const listsNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showListsNotice = (text: string) => {
    setListsNotice(text);
    if (listsNoticeTimerRef.current) clearTimeout(listsNoticeTimerRef.current);
    listsNoticeTimerRef.current = setTimeout(() => setListsNotice(null), 6000);
  };
  return { listsNotice, showListsNotice };
};
