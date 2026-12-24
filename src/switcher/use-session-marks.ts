/**
 * Pins, pin groups and hidden sessions: their state, what the user does with
 * them, and keeping them in step with the store.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5b). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { isClaudeRow } from '../session-list-view';
import { useEffect, useRef, useState } from 'react';
import type {
  Dispatch,
  MutableRefObject,
  RefObject,
  SetStateAction,
} from 'react';
import { cleanGroupName, groupKeyOf, groupNamesOf } from '../pin-groups';
import { ListViewSession } from '../session-list-view';
import type { PinSection } from '../session-list-view';
import type { GroupPrompt } from './PinGroupDialog';
import type { PinsUndo } from './SessionNotices';
import { PIN_GROUPS_COLLAPSED_KEY, UNPIN_ALL_UNDO_MS } from './constants';
import type { Enrichment, MarksState } from './types';

/** What useSessionMarksActions reads from one render of SwitcherApp. */
export interface UseSessionMarksActionsContext {
  reanchorSelectionRef: MutableRefObject<string | null>;
  suppressHoverSelection: (ms?: number) => void;
  setSessionMarks: Dispatch<SetStateAction<MarksState>>;
  sessionMarks: MarksState;
  hiddenSet: Set<string>;
  pinnedCollapsed: boolean;
  pinnedOnly: boolean;
  setPinnedCollapsed: Dispatch<SetStateAction<boolean>>;
  resetSelection: () => void;
  marksLoaded: boolean;
  hasPins: boolean;
  setPinnedOnly: Dispatch<SetStateAction<boolean>>;
  setConfirmUnpinAll: Dispatch<SetStateAction<boolean>>;
  showListsNotice: (text: string) => void;
  setPinsUndo: Dispatch<SetStateAction<PinsUndo | null>>;
  pinsUndo: PinsUndo | null;
  collapsedPinGroups: Set<string>;
  setCollapsedPinGroups: Dispatch<SetStateAction<Set<string>>>;
  sessionSearchRef: RefObject<HTMLInputElement>;
  setGroupPrompt: Dispatch<SetStateAction<GroupPrompt | null>>;
  groupPrompt: GroupPrompt | null;
  setConfirmGroupAction: Dispatch<
    SetStateAction<{ group: string; action: 'ungroup' | 'unpin' } | null>
  >;
  confirmGroupAction: { group: string; action: 'ungroup' | 'unpin' } | null;
}

/** What useSessionMarksSync reads from one render of SwitcherApp. */
export interface UseSessionMarksSyncContext {
  reanchorSelectionRef: MutableRefObject<string | null>;
  displayedSessions: ListViewSession[];
  setSelectedSessionIndex: Dispatch<SetStateAction<number>>;
  marksPushSeenRef: MutableRefObject<boolean>;
  setSessionMarks: Dispatch<SetStateAction<MarksState>>;
  setMarksLoaded: Dispatch<SetStateAction<boolean>>;
  suppressHoverSelection: (ms?: number) => void;
  allSessions: ListViewSession[];
  sessionMarks: MarksState;
  extraPinnedKeyRef: MutableRefObject<string>;
  extraPinnedSessionsRef: MutableRefObject<ListViewSession[]>;
  setExtraPinnedSessions: Dispatch<SetStateAction<ListViewSession[]>>;
  applyEnrichment: (enrichment: Enrichment) => void;
  setAssistantResponses: Dispatch<SetStateAction<Record<string, string>>>;
}

/** State and refs only, declared before the search filters that read them. */
export const useSessionMarksState = () => {
  // Pin/hide marks (PR-2), pushed from main via fs.watch on session-marks.json
  const [sessionMarks, setSessionMarks] = useState<{
    pins: Record<string, { pinnedAt: string; cwd: string; accountLabel?: string; group?: string | null }>;
    hidden: string[];
  }>({ pins: {}, hidden: [] });
  // False until the first getSessionMarks() response lands. Before that an
  // empty pin set means "not known yet", not "no pins".
  const [marksLoaded, setMarksLoaded] = useState(false);
  // Set by the first fs.watch push; makes the initial read's response stale.
  const marksPushSeenRef = useRef(false);
  const [pinnedCollapsed, setPinnedCollapsed] = useState(() => {
    try {
      return localStorage.getItem('codev-pinned-collapsed') === '1';
    } catch {
      return false;
    }
  });
  // Browse/search SCOPE: while on, only pinned sessions are listed and the
  // search box searches inside them. Independent of the collapse toggle, which
  // only decides whether pins are grouped at the top or left in time order.
  const [pinnedOnly, setPinnedOnly] = useState(() => {
    try {
      return localStorage.getItem('codev-pinned-only') === '1';
    } catch {
      return false;
    }
  });

  // Named pin groups folded under their sub-header (item 18), by name.
  // A name no pin carries any more is harmless here and simply never shown.
  const [collapsedPinGroups, setCollapsedPinGroups] = useState<Set<string>>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(PIN_GROUPS_COLLAPSED_KEY) || '[]');
      return new Set(Array.isArray(raw) ? raw.filter((x: unknown) => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  });
  // The "move to group" picker (⌘G, the row menu) and the group rename share
  // one dialog. `active` is the highlighted option (-1 = the typed name).
  const [groupPrompt, setGroupPrompt] = useState<
    | {
        mode: 'assign';
        session: { sessionId: string; project?: string; accountLabel?: string };
        pinned: boolean;
        current: string | null;
        name: string;
        active: number;
      }
    | { mode: 'rename'; from: string; name: string; active: number }
    | null
  >(null);
  // Group header actions armed by a first click (same two-step as unpin all).
  const [confirmGroupAction, setConfirmGroupAction] = useState<
    { group: string; action: 'ungroup' | 'unpin' } | null
  >(null);
  // Pinned sessions living outside the loaded list (fetched by id)
  const [extraPinnedSessions, setExtraPinnedSessions] = useState<
    ListViewSession[]
  >([]);
  // Mirrored into a ref: applySearchFilter runs from a debounced timeout and
  // from setState updaters, where reading React state gives the value captured
  // when the callback was created (the stale-closure trap this file has been
  // bitten by twice — see sessionSearchRef2).
  const extraPinnedSessionsRef = useRef<ListViewSession[]>([]);
  const extraPinnedKeyRef = useRef('');

  // "Unpin all" in the pinned header: armed by a first click (disarms by
  // itself after a few seconds), fired by the second. Then an Undo line holds
  // the removed pin records for a short while.
  const [confirmUnpinAll, setConfirmUnpinAll] = useState(false);
  const [pinsUndo, setPinsUndo] = useState<{
    removed: Record<string, { pinnedAt: string; cwd: string; accountLabel?: string; group: string | null }>;
    count: number;
    wasPinnedOnly: boolean;
  } | null>(null);

  // Keep the selection on the same session after pin/hide reshuffles the list
  const reanchorSelectionRef = useRef<string | null>(null);
  return {
    sessionMarks,
    setSessionMarks,
    marksLoaded,
    setMarksLoaded,
    marksPushSeenRef,
    pinnedCollapsed,
    setPinnedCollapsed,
    pinnedOnly,
    setPinnedOnly,
    collapsedPinGroups,
    setCollapsedPinGroups,
    groupPrompt,
    setGroupPrompt,
    confirmGroupAction,
    setConfirmGroupAction,
    extraPinnedSessions,
    setExtraPinnedSessions,
    extraPinnedSessionsRef,
    extraPinnedKeyRef,
    confirmUnpinAll,
    setConfirmUnpinAll,
    pinsUndo,
    setPinsUndo,
    reanchorSelectionRef,
  };
};

/** What the user does with pins, groups and hides, and the effects that remember the folds. */
export const useSessionMarksActions = (ctx: UseSessionMarksActionsContext) => {
  const {
    reanchorSelectionRef,
    suppressHoverSelection,
    setSessionMarks,
    sessionMarks,
    hiddenSet,
    pinnedCollapsed,
    pinnedOnly,
    setPinnedCollapsed,
    resetSelection,
    marksLoaded,
    hasPins,
    setPinnedOnly,
    setConfirmUnpinAll,
    showListsNotice,
    setPinsUndo,
    pinsUndo,
    collapsedPinGroups,
    setCollapsedPinGroups,
    sessionSearchRef,
    setGroupPrompt,
    groupPrompt,
    setConfirmGroupAction,
    confirmGroupAction,
  } = ctx;

  // Arm the re-anchor together with the marks update (same commit): arming at
  // toggle-call time let any unrelated render consume the ref before the list
  // actually reshuffled, leaving the selection on the wrong row again.
  const applyMarksResult = (r: any, reanchorSessionId?: string) => {
    if (r?.ok && r.marks) {
      if (reanchorSessionId) reanchorSelectionRef.current = reanchorSessionId;
      suppressHoverSelection();
      setSessionMarks({ pins: r.marks.pins || {}, hidden: r.marks.hidden || [] });
    }
  };
  const togglePin = (session: any) => {
    if (sessionMarks.pins[session.sessionId]) {
      window.electronAPI
        .unpinSession(session.sessionId)
        .then((r) => applyMarksResult(r, session.sessionId))
        .catch(() => {});
    } else {
      window.electronAPI
        .pinSession(session.sessionId, { cwd: session.project, accountLabel: session.accountLabel })
        .then((r) => applyMarksResult(r, session.sessionId))
        .catch(() => {});
    }
  };
  const toggleHide = (session: any) => {
    if (hiddenSet.has(session.sessionId)) {
      window.electronAPI
        .unhideSession(session.sessionId)
        .then((r) => applyMarksResult(r, session.sessionId))
        .catch(() => {});
    } else {
      window.electronAPI
        .hideSession(session.sessionId)
        .then((r) => applyMarksResult(r, session.sessionId))
        .catch(() => {});
    }
  };
  // Persist the two header toggles from effects, never from inside a state
  // updater: an updater must be pure (React is free to call it more than once),
  // and one effect owning each key means no second writer can disagree with it
  // about what is stored — the reset below just sets state and this follows.
  useEffect(() => {
    try {
      localStorage.setItem(
        'codev-pinned-collapsed',
        pinnedCollapsed ? '1' : '0',
      );
    } catch {
      // Best effort: a browsing preference is not worth failing a render over
      // (localStorage throws when the quota is full or storage is blocked).
      // The in-memory state stays correct; only the next launch forgets it.
    }
  }, [pinnedCollapsed]);
  useEffect(() => {
    try {
      localStorage.setItem('codev-pinned-only', pinnedOnly ? '1' : '0');
    } catch {
      // Best effort, same as above.
    }
  }, [pinnedOnly]);
  const togglePinnedCollapsed = () => {
    setPinnedCollapsed((prev) => !prev);
    // The list just changed length — reset the selection (the top row, or
    // none on an empty box), same as the minors fold collapse does.
    resetSelection();
  };
  // Pinned-only needs pins to mean anything, so an empty pin set must clear the
  // stored preference — otherwise the next pin, possibly weeks later, silently
  // collapses the list to that one row.
  //
  // Gated on the marks having actually loaded, not on having seen pins earlier
  // in this run: at mount the pin set is empty simply because the IPC load has
  // not landed, and an ungated `!hasPins` check would wipe a legitimately
  // stored preference. Watching for a non-empty → empty transition instead
  // would only cover the case where the last pin is removed while the app is
  // running, and miss the one where it is already gone at launch (a reset or
  // hand-edited marks file) — which is the same footgun, one restart later.
  useEffect(() => {
    if (!marksLoaded || hasPins || !pinnedOnly) return;
    setPinnedOnly(false);
  }, [marksLoaded, hasPins, pinnedOnly]);
  const togglePinnedOnly = () => {
    setPinnedOnly((prev) => !prev);
    resetSelection();
  };
  // Unpin every pinned session, every account, in one write — undoable for
  // UNPIN_ALL_UNDO_MS. The ids sent are the ones on screen when the user
  // confirmed; the store removes exactly those (a pin made meanwhile stays).
  const unpinAllArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinsUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armUnpinAll = () => {
    setConfirmUnpinAll(true);
    if (unpinAllArmTimerRef.current) clearTimeout(unpinAllArmTimerRef.current);
    unpinAllArmTimerRef.current = setTimeout(() => setConfirmUnpinAll(false), 4000);
  };
  const marksRefusal = (what: string, error?: string) =>
    error === 'marks store unreadable'
      ? `${what}: ~/.config/codev/session-marks.json cannot be read as-is — fix or remove it`
      : `${what}: ${error || 'unknown error'}`;
  const unpinAll = () => unpinSessionIds(Object.keys(sessionMarks.pins));
  // Shared by "unpin all" and a group's "unpin N": same write, same undo.
  const unpinSessionIds = async (ids: string[]) => {
    setConfirmUnpinAll(false);
    if (unpinAllArmTimerRef.current) clearTimeout(unpinAllArmTimerRef.current);
    if (ids.length === 0) return;
    const wasPinnedOnly = pinnedOnly;
    try {
      const r = await window.electronAPI.unpinSessions(ids);
      if (!r?.ok) {
        showListsNotice(marksRefusal('Not unpinned', r?.error));
        return;
      }
      applyMarksResult(r);
      resetSelection();
      const removed = r.removed ?? {};
      const count = Object.keys(removed).length;
      if (pinsUndoTimerRef.current) clearTimeout(pinsUndoTimerRef.current);
      if (count === 0) return;
      setPinsUndo({ removed, count, wasPinnedOnly });
      pinsUndoTimerRef.current = setTimeout(() => setPinsUndo(null), UNPIN_ALL_UNDO_MS);
    } catch {
      showListsNotice('Unpin all failed');
    }
  };
  const undoUnpinAll = async () => {
    const undo = pinsUndo;
    if (!undo) return;
    setPinsUndo(null);
    if (pinsUndoTimerRef.current) clearTimeout(pinsUndoTimerRef.current);
    try {
      const r = await window.electronAPI.restorePins(undo.removed);
      if (!r?.ok) {
        showListsNotice(marksRefusal('Pins not restored', r?.error));
        return;
      }
      applyMarksResult(r);
      // Emptying the pin set switched pinned-only off (see the effect
      // above); the undo puts that back too.
      if (undo.wasPinnedOnly) setPinnedOnly(true);
    } catch {
      showListsNotice('Restoring the pins failed');
    }
  };

  // --- Pin groups (item 18) ---
  // A group is the name each pin carries (see session-marks.ts); these
  // handlers rewrite names through three small IPC calls and never add or
  // remove a pin, except "pin to group" on an unpinned row, which pins.
  useEffect(() => {
    try {
      localStorage.setItem(PIN_GROUPS_COLLAPSED_KEY, JSON.stringify([...collapsedPinGroups]));
    } catch {
      // Best effort, same as the pinned toggles.
    }
  }, [collapsedPinGroups]);
  const pinGroupNames = groupNamesOf(sessionMarks.pins);
  const setPinGroupCollapsed = (group: string, collapsed: boolean) =>
    setCollapsedPinGroups((prev) => {
      if (prev.has(group) === collapsed) return prev;
      const next = new Set(prev);
      if (collapsed) next.add(group);
      else next.delete(group);
      return next;
    });
  const togglePinGroupCollapsed = (group: string) => {
    suppressHoverSelection();
    setPinGroupCollapsed(group, !collapsedPinGroups.has(group));
    // Rows above the selection may have folded away; same snap as the
    // pinned header's own toggle.
    resetSelection();
  };
  const refocusSearch = () => setTimeout(() => sessionSearchRef.current?.focus(), 0);
  const openGroupPicker = (session: {
    sessionId: string;
    project?: string;
    accountLabel?: string;
    __liveOrphan?: boolean;
    __listMember?: { accountLabel?: string };
  }) => {
    if (!session?.sessionId || !isClaudeRow(session)) return;
    const pin = sessionMarks.pins[session.sessionId];
    setGroupPrompt({
      mode: 'assign',
      session: {
        sessionId: session.sessionId,
        project: session.project,
        accountLabel: session.accountLabel ?? session.__listMember?.accountLabel,
      },
      pinned: !!pin,
      current: groupKeyOf(pin?.group),
      name: '',
      active: -1,
    });
  };
  const openRenamePinGroup = (group: string) =>
    setGroupPrompt({ mode: 'rename', from: group, name: group, active: -1 });
  // Closing unmounts the focused input; hand focus back to the search box
  // (the save-list dialog lesson: otherwise the arrow keys go nowhere).
  const closeGroupPrompt = () => {
    setGroupPrompt(null);
    refocusSearch();
  };
  /** The picker's choices: other groups matching what is typed, then "No group". */
  const groupPromptOptions = (
    p: NonNullable<typeof groupPrompt>,
  ): { label: string; value: string | null }[] => {
    if (p.mode !== 'assign') return [];
    const typed = p.name.trim().toLowerCase();
    const options: { label: string; value: string | null }[] = pinGroupNames
      .filter((g) => g !== p.current && (!typed || g.toLowerCase().includes(typed)))
      .map((g) => ({ label: g, value: g }));
    if (p.current) options.push({ label: 'No group', value: null });
    return options;
  };
  const groupChangeResult = (r: any, failure: string, reanchorId?: string): boolean => {
    if (!r?.ok) {
      showListsNotice(marksRefusal(failure, r?.error));
      return false;
    }
    applyMarksResult(r, reanchorId);
    return true;
  };
  /** Move one pin, unfolding the group it lands in so the row stays in view. */
  const movePinToGroup = async (sessionId: string, group: string | null) => {
    refocusSearch();
    try {
      const r = await window.electronAPI.setPinGroup([sessionId], group);
      if (!groupChangeResult(r, 'Group not changed', sessionId)) return;
      const landed = groupKeyOf(r.marks?.pins?.[sessionId]?.group);
      if (landed) setPinGroupCollapsed(landed, false);
    } catch {
      showListsNotice('Changing the group failed');
    }
  };
  const submitGroupPrompt = async (choice?: { value: string | null }) => {
    const p = groupPrompt;
    if (!p) return;
    closeGroupPrompt();
    try {
      if (p.mode === 'rename') {
        const to = cleanGroupName(p.name);
        if (!to || to === p.from) return;
        const r = await window.electronAPI.renamePinGroup(p.from, to);
        if (!groupChangeResult(r, 'Group not renamed')) return;
        // The fold follows the group to its new name (or the one it merged into).
        const landed =
          groupNamesOf(r.marks?.pins ?? {}).find((g) => g.toLowerCase() === to.toLowerCase()) ?? to;
        if (collapsedPinGroups.has(p.from)) {
          setPinGroupCollapsed(p.from, false);
          setPinGroupCollapsed(landed, true);
        }
        return;
      }
      const options = groupPromptOptions(p);
      const picked = choice ?? (p.active >= 0 ? options[p.active] : undefined);
      const group = picked ? picked.value : cleanGroupName(p.name);
      if (!p.pinned) {
        // Pin straight into the group, in one write.
        const r = await window.electronAPI.pinSession(p.session.sessionId, {
          cwd: p.session.project,
          accountLabel: p.session.accountLabel,
          ...(group ? { group } : {}),
        });
        if (!groupChangeResult(r, 'Not pinned', p.session.sessionId)) return;
        const landed = groupKeyOf(r.marks?.pins?.[p.session.sessionId]?.group);
        if (landed) setPinGroupCollapsed(landed, false);
        return;
      }
      if (group === p.current) return;
      await movePinToGroup(p.session.sessionId, group);
    } catch {
      showListsNotice('Changing the group failed');
    }
  };
  // A group header's "ungroup" and "unpin N": armed by a first click, fired by
  // the second, disarmed by themselves after a few seconds (as unpin all).
  const groupActionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armGroupAction = (group: string, action: 'ungroup' | 'unpin') => {
    setConfirmGroupAction({ group, action });
    if (groupActionTimerRef.current) clearTimeout(groupActionTimerRef.current);
    groupActionTimerRef.current = setTimeout(() => setConfirmGroupAction(null), 4000);
  };
  const runGroupAction = async (section: PinSection, action: 'ungroup' | 'unpin') => {
    const group = section.group;
    if (!group) return;
    if (confirmGroupAction?.group !== group || confirmGroupAction.action !== action) {
      armGroupAction(group, action);
      return;
    }
    setConfirmGroupAction(null);
    if (groupActionTimerRef.current) clearTimeout(groupActionTimerRef.current);
    if (action === 'unpin') {
      await unpinSessionIds(section.sessionIds);
      return;
    }
    try {
      // Deleting a group ungroups its pins; it never unpins them.
      groupChangeResult(await window.electronAPI.deletePinGroup(group), 'Group not removed');
    } catch {
      showListsNotice('Removing the group failed');
    }
  };
  return {
    togglePin,
    toggleHide,
    togglePinnedCollapsed,
    togglePinnedOnly,
    armUnpinAll,
    unpinAll,
    undoUnpinAll,
    pinGroupNames,
    togglePinGroupCollapsed,
    openGroupPicker,
    openRenamePinGroup,
    closeGroupPrompt,
    groupPromptOptions,
    movePinToGroup,
    submitGroupPrompt,
    runGroupAction,
  };
};

/** Keeps the selection on its session after a change, loads the store and follows its pushes, and fetches pinned sessions outside the list. */
export const useSessionMarksSync = (ctx: UseSessionMarksSyncContext) => {
  const {
    reanchorSelectionRef,
    displayedSessions,
    setSelectedSessionIndex,
    marksPushSeenRef,
    setSessionMarks,
    setMarksLoaded,
    suppressHoverSelection,
    allSessions,
    sessionMarks,
    extraPinnedKeyRef,
    extraPinnedSessionsRef,
    setExtraPinnedSessions,
    applyEnrichment,
    setAssistantResponses,
  } = ctx;

  // Pinning/hiding inserts or removes rows above the selection, shifting every
  // index — without re-anchoring, the next ⌘D would act on an unintended row.
  // Re-anchor to the same session's LAST occurrence (the timeline copy).
  useEffect(() => {
    const target = reanchorSelectionRef.current;
    if (!target) return;
    reanchorSelectionRef.current = null;
    let next = -1;
    for (let i = displayedSessions.length - 1; i >= 0; i--) {
      if (displayedSessions[i].sessionId === target) {
        next = i;
        break;
      }
    }
    if (next >= 0) {
      setSelectedSessionIndex(next);
    } else {
      // The session left the visible list (hidden into a collapsed fold) —
      // just clamp the selection into range.
      setSelectedSessionIndex((cur) =>
        Math.min(cur, Math.max(displayedSessions.length - 1, 0)),
      );
    }
  });

  // Load marks once + subscribe to main-side pushes (fs.watch on the store)
  useEffect(() => {
    window.electronAPI
      .getSessionMarks()
      .then((m: any) => {
        if (!m) return;
        // A watcher push that has already landed is newer than this response by
        // definition — the store changed after we asked. Applying the in-flight
        // snapshot on top of it would roll the pin set back, and an emptier
        // snapshot would then clear and PERSIST pinnedOnly.
        if (marksPushSeenRef.current) return;
        // Guard BEFORE touching state: an unknown read carries empty marks,
        // and applying them would hide valid pins from the UI until something
        // else re-reads the store.
        if (m.known === false) return;
        setSessionMarks({
          pins: m.pins || {},
          hidden: m.hidden || [],
        });
        // Only an AUTHORITATIVE read makes the pin set trustworthy. A
        // rejection, a nullish payload, or `known: false` (the store exists
        // but could not be parsed — main returns empty marks either way) all
        // leave it UNKNOWN rather than empty, and the pinned-only reset must
        // never act on unknown: it would wipe a valid stored preference on a
        // transient filesystem failure, which is the exact damage that reset
        // exists to prevent. Not clearing is the safe direction; the watcher
        // below promotes the flag if the store becomes readable later.
        setMarksLoaded(true);
      })
      .catch(() => {});
    const unsubscribe = window.electronAPI.onSessionMarksUpdated(
      (_event: any, m: any) => {
        if (m) {
          marksPushSeenRef.current = true;
          suppressHoverSelection();
          setSessionMarks({
            pins: m.pins || {},
            hidden: m.hidden || [],
          });
          // A push is a real read: the main-side watcher drops unknown reads
          // rather than broadcasting them, so arriving here means the store
          // was parsed successfully.
          setMarksLoaded(true);
        }
      },
    );
    return unsubscribe;
  }, []);

  // Fetch pinned sessions that aren't in the loaded list (by id), then enrich
  useEffect(() => {
    const loaded = new Set(allSessions.map((s: any) => s.sessionId));
    const missing = Object.keys(sessionMarks.pins).filter((id) => !loaded.has(id));
    const key = missing.sort().join(',');
    if (key === extraPinnedKeyRef.current) return;
    extraPinnedKeyRef.current = key;
    if (missing.length === 0) {
      extraPinnedSessionsRef.current = [];
      setExtraPinnedSessions([]);
      return;
    }
    window.electronAPI.getSessionsByIds(missing).then((result: any[]) => {
      // Drop stale responses (a newer pin set superseded this request)
      if (extraPinnedKeyRef.current !== key) return;
      const found = result || [];
      extraPinnedSessionsRef.current = found;
      setExtraPinnedSessions(found);
      if (found.length === 0) return;
      window.electronAPI.loadSessionEnrichment(found).then(applyEnrichment);
      window.electronAPI.loadLastAssistantResponses(found).then((responses: Record<string, string>) => {
        if (responses && Object.keys(responses).length > 0) {
          setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...responses }));
        }
      });
    }).catch(() => {});
  }, [sessionMarks.pins, allSessions]);
};
