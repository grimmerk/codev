/**
 * State of "Since you were away" (away-view.ts). It looks when it is opened,
 * when another time is chosen, on request, and when the window comes back after
 * more than two minutes; never on a timer, never two at once: one look reads
 * the transcripts of everything that ran since then.
 */
import { useEffect, useRef, useState } from 'react';

import { Answer, AwayPulls, AwaySessions, AwayView, composeAway } from './away-view';

export const AWAY_SETTING_KEY = 'codev-away-view';
export const AWAY_SETTING_EVENT = 'codev-away-view-changed';

/** When the window comes back, an answer this young is shown as it is. */
export const FRESH_MS = 2 * 60_000;

/** `null`: the last break. The others are what `--since` takes. */
export const CHOICES: readonly { since: string | null; label: string }[] = [
  { since: null, label: 'last break' },
  { since: '4h', label: '4 h' },
  { since: '12h', label: '12 h' },
  { since: '24h', label: '24 h' },
];

export interface AwayApi {
  sessions: (since: string | null) => Promise<Answer<AwaySessions>>;
  pulls: (since: string | null) => Promise<Answer<AwayPulls>>;
}

/** Off until it is turned on: the command palette opens the view without it. */
export const readAwaySetting = (): boolean => {
  try {
    return window.localStorage.getItem(AWAY_SETTING_KEY) === 'on';
  } catch {
    return false;
  }
};

export const useAwayView = (
  api: AwayApi,
  facts: {
    onSessionsTab: boolean;
    /** Changes when the window comes back. */
    shownKey: unknown;
    /** The other scopes. One of them switched while this is open: the person went there. */
    scopeKey: string;
    /** While searching nothing is folded. */
    searching: boolean;
  },
) => {
  const [chip, setChip] = useState(readAwaySetting);
  const [open, setOpen] = useState(false);
  const [since, setSince] = useState<string | null>(null);
  const [report, setReport] = useState<AwaySessions | null>(null);
  const [pulls, setPulls] = useState<AwayPulls | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pullsError, setPullsError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [showSeen, setShowSeen] = useState(false);
  const busy = useRef(false);
  const lastEnd = useRef(0);
  /** The time wanted now: an answer for another one is not shown. */
  const wanted = useRef<string | null>(null);
  const again = useRef(false);

  useEffect(() => {
    const onChange = (e: Event) => setChip((e as CustomEvent<boolean>).detail === true);
    window.addEventListener(AWAY_SETTING_EVENT, onChange);
    return () => window.removeEventListener(AWAY_SETTING_EVENT, onChange);
  }, []);

  const look = async (): Promise<void> => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    setScanning(true);
    do {
      again.current = false;
      const asked = wanted.current;
      const lost = { ok: false as const, message: 'the request failed' };
      const current = () => wanted.current === asked;
      await Promise.all([
        api.sessions(asked).catch((): Answer<AwaySessions> => lost).then((a) => {
          if (!current()) return;
          if (a.ok === true) {
            setReport(a.value);
            setError(null);
          } else setError(a.message); // the last answer stays on screen, marked as old
        }),
        api.pulls(asked).catch((): Answer<AwayPulls> => lost).then((a) => {
          if (!current()) return;
          if (a.ok === true) {
            setPulls(a.value);
            setPullsError(null);
          } else setPullsError(a.message);
        }),
      ]);
    } while (again.current);
    busy.current = false;
    lastEnd.current = Date.now();
    setScanning(false);
  };

  const active = open && facts.onSessionsTab;
  const lastScope = useRef(facts.scopeKey);
  useEffect(() => {
    if (lastScope.current === facts.scopeKey) return;
    lastScope.current = facts.scopeKey;
    setOpen(false);
  }, [facts.scopeKey]);
  useEffect(() => {
    if (active && !document.hidden && Date.now() - lastEnd.current > FRESH_MS) void look();
  }, [active, facts.shownKey]);

  const choose = (next: string | null): void => {
    if (next === wanted.current) return;
    wanted.current = next;
    setSince(next);
    // Those of another time would be wrong under the new one.
    setReport(null);
    setPulls(null);
    setError(null);
    setPullsError(null);
    void look();
  };

  const view: AwayView | null = active && report ? composeAway(report, pulls?.prs ?? null, showSeen || facts.searching) : null;
  return {
    /** The chip is in the row of scopes (the setting), or the view is on. */
    showChip: chip || open,
    active,
    view,
    report,
    /** Null while GitHub has not answered. */
    pulls: pulls?.prs ?? null,
    loading: active && !report && !error,
    error,
    pullsError,
    warnings: [...(report?.warnings ?? []), ...(pulls?.warnings ?? [])],
    scanning,
    since,
    choose,
    showSeen,
    setShowSeen,
    searching: facts.searching,
    toggle: () => setOpen((o) => !o),
    show: () => setOpen(true),
    leave: () => setOpen(false),
    refresh: () => void look(),
  };
};

export type AwayViewState = ReturnType<typeof useAwayView>;

export const awayEmptyMessage = (w: Pick<AwayViewState, 'loading' | 'error' | 'view'>, searching: boolean): string =>
  w.loading
    ? 'Reading what happened…'
    : searching
      ? 'Nothing that happened matches'
      : w.error && !w.view
        ? 'It could not be read — the reason is above'
        : w.view && w.view.seen > 0
          ? 'Nothing else happened: in the others you have been, above'
          : 'No session did anything since then';
