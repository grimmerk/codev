/**
 * The states of the user's pull requests, for the badge on a row and in the
 * side panel (pull-mark.ts). Off by default: it asks GitHub. When it is on it
 * asks when the Sessions tab is on screen and the last answer is over five
 * minutes old; never on a timer, never two at once. A question that fails
 * keeps the last answer for an hour, then the badges say nothing again.
 */
import { useEffect, useRef, useState } from 'react';

import type { Answer, AwayPull, AwayPulls } from '../away-view/away-view';
import { PullMark, pullKey, pullMark } from './pull-mark';

export const PULL_SETTING_KEY = 'codev-pull-state';
export const PULL_SETTING_EVENT = 'codev-pull-state-changed';

export const ASK_AGAIN_MS = 5 * 60_000;
export const KEEP_MS = 60 * 60_000;
/** Open ones are always read; merged and closed ones this far back. */
const SINCE = '7d';

export const readPullSetting = (): boolean => {
  try {
    return window.localStorage.getItem(PULL_SETTING_KEY) === 'on';
  } catch {
    return false;
  }
};

export const usePullStates = (
  ask: (since: string) => Promise<Answer<AwayPulls>>,
  facts: { onSessionsTab: boolean; /** Changes when the window comes back. */ shownKey: unknown },
): ((url: string | undefined) => PullMark | null) => {
  const [on, setOn] = useState(readPullSetting);
  const [known, setKnown] = useState<{ at: number; byKey: Map<string, AwayPull> } | null>(null);
  const busy = useRef(false);
  const lastTry = useRef(0);

  useEffect(() => {
    const onChange = (e: Event) => setOn((e as CustomEvent<boolean>).detail === true);
    window.addEventListener(PULL_SETTING_EVENT, onChange);
    return () => window.removeEventListener(PULL_SETTING_EVENT, onChange);
  }, []);

  useEffect(() => {
    if (!on || !facts.onSessionsTab || document.hidden || busy.current || Date.now() - lastTry.current < ASK_AGAIN_MS) return;
    busy.current = true;
    lastTry.current = Date.now();
    void ask(SINCE)
      .catch((): Answer<AwayPulls> => ({ ok: false, message: '' }))
      .then((a) => {
        busy.current = false;
        if (a.ok === true && a.value.prs) setKnown({ at: Date.now(), byKey: new Map(a.value.prs.map((p) => [pullKey(p.url), p])) });
      });
  }, [on, facts.onSessionsTab, facts.shownKey]);

  return (url) => {
    const now = Date.now();
    if (!on || !url || !known || now - known.at > KEEP_MS) return null;
    return pullMark(known.byKey.get(pullKey(url)), known.at, now);
  };
};
