/** Follows a `/rename` while the Sessions tab is on screen (../live-names.ts). */
import { useEffect, useRef } from 'react';

import { changedNames, LIVE_NAMES_INTERVAL_MS, SessionNames } from '../live-names';
import type { Enrichment } from './types';

export const useLiveNames = (opts: {
  active: boolean;
  applyEnrichment: (enrichment: Enrichment) => void;
}) => {
  const apply = useRef(opts.applyEnrichment);
  apply.current = opts.applyEnrichment;
  // Kept while the tab is away: a rename meanwhile shows at the first read.
  const seen = useRef<SessionNames | null>(null);
  useEffect(() => {
    if (!opts.active) return;
    let stopped = false;
    let reading = false;
    const read = async () => {
      if (reading || document.hidden) return;
      reading = true;
      try {
        const now = await window.electronAPI.getSessionNames();
        if (stopped || !now) return;
        const titles = changedNames(seen.current, now);
        seen.current = now;
        if (titles) apply.current({ titles });
      } catch {
        // the next read tries again
      } finally {
        reading = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), LIVE_NAMES_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [opts.active]);
};
