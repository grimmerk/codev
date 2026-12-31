/**
 * State of "Waiting for you" (waiting-view.ts). The scan runs only while the
 * view is open in a window on screen: when it opens, when a session's status
 * changes, when the window comes back, and on request; never on a timer, never
 * two at once.
 */
import { useEffect, useRef, useState } from 'react';

import { countUse } from '../count-use';
import { askOf, composeWaiting, itemKey, limitKey, WaitingAnswer, WaitingFolds, WaitingItem, WaitingView } from './waiting-view';

export const WAITING_SETTING_KEY = 'codev-waiting-view';
export const WAITING_SETTING_EVENT = 'codev-waiting-view-changed';

/** A turn that ends changes several statuses; and one scan takes a second or two. */
export const SETTLE_MS = 1500;
export const MIN_GAP_MS = 10_000;

const CLOSED: WaitingFolds = { old: false, away: false, limits: new Set() };
const unfolded = (items: WaitingItem[]): WaitingFolds => ({ old: true, away: true, limits: new Set(items.flatMap((i) => [limitKey(i.session.account, true), limitKey(i.session.account, false)])) });

export interface WaitingApi {
  scan: () => Promise<WaitingAnswer>;
  setAway: (item: { key: string; kind: string; since: string }, on: boolean) => Promise<void>;
}

/** The chip is there unless it was turned off. */
export const readWaitingSetting = (): boolean => {
  try {
    return window.localStorage.getItem(WAITING_SETTING_KEY) !== 'off';
  } catch {
    return true;
  }
};

export const useWaitingView = (
  api: WaitingApi,
  facts: {
    onSessionsTab: boolean;
    /** Changes when a session's status does, or the window comes back. */
    changeKey: string;
    /** The other scopes. One of them switched while this is open: the person went there. */
    scopeKey: string;
    /** While searching nothing is folded: a search that skips the folds says "nothing" of what is there. */
    searching: boolean;
    /** The pause between two looks, when it is not MIN_GAP_MS. */
    minGapMs?: number;
  },
) => {
  const gap = facts.minGapMs ?? MIN_GAP_MS;
  const [chip, setChip] = useState(readWaitingSetting);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<WaitingItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  /** A put-away that was not saved. */
  const [note, setNote] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [checkedAt, setCheckedAt] = useState(0);
  const [lookedAt, setLookedAt] = useState(0);
  const [folds, setFolds] = useState(CLOSED);
  const busy = useRef(false);
  const again = useRef(false);
  const lastEnd = useRef(0);

  useEffect(() => {
    const onChange = (e: Event) => setChip((e as CustomEvent<boolean>).detail === true);
    window.addEventListener(WAITING_SETTING_EVENT, onChange);
    return () => window.removeEventListener(WAITING_SETTING_EVENT, onChange);
  }, []);

  const scan = async () => {
    if (busy.current) {
      again.current = true; // what changed meanwhile may not be in the answer
      return;
    }
    busy.current = true;
    setScanning(true);
    const begun = Date.now();
    const answer = await api.scan().catch((): WaitingAnswer => ({ ok: false, message: 'the request failed' }));
    if (answer.ok === true) {
      setItems(answer.items);
      setWarnings(answer.warnings);
      setError(null);
      setCheckedAt(Date.now());
      setLookedAt(begun);
    } else setError(answer.message); // the last answer stays on screen, marked as old
    busy.current = false;
    lastEnd.current = Date.now();
    setScanning(false);
  };

  useEffect(() => {
    if (open) countUse('waiting.open');
  }, [open]);

  const active = open && facts.onSessionsTab;
  const lastScope = useRef(facts.scopeKey);
  useEffect(() => {
    if (lastScope.current === facts.scopeKey) return;
    lastScope.current = facts.scopeKey;
    setOpen(false);
  }, [facts.scopeKey]);
  // A hidden window is not looked at. It scans when it comes back (changeKey).
  const scanIfSeen = () => {
    if (!document.hidden) void scan();
  };
  const first = useRef(true);
  useEffect(() => {
    if (!active) {
      first.current = true;
      return undefined;
    }
    const settle = first.current ? 0 : SETTLE_MS;
    first.current = false;
    // During a look: once more after it, with the pause (the effect below).
    if (busy.current) {
      again.current = true;
      return undefined;
    }
    // Opened again at once, it shows the last answer meanwhile.
    const wait = Math.max(settle, lastEnd.current + gap - Date.now());
    const timer = setTimeout(scanIfSeen, wait);
    return () => clearTimeout(timer);
  }, [active, facts.changeKey]);
  // A change during a scan: once more, after the same pause.
  useEffect(() => {
    if (scanning || !again.current || !active) return undefined;
    again.current = false;
    const timer = setTimeout(scanIfSeen, gap);
    return () => clearTimeout(timer);
  }, [scanning, active]);

  /** This question of this session: a newer one of the same session is another. */
  const isSame = (a: WaitingItem, b: WaitingItem) => itemKey(a) === itemKey(b) && askOf(a) === askOf(b) && a.since === b.since;
  const mark = (item: WaitingItem, putAway: boolean) =>
    setItems((list) => list?.map((i) => (isSame(i, item) ? { ...i, putAway } : i)) ?? null);
  /** Away until the session says something new, or back again. */
  const setAway = (item: WaitingItem, on: boolean) => {
    if (!item.since) return;
    setNote(null);
    mark(item, on);
    // A look on its way may have read the store before this.
    if (busy.current) again.current = true;
    void api.setAway({ key: itemKey(item), kind: askOf(item), since: item.since }, on).catch(() => {
      mark(item, !on);
      setNote('Not saved, so it is back as it was');
    });
  };

  const view: WaitingView | null = active && items ? composeWaiting(items, facts.searching ? unfolded(items) : folds, Date.now()) : null;
  return {
    /** The chip is in the row of scopes (the setting), or the view is on. */
    showChip: chip || open,
    active,
    view,
    /** Nothing has been read yet. */
    loading: active && !items && !error,
    error,
    warnings,
    note,
    scanning,
    checkedAt,
    /** When the look that found these items began: a session that changed since may say something else. */
    lookedAt,
    /** All of them, folded or not, also while the list is not open. */
    items,
    folds,
    setFolds,
    /** The search looks at everything, so no fold can be opened or closed. */
    searching: facts.searching,
    toggle: () => {
      setFolds(CLOSED);
      setOpen((o) => !o);
    },
    /** However it is opened, it begins folded: what was unfolded last time would look like new sessions. */
    show: () => {
      if (!open) setFolds(CLOSED);
      setOpen(true);
    },
    leave: () => setOpen(false),
    refresh: () => void scan(),
    setAway,
    /** An item was put away, or taken back, in another view, which saves it. */
    markAway: mark,
  };
};

export type WaitingViewState = ReturnType<typeof useWaitingView>;

export const waitingEmptyMessage = (w: Pick<WaitingViewState, 'loading' | 'error' | 'view'>, searching: boolean): string =>
  w.loading
    ? 'Looking at every running session…'
    : searching
      ? 'No waiting session matches'
      : w.error && !w.view
        ? 'The list could not be read — the reason is above'
        : w.view && w.view.old + w.view.away + w.view.limits.length > 0
          ? 'Nothing else is waiting for you: the rest is folded, above'
          : 'No session is waiting for you';
