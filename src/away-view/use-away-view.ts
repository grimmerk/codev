/**
 * State of "Since you were away" (away-view.ts). It looks when it is opened,
 * when another time is chosen, on request, and when the window comes back after
 * more than two minutes; never on a timer. One look reads the transcripts of
 * everything that ran since then, so a second one starts beside the first only
 * for another time, which the person waits for.
 */
import { useEffect, useRef, useState } from 'react';

import { Answer, AwayPulls, AwaySessions, AwayView, composeAway } from './away-view';

export const AWAY_SETTING_KEY = 'codev-away-view';
export const AWAY_SETTING_EVENT = 'codev-away-view-changed';

/** When the window comes back, an answer this young is shown as it is. */
export const FRESH_MS = 2 * 60_000;
/** Clicking through the times is one look, at the last of them. */
export const CHOOSE_MS = 250;
/** When GitHub cannot be asked, its last answer is shown this long, with its age. */
export const KEEP_PULLS_MS = 60 * 60_000;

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
  const [pulls, setPulls] = useState<{ value: AwayPulls; at: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pullsError, setPullsError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [showSeen, setShowSeen] = useState(false);
  const lastEnd = useRef(0);
  const wanted = useRef<string | null>(null);
  /** The newest look, 0 when none is under way: what an older one answers is not shown. */
  const current = useRef(0);
  const looks = useRef(0);
  const chooseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onChange = (e: Event) => setChip((e as CustomEvent<boolean>).detail === true);
    window.addEventListener(AWAY_SETTING_EVENT, onChange);
    return () => window.removeEventListener(AWAY_SETTING_EVENT, onChange);
  }, []);

  const look = async (): Promise<void> => {
    const mine = ++looks.current;
    current.current = mine;
    setScanning(true);
    const asked = wanted.current;
    const lost = { ok: false as const, message: 'the request failed' };
    const isMine = () => current.current === mine;
    await Promise.all([
      api.sessions(asked).catch((): Answer<AwaySessions> => lost).then((a) => {
        if (!isMine()) return;
        if (a.ok === true) {
          setReport(a.value);
          setError(null);
        } else setError(a.message); // the last answer stays on screen, marked as old
      }),
      api.pulls(asked).catch((): Answer<AwayPulls> => lost).then((a) => {
        if (!isMine()) return;
        if (a.ok === true) {
          setPulls({ value: a.value, at: Date.now() });
          setPullsError(null);
        } else setPullsError(a.message);
      }),
    ]);
    if (!isMine()) return;
    current.current = 0;
    lastEnd.current = Date.now();
    setScanning(false);
  };
  /** For the same time as the look under way there is nothing to gain from another. */
  const lookUnlessBusy = (): void => {
    if (!current.current) void look();
  };

  const active = open && facts.onSessionsTab;
  const lastScope = useRef(facts.scopeKey);
  useEffect(() => {
    if (lastScope.current === facts.scopeKey) return;
    lastScope.current = facts.scopeKey;
    setOpen(false);
  }, [facts.scopeKey]);
  useEffect(() => {
    if (active && !document.hidden && Date.now() - lastEnd.current > FRESH_MS) lookUnlessBusy();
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
    setScanning(true);
    // From here on the look under way is an old one, and nothing else starts one.
    current.current = ++looks.current;
    if (chooseTimer.current) clearTimeout(chooseTimer.current);
    chooseTimer.current = setTimeout(() => {
      if (document.hidden) return dropChoice();
      chooseTimer.current = null;
      void look();
    }, CHOOSE_MS);
  };
  /** Left before the look of a chosen time began: none is made, and the next opening looks. */
  const dropChoice = (): void => {
    if (!chooseTimer.current) return;
    clearTimeout(chooseTimer.current);
    chooseTimer.current = null;
    current.current = 0;
    lastEnd.current = 0;
    setScanning(false);
  };
  useEffect(() => {
    if (!active) dropChoice();
  }, [active]);
  useEffect(() => () => void (chooseTimer.current && clearTimeout(chooseTimer.current)), []);

  const known = pulls && (!pullsError || Date.now() - pulls.at < KEEP_PULLS_MS) ? pulls : null;
  const view: AwayView | null = active && (report || known) ? composeAway(report, known?.value.prs ?? null, showSeen || facts.searching) : null;
  return {
    /** The chip is in the row of scopes (the setting), or the view is on. */
    showChip: chip || open,
    active,
    view,
    report,
    /** Null while GitHub has not answered. */
    pulls: known?.value.prs ?? null,
    /** Epoch ms of that answer, when a later question to GitHub failed; else 0. */
    pullsFrom: known && pullsError ? known.at : 0,
    loading: active && !report && !error,
    error,
    pullsError,
    warnings: [...(report?.warnings ?? []), ...(known?.value.warnings ?? [])],
    scanning,
    since,
    choose,
    showSeen,
    setShowSeen,
    searching: facts.searching,
    toggle: () => setOpen((o) => !o),
    show: () => setOpen(true),
    leave: () => setOpen(false),
    refresh: lookUnlessBusy,
  };
};

export type AwayViewState = ReturnType<typeof useAwayView>;

export const awayEmptyMessage = (w: Pick<AwayViewState, 'loading' | 'error' | 'report' | 'view'>, searching: boolean): string =>
  w.loading
    ? 'Reading what happened…'
    : searching
      ? 'Nothing that happened matches'
      : w.error && !w.report
        ? 'It could not be read — the reason is above'
        : w.view && w.view.seen > 0
          ? 'Nothing else happened: in the others you have been, above'
          : 'No session did anything since then';
