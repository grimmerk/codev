/**
 * The state behind the Sessions side panel: on / off, shown / hidden, its
 * width, and which session it shows. switcher-ui.tsx calls this once and
 * places `SessionPanel` (SessionPanel.tsx) beside the list; the rules are in
 * panel-layout.ts and panel-selection.ts, both pure.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  PANEL_SETTING_EVENT,
  PANEL_SETTING_KEY,
  PANEL_SHOWN_KEY,
  PANEL_WIDTH_KEY,
  panelLayout,
  readPanelSetting,
  readPanelShown,
  readPanelWidth,
  store,
} from './panel-layout';
import { followSelection, NOTHING_SHOWN, ShownSession, stepIndex } from './panel-selection';

/** A reply that was refused after the panel had moved on. */
export interface Undelivered {
  sessionId: string;
  title: string;
  message: string;
}

export interface PanelRowLike {
  sessionId?: string;
  __liveOrphan?: boolean;
}

export interface SessionPanelState<Row> {
  /** The setting is on: the button and the key exist. */
  enabled: boolean;
  /** Enabled, not hidden, and the window is wide enough: the panel is drawn. */
  visible: boolean;
  /** Enabled and not hidden, but the window is too narrow. */
  tooNarrow: boolean;
  width: number;
  /** The row on the panel: the selected one, or one that left the list. */
  row: Row | null;
  /** That row is no longer in the list. */
  held: boolean;
  toggle: () => void;
  /** Turn the setting on and show the panel, or hide it (the palette's command). */
  toggleFromPalette: () => void;
  setWidth: (px: number | null, done: boolean) => void;
  /** Where ↑ (-1) or ↓ (1) goes from `index`. */
  step: (index: number, delta: 1 | -1) => number;
  /** The person is writing to the shown session: a new search result may not replace it. */
  engage: () => void;
  /** Counts the requests to reply; 0 before the first. */
  replyRequest: number;
  requestReply: () => void;
  replyFocused: () => void;
  /** Kept here, not in the panel: a refusal must outlive hiding it. */
  undelivered: Undelivered[];
  setUndelivered: React.Dispatch<React.SetStateAction<Undelivered[]>>;
  scrollerRef: React.MutableRefObject<HTMLDivElement | null>;
}

export const useSessionPanel = <Row extends PanelRowLike>(opts: {
  onSessionsTab: boolean;
  rows: readonly Row[];
  selectedIndex: number;
  setSelectedIndex: (index: number) => void;
  /** Read at render: did ↑↓ or a click choose this position? */
  pickedIndexRef: React.MutableRefObject<number>;
  /** The search text and the chips, as one string. */
  scope: string;
  /** A dialog or menu is open: the panel's keys are not ours. */
  keysBlocked: () => boolean;
  /** The search box, the only other place the panel's keys work from. */
  searchBoxRef: React.MutableRefObject<HTMLInputElement | null>;
}): SessionPanelState<Row> => {
  const { rows, selectedIndex, scope } = opts;
  const [enabled, setEnabled] = useState(() => readPanelSetting(window.localStorage));
  const [shown, setShown] = useState(() => readPanelShown(window.localStorage));
  const [wanted, setWanted] = useState(() => readPanelWidth(window.localStorage));
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [replyRequest, setReplyRequest] = useState(0);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [undelivered, setUndelivered] = useState<Undelivered[]>([]);

  useEffect(() => {
    const onSetting = (e: Event) => {
      setEnabled((e as CustomEvent<boolean>).detail === true);
      setShown(readPanelShown(window.localStorage));
    };
    window.addEventListener(PANEL_SETTING_EVENT, onSetting);
    return () => window.removeEventListener(PANEL_SETTING_EVENT, onSetting);
  }, []);
  // Off: no listener, so a resize renders nothing it did not before.
  useEffect(() => {
    if (!enabled) return;
    const onResize = () => setWindowWidth(window.innerWidth);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [enabled]);

  const layout = panelLayout(windowWidth, wanted);
  const visible = enabled && shown && layout.fits && opts.onSessionsTab;

  // Which session. Decided while rendering, so the panel never gets the
  // wrong session for one commit (it would unmount the reply box); the
  // selection and the record of it are written in the layout effect.
  const shownRef = useRef<ShownSession>(NOTHING_SHOWN);
  const lastRowRef = useRef<Row | null>(null);
  const engagedRef = useRef<string | null>(null);
  let next = NOTHING_SHOWN;
  let row: Row | null = null;
  if (visible) {
    const ids = rows.map((r) => (r.__liveOrphan ? null : r.sessionId || null));
    next = followSelection(shownRef.current, {
      index: selectedIndex,
      scope,
      picked:
        opts.pickedIndexRef.current === selectedIndex || engagedRef.current === shownRef.current.id,
      ids,
    });
    row = next.held ? lastRowRef.current : next.id ? rows[next.index] : null;
  }
  useLayoutEffect(() => {
    shownRef.current = next;
    if (!next.held) lastRowRef.current = row;
    if (engagedRef.current !== next.id) engagedRef.current = null;
    if (visible && next.index !== selectedIndex) {
      // Still the row the person chose, at its new place.
      if (opts.pickedIndexRef.current === selectedIndex) opts.pickedIndexRef.current = next.index;
      opts.setSelectedIndex(next.index);
    }
  });

  const setShownStored = (value: boolean) => {
    store(window.localStorage, PANEL_SHOWN_KEY, value ? '1' : '0');
    setShown(value);
  };
  const toggle = () => {
    // Hiding it while its box has the focus must not leave the keys nowhere.
    if (visible && document.activeElement?.closest('[data-session-panel]')) opts.searchBoxRef.current?.focus();
    setShownStored(!shown);
  };

  // One listener, ahead of React's: the keys work from the search box and
  // from the panel, without a branch in the search box's own handler.
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keysRef.current = (e) => {
    if (!opts.onSessionsTab || opts.keysBlocked()) return;
    const t = e.target as HTMLElement | null;
    const inPanel = !!t?.closest?.('[data-session-panel]');
    if (!inPanel && t !== opts.searchBoxRef.current && t !== document.body) return;
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'p') {
      take();
      if (!e.repeat) toggle();
      return;
    }
    // The arrows walk the list from an empty reply box (they do nothing in
    // it), and after a click that selected text in the panel, which leaves
    // the focus on the page.
    const nowhere = t === document.body || (inPanel && (t as HTMLTextAreaElement).value === '');
    const plain = !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.isComposing;
    if (visible && nowhere && plain && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      take();
      const box = opts.searchBoxRef.current;
      box?.focus();
      box?.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, code: e.code, bubbles: true, cancelable: true }));
      return;
    }
    const plainAlt = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
    if (!visible || inPanel || !plainAlt || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    take();
    const el = scrollerRef.current;
    if (el) el.scrollBy({ top: (e.key === 'ArrowDown' ? 1 : -1) * el.clientHeight * 0.8 });
  };
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => keysRef.current(e);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled]);

  return {
    enabled,
    visible,
    tooNarrow: enabled && shown && !layout.fits,
    width: layout.width,
    row,
    held: next.held,
    toggle,
    toggleFromPalette: () => {
      if (enabled) return toggle();
      store(window.localStorage, PANEL_SETTING_KEY, 'on');
      setShownStored(true);
      window.dispatchEvent(new CustomEvent(PANEL_SETTING_EVENT, { detail: true }));
    },
    setWidth: (px, done) => {
      setWanted(px);
      if (done) store(window.localStorage, PANEL_WIDTH_KEY, px === null ? '' : String(Math.round(px)));
    },
    step: (index, delta) => stepIndex(visible ? shownRef.current : null, index, delta, rows.length),
    engage: () => {
      engagedRef.current = shownRef.current.id;
    },
    replyRequest,
    requestReply: () => setReplyRequest(Date.now()),
    replyFocused: () => setReplyRequest(0),
    undelivered,
    setUndelivered,
    scrollerRef,
  };
};
