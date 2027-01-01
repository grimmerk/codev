/**
 * The state behind the Sessions side panel: on / off, shown / hidden, its
 * width, and which session it shows. switcher-ui.tsx calls this once and
 * places `SessionPanel` (SessionPanel.tsx) beside the list; the rules are in
 * panel-layout.ts and panel-selection.ts, both pure.
 */
import { holderOf, keyboardGoal } from '../answer-question/keyboard';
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
  tooNarrowMessage,
} from './panel-layout';
import type { ConversationHandle } from '../session-conversation-ui';
import type { ReadingPlace } from './panel-view';
import { followSelection, NOTHING_SHOWN, ShownSession, stepIndex } from './panel-selection';

/** A reply that was refused after the panel had moved on. */
export interface Undelivered {
  sessionId: string;
  title: string;
  message: string;
  /** It arrived, or may have: do not say that it was not sent. */
  unsure: boolean;
  /** Something to know about a reply that arrived; it never takes the place of a refusal. */
  note?: true;
}

export interface PanelRowLike {
  sessionId?: string;
  accountLabel?: string;
  __liveOrphan?: boolean;
}

/**
 * Is this the row of that session? Two accounts can have a session with one
 * id: that is another one. A label that only one side has says nothing.
 */
export const isRowOf = (row: PanelRowLike | null | undefined, target: { sessionId: string; accountLabel?: string }): boolean =>
  !!row &&
  row.sessionId === target.sessionId &&
  !row.__liveOrphan &&
  (!row.accountLabel || !target.accountLabel || row.accountLabel === target.accountLabel);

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
  /** From the open ⌘O view to the panel: same session, place and draft. */
  takeConversation: () => void;
  /** The search is about to be cleared by the app, not by the person: keep the session. False when not visible. */
  keepSession: () => boolean;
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
  /** Show a session, also one that the list does not, with the keys in its reply box. */
  replyTo: (target: ConversationHandle['target']) => void;
  replyFocused: () => void;
  /** Kept here, not in the panel: a refusal must outlive hiding it. */
  undelivered: Undelivered[];
  setUndelivered: React.Dispatch<React.SetStateAction<Undelivered[]>>;
  scrollerRef: React.MutableRefObject<HTMLDivElement | null>;
  /** Where ⌘O was read; the panel's view takes it when it opens. */
  placeRef: React.MutableRefObject<ReadingPlace | null>;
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
  /** The ⌘O view, while it is open. */
  conversationRef: React.MutableRefObject<ConversationHandle | null>;
  /** A row for a session the list does not show (⌘O outlives its row). */
  rowFor: (target: ConversationHandle['target']) => Row;
  /** Scroll the list to a row. */
  reveal: (index: number) => void;
  notify: (message: string) => void;
}): SessionPanelState<Row> => {
  const { rows, selectedIndex, scope } = opts;
  const [enabled, setEnabled] = useState(() => readPanelSetting(window.localStorage));
  const [shown, setShown] = useState(() => readPanelShown(window.localStorage));
  const [wanted, setWanted] = useState(() => readPanelWidth(window.localStorage));
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [replyRequest, setReplyRequest] = useState(0);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const placeRef = useRef<ReadingPlace | null>(null);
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
  const keepRef = useRef(false);
  let next = NOTHING_SHOWN;
  let row: Row | null = null;
  if (visible) {
    // Two accounts can have a session with one id. The shown one keeps its key,
    // and the other's row gets one of its own: a held session never becomes it.
    const last = lastRowRef.current;
    const shownId = shownRef.current.id;
    const ids = rows.map((r) => {
      if (r.__liveOrphan || !r.sessionId) return null;
      if (!shownId || last?.sessionId !== r.sessionId) return r.sessionId;
      return !r.accountLabel || !last.accountLabel || r.accountLabel === last.accountLabel ? shownId : `${r.accountLabel}/${r.sessionId}`;
    });
    const was = keepRef.current ? { ...shownRef.current, scope } : shownRef.current;
    next = followSelection(was, {
      index: selectedIndex,
      scope,
      picked:
        keepRef.current ||
        opts.pickedIndexRef.current === selectedIndex || engagedRef.current === shownRef.current.id,
      ids,
    });
    row = next.held ? lastRowRef.current : next.id ? rows[next.index] : null;
  }
  useLayoutEffect(() => {
    shownRef.current = next;
    if (!next.held) lastRowRef.current = row;
    if (engagedRef.current !== next.id) engagedRef.current = null;
    if (keepRef.current) {
      keepRef.current = false;
      opts.pickedIndexRef.current = next.index;
    }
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
    if (!layout.fits) {
      // Wanted, so it shows as soon as there is room.
      if (!shown) setShownStored(true);
      opts.notify(tooNarrowMessage(windowWidth));
      return;
    }
    // Hiding it while its box has the focus must not leave the keys nowhere.
    if (visible && document.activeElement?.closest('[data-session-panel]')) opts.searchBoxRef.current?.focus();
    setShownStored(!shown);
  };

  const showSession = (target: ConversationHandle['target']) => {
    const id = target.sessionId;
    const isIt = (r?: Row | null) => isRowOf(r, target);
    if (visible && next.id === id && isIt(row)) return;
    const index = isIt(rows[selectedIndex]) ? selectedIndex : rows.findIndex(isIt);
    if (index < 0) {
      shownRef.current = { index: -1, id, scope, held: true, heldIndex: Math.max(0, selectedIndex) };
      lastRowRef.current = opts.rowFor(target);
    }
    opts.pickedIndexRef.current = index;
    opts.setSelectedIndex(index);
    if (index >= 0) opts.reveal(index);
  };

  const takeConversation = () => {
    const view = opts.conversationRef.current;
    if (!view) return;
    if (!layout.fits) return view.notify(tooNarrowMessage(windowWidth));
    placeRef.current = view.place();
    showSession(view.target);
    if (!shown) setShownStored(true);
    const draft = view.hasDraft();
    view.close();
    // Someone who was writing goes on writing.
    if (draft) setReplyRequest(Date.now());
  };

  // One listener, ahead of React's: the keys work from the search box and
  // from the panel, without a branch in the search box's own handler.
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  /** Another app was in front, no key and no press of the mouse came since, and the person had not been writing an own answer. */
  const wasAway = useRef(false);
  keysRef.current = (e) => {
    if (!opts.onSessionsTab) return;
    const isToggle = e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'p';
    if (isToggle && opts.conversationRef.current && !opts.conversationRef.current.isCovered()) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) takeConversation();
      return;
    }
    if (opts.keysBlocked()) return;
    const t = e.target as HTMLElement | null;
    const inPanel = !!t?.closest?.('[data-session-panel]');
    if (!inPanel && t !== opts.searchBoxRef.current && t !== document.body) return;
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (isToggle) {
      take();
      if (!e.repeat) toggle();
      return;
    }
    // The arrows walk the list from an empty reply box (they do nothing in
    // it), from the messages a question left the keys on, and after a click
    // that selected text in the panel, which leaves the focus on the page.
    const leads = (t === document.body || inPanel) && keyboardGoal('panel', holderOf(t), { what: 'arrow in the panel' }) === 'sessions';
    const plain = !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.isComposing;
    if (visible && leads && plain && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      take();
      const box = opts.searchBoxRef.current;
      box?.focus();
      box?.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, code: e.code, bubbles: true, cancelable: true }));
      return;
    }
    const letter = /^\p{L}$/u.test(e.key) && !e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing;
    if (visible && inPanel && letter && wasAway.current && keyboardGoal('panel', holderOf(t), { what: 'letter after another app' }) === 'sessions') {
      // Not prevented: the box that has the focus by now gets the letter.
      e.stopPropagation();
      opts.searchBoxRef.current?.focus();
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
    const onKey = (e: KeyboardEvent) => {
      keysRef.current(e);
      // The first key tells what the person is at: after a number or ↩, meant for a question, letters are no search.
      if (!['Shift', 'Meta', 'Control', 'Alt', 'CapsLock', 'Fn'].includes(e.key)) wasAway.current = false;
    };
    const onBlur = () => {
      wasAway.current = holderOf(document.activeElement) !== 'own text';
    };
    const onPress = () => {
      wasAway.current = false;
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointerdown', onPress, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerdown', onPress, true);
    };
  }, [enabled]);

  return {
    enabled,
    visible,
    tooNarrow: enabled && shown && !layout.fits,
    width: layout.width,
    row,
    held: next.held,
    toggle,
    takeConversation,
    keepSession: () => {
      if (visible && shownRef.current.id) keepRef.current = true;
      return keepRef.current;
    },
    toggleFromPalette: () => {
      if (enabled) return toggle();
      store(window.localStorage, PANEL_SETTING_KEY, 'on');
      setShownStored(true);
      if (!layout.fits) opts.notify(tooNarrowMessage(windowWidth));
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
    replyTo: (target) => {
      showSession(target);
      setReplyRequest(Date.now());
    },
    replyFocused: () => setReplyRequest(0),
    undelivered,
    setUndelivered,
    scrollerRef,
    placeRef,
  };
};
