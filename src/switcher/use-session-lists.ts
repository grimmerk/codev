/**
 * Saved lists: their state, what the user does with them, and keeping them in
 * step with the store.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5c). The moved code is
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
import { LoopToRestart, openResultNotice } from '../list-checklist';
import type { MemberLoop } from '../member-loops';
import { ListViewSession } from '../session-list-view';
import type { SessionList, SessionListMember } from '../session-lists';
import type { SaveListPrompt } from './SaveListDialog';
import type { ListsStoreProblem } from './SessionNotices';
import { nextListName } from './format';
import type {
  Enrichment,
  ListsResponse,
  ListsWriteResult,
  LiveReport,
  MarksState,
} from './types';

/** What useSessionLists reads from one render of SwitcherApp. */
export interface UseSessionListsContext {
  listsExpanded: boolean;
  setSessionLists: Dispatch<SetStateAction<SessionList[]>>;
  setListsLoaded: Dispatch<SetStateAction<boolean>>;
  showListsNotice: (text: string) => void;
  liveOnlyRef: MutableRefObject<boolean>;
  liveFromSettingRef: MutableRefObject<boolean>;
  setLiveOnly: Dispatch<SetStateAction<boolean>>;
  setViewingListId: Dispatch<SetStateAction<string | null>>;
  setConfirmDeleteListId: Dispatch<SetStateAction<string | null>>;
  setArmedOpenKey: Dispatch<SetStateAction<string | null>>;
  setUntickedMemberIds: Dispatch<SetStateAction<Set<string>>>;
  setRestartLoops: Dispatch<SetStateAction<boolean>>;
  setStoppedLoops: Dispatch<SetStateAction<Record<string, MemberLoop>>>;
  setLoopsAsked: Dispatch<SetStateAction<number>>;
  resetSelection: () => void;
  refreshLiveReport: () => Promise<void>;
  openingList: boolean;
  setOpeningList: Dispatch<SetStateAction<boolean>>;
  viewingListId: string | null;
  displayedSessions: ListViewSession[];
  customTitles: Record<string, string>;
  branches: Record<string, string>;
  sessionMarks: MarksState;
  recaps: Record<string, { text: string; at: string }>;
  assistantResponses: Record<string, string>;
  setSaveListPrompt: Dispatch<SetStateAction<SaveListPrompt | null>>;
  sessionLists: SessionList[];
  sessionSearchRef: RefObject<HTMLInputElement>;
  saveListPrompt: SaveListPrompt | null;
  setListsExpanded: Dispatch<SetStateAction<boolean>>;
}

/** What useSessionListsSync reads from one render of SwitcherApp. */
export interface UseSessionListsSyncContext {
  listsPushSeenRef: MutableRefObject<boolean>;
  setListsStoreProblem: Dispatch<SetStateAction<ListsStoreProblem | null>>;
  setSessionLists: Dispatch<SetStateAction<SessionList[]>>;
  setListsLoaded: Dispatch<SetStateAction<boolean>>;
  listsLoaded: boolean;
  viewingListId: string | null;
  sessionLists: SessionList[];
  setViewingListId: Dispatch<SetStateAction<string | null>>;
  allSessions: ListViewSession[];
  viewingList: SessionList | null;
  liveReport: LiveReport | null;
  extraScopeKeyRef: MutableRefObject<string>;
  extraScopeSessionsRef: MutableRefObject<ListViewSession[]>;
  setExtraScopeSessions: Dispatch<SetStateAction<ListViewSession[]>>;
  applyEnrichment: (enrichment: Enrichment) => void;
  setAssistantResponses: Dispatch<SetStateAction<Record<string, string>>>;
}

/** State and refs only, declared before the search filters that read them. */
export const useSessionListsState = () => {
  // Saved session lists (issue #145), pushed from main via fs.watch.
  const [sessionLists, setSessionLists] = useState<SessionList[]>([]);
  const [listsLoaded, setListsLoaded] = useState(false);
  const listsPushSeenRef = useRef(false);
  const [listsExpanded, setListsExpanded] = useState(() => {
    try {
      return localStorage.getItem('codev-lists-expanded') === '1';
    } catch {
      return false;
    }
  });
  const [viewingListId, setViewingListId] = useState<string | null>(null);
  // Read by the open-scope handlers below, which run from events.
  const viewingListIdRef = useRef<string | null>(null);
  viewingListIdRef.current = viewingListId;
  const [confirmDeleteListId, setConfirmDeleteListId] = useState<string | null>(null);
  // "Open the members not running" (issue #145): armed by a first click,
  // fired by the second, same shape as delete. `openingList` while the main
  // process is still staggering the launches. What is armed is the exact set
  // (openSetKey), so a tick or a member that starts or stops in between leaves
  // the button unarmed: the second press confirms what the first one showed.
  const [armedOpenKey, setArmedOpenKey] = useState<string | null>(null);
  // Auto backups (session-auto-backup.ts): folded until asked for.
  const [autoBackupsExpanded, setAutoBackupsExpanded] = useState(false);
  // The reopen checklist of the list being viewed (list-checklist.ts): the
  // members the person unticked. Kept through a search; a list opens with
  // every member ticked.
  const [untickedMemberIds, setUntickedMemberIds] = useState<Set<string>>(() => new Set());
  const [openingList, setOpeningList] = useState(false);
  // The stopped `/loop`s of the list's members (member-loops.ts), and the
  // switch that restarts them with the open. Off again each time a list
  // opens: a loop starts only when it was asked for in this view.
  const [stoppedLoops, setStoppedLoops] = useState<Record<string, MemberLoop>>({});
  const [restartLoops, setRestartLoops] = useState(false);
  // Counted up to read the stopped loops again: a list opened, the window shown.
  const [loopsAsked, setLoopsAsked] = useState(0);

  // Set when the lists store exists but cannot be trusted as written — a
  // file an earlier build wrote, or hand-edited. Persistent until repaired
  // or until a readable store is pushed; carries what a repair would keep.
  const [listsStoreProblem, setListsStoreProblem] = useState<{
    parseable: boolean;
    rawLists: number;
    rawMembers: number;
    keptLists: number;
    keptMembers: number;
  } | null>(null);
  // One dialog for two jobs: naming a new list (`count` set) and renaming an
  // existing one (`renameId` set). Same input, same keys, one code path.
  const [saveListPrompt, setSaveListPrompt] = useState<{
    name: string;
    count: number;
    renameId?: string;
  } | null>(null);
  // Rows a scope needs that are outside the loaded list (list members, live
  // sessions older than the window), fetched by id — same mechanism as pins.
  const [extraScopeSessions, setExtraScopeSessions] = useState<ListViewSession[]>([]);
  const extraScopeSessionsRef = useRef<ListViewSession[]>([]);
  const extraScopeKeyRef = useRef('');
  const viewingListRef = useRef<SessionList | null>(null);
  return {
    sessionLists,
    setSessionLists,
    listsLoaded,
    setListsLoaded,
    listsPushSeenRef,
    listsExpanded,
    setListsExpanded,
    viewingListId,
    setViewingListId,
    viewingListIdRef,
    confirmDeleteListId,
    setConfirmDeleteListId,
    armedOpenKey,
    setArmedOpenKey,
    autoBackupsExpanded,
    setAutoBackupsExpanded,
    untickedMemberIds,
    setUntickedMemberIds,
    openingList,
    setOpeningList,
    stoppedLoops,
    setStoppedLoops,
    restartLoops,
    setRestartLoops,
    loopsAsked,
    setLoopsAsked,
    listsStoreProblem,
    setListsStoreProblem,
    saveListPrompt,
    setSaveListPrompt,
    extraScopeSessions,
    setExtraScopeSessions,
    extraScopeSessionsRef,
    extraScopeKeyRef,
    viewingListRef,
  };
};

/** What the user does with lists: open, close, reopen members, save, rename, keep, delete. */
export const useSessionLists = (ctx: UseSessionListsContext) => {
  const {
    listsExpanded,
    setSessionLists,
    setListsLoaded,
    showListsNotice,
    liveOnlyRef,
    liveFromSettingRef,
    setLiveOnly,
    setViewingListId,
    setConfirmDeleteListId,
    setArmedOpenKey,
    setUntickedMemberIds,
    setRestartLoops,
    setStoppedLoops,
    setLoopsAsked,
    resetSelection,
    refreshLiveReport,
    openingList,
    setOpeningList,
    viewingListId,
    displayedSessions,
    customTitles,
    branches,
    sessionMarks,
    recaps,
    assistantResponses,
    setSaveListPrompt,
    sessionLists,
    sessionSearchRef,
    saveListPrompt,
    setListsExpanded,
  } = ctx;

  // --- Saved lists (issue #145) ---
  useEffect(() => {
    try {
      localStorage.setItem('codev-lists-expanded', listsExpanded ? '1' : '0');
    } catch {
      // Best effort, same as the pinned toggles.
    }
  }, [listsExpanded]);
  const applyListsResult = (r: ListsWriteResult | undefined) => {
    if (r?.ok && r.lists) {
      setSessionLists(r.lists.lists || []);
      setListsLoaded(true);
    } else if (r && !r.ok) {
      showListsNotice(
        r.error === 'lists store unreadable'
          ? 'Not saved: ~/.config/codev/session-lists.json cannot be read as-is — fix or remove it'
          : `Not saved: ${r.error || 'unknown error'}`,
      );
    }
  };
  const openList = (id: string) => {
    liveOnlyRef.current = false;
    liveFromSettingRef.current = false;
    setLiveOnly(false);
    setViewingListId(id);
    setConfirmDeleteListId(null);
    setArmedOpenKey(null);
    setUntickedMemberIds(new Set());
    setRestartLoops(false);
    setStoppedLoops({});
    setLoopsAsked((n) => n + 1);
    resetSelection();
    // Members resolve their running state from the ps join as well as the
    // registration map (see activeFrom in session-list-view.ts), so viewing a
    // list refreshes the report too — one `ps`, and a click switches instead
    // of resuming a second copy.
    refreshLiveReport();
  };
  const closeList = () => {
    setViewingListId(null);
    setArmedOpenKey(null);
    resetSelection();
  };
  // Resume the members of a list that are not running (issue #145). The
  // main process staggers the launches and reports what it skipped; the
  // running set is re-read on return so the rows turn green as they register.
  /** Resolves to whether they were launched; false when the whole set was refused. */
  const openListMembers = async (
    members: SessionListMember[],
    loops: readonly LoopToRestart[],
  ): Promise<boolean> => {
    setArmedOpenKey(null);
    if (members.length === 0 || openingList) return false;
    setOpeningList(true);
    try {
      const r = await window.electronAPI.openSessionListMembers(
        members.map((m) => ({
          sessionId: m.sessionId,
          project: m.project,
          accountLabel: m.accountLabel,
          title: m.title,
          background: m.background,
          restartLoop: loops.find((l) => l.sessionId === m.sessionId)?.command,
        })),
      );
      const notice = r?.error ?? (r ? openResultNotice(r) : null);
      if (notice) showListsNotice(notice);
      return !!r && !r.error;
    } catch {
      showListsNotice('open failed');
      return false;
    } finally {
      // Asked for once: a second open must be asked for again.
      setRestartLoops(false);
      setOpeningList(false);
      refreshLiveReport();
    }
  };
  const keepList = async (id: string) => {
    try {
      const r = await window.electronAPI.keepSessionList(id);
      applyListsResult(r);
    } catch {
      showListsNotice('keep failed');
    }
  };
  const deleteList = async (id: string) => {
    try {
      const r = await window.electronAPI.deleteSessionList(id);
      applyListsResult(r);
      setConfirmDeleteListId(null);
      if (r?.ok && viewingListId === id) setViewingListId(null);
    } catch {
      showListsNotice('delete failed');
    }
  };
  // What gets saved is exactly what is on screen, minus rows that are not
  // sessions (orphan processes have no id to resume). Every field is what the
  // renderer already holds for the row; nothing is re-read from disk.
  const captureDisplayedSessions = (): SessionListMember[] =>
    displayedSessions
      .filter(isClaudeRow)
      .map((s) => ({
        sessionId: s.sessionId,
        project: s.project || '',
        projectName: s.projectName || '',
        accountLabel: s.accountLabel,
        title: customTitles[s.sessionId] || s.__listMember?.title,
        branch: branches[s.sessionId] || s.__listMember?.branch,
        pinned: !!sessionMarks.pins[s.sessionId],
        lastTimestamp: s.lastTimestamp || 0,
        recap: recaps[s.sessionId] || s.__listMember?.recap,
        lastUserMessage: s.lastUserMessage || undefined,
        lastAssistantMessage:
          assistantResponses[s.sessionId] || s.__listMember?.lastAssistantMessage,
      }));
  const openSaveListPrompt = () => {
    const count = displayedSessions.filter(isClaudeRow).length;
    if (count === 0) return;
    setSaveListPrompt({ name: nextListName(sessionLists.map((l) => l.name)), count });
  };
  // Closing the dialog unmounts the focused input, which drops focus to the
  // body — arrow keys then go nowhere until a click lands on something (the
  // document click handler is what refocuses the search box). Hand focus
  // back explicitly, for Enter and for Esc alike.
  const closeSaveListPrompt = () => {
    setSaveListPrompt(null);
    setTimeout(() => sessionSearchRef.current?.focus(), 0);
  };
  const openRenameListPrompt = (id: string) => {
    const current = sessionLists.find((l) => l.id === id);
    if (!current) return;
    setSaveListPrompt({ name: current.name, count: current.members.length, renameId: id });
  };
  const saveList = async () => {
    if (!saveListPrompt) return;
    if (saveListPrompt.renameId) {
      // Rename: an empty name keeps the old one (the store does the same).
      const id = saveListPrompt.renameId;
      const name = saveListPrompt.name.trim();
      closeSaveListPrompt();
      if (!name) return;
      try {
        applyListsResult(await window.electronAPI.renameSessionList(id, name));
      } catch {
        showListsNotice('rename failed');
      }
      return;
    }
    const members = captureDisplayedSessions();
    const name =
      saveListPrompt.name.trim() || nextListName(sessionLists.map((l) => l.name));
    closeSaveListPrompt();
    try {
      const r = await window.electronAPI.saveSessionList(name, members);
      applyListsResult(r);
      if (r?.ok) setListsExpanded(true);
    } catch {
      showListsNotice('save failed');
    }
  };
  return {
    openList,
    closeList,
    openListMembers,
    keepList,
    deleteList,
    openSaveListPrompt,
    closeSaveListPrompt,
    openRenameListPrompt,
    saveList,
  };
};

/** Loads the store and follows its pushes, leaves a list that was deleted, and fetches the rows a scope needs outside the list. */
export const useSessionListsSync = (ctx: UseSessionListsSyncContext) => {
  const {
    listsPushSeenRef,
    setListsStoreProblem,
    setSessionLists,
    setListsLoaded,
    listsLoaded,
    viewingListId,
    sessionLists,
    setViewingListId,
    allSessions,
    viewingList,
    liveReport,
    extraScopeKeyRef,
    extraScopeSessionsRef,
    setExtraScopeSessions,
    applyEnrichment,
    setAssistantResponses,
  } = ctx;

  // Load lists once + subscribe to main-side pushes — the same shape, and the
  // same two guards, as the marks effect below: a push that already landed
  // outranks the in-flight snapshot, and an unknown read is never applied.
  useEffect(() => {
    window.electronAPI
      .getSessionLists()
      .then((r: ListsResponse | undefined) => {
        if (!r || listsPushSeenRef.current) return;
        if (r.known === false) {
          // Do not apply the (empty) value — but do say why the list is
          // empty, with the numbers a repair would keep. Silence here read
          // as "my list was deleted" in the second live test.
          setListsStoreProblem(
            r.inspection ?? {
              parseable: false,
              rawLists: 0,
              rawMembers: 0,
              keptLists: 0,
              keptMembers: 0,
            },
          );
          return;
        }
        setSessionLists(r.lists || []);
        setListsLoaded(true);
      })
      .catch(() => {});
    const unsubscribe = window.electronAPI.onSessionListsUpdated(
      (_event: unknown, r: { lists?: SessionList[] } | undefined) => {
        if (!r) return;
        listsPushSeenRef.current = true;
        setSessionLists(r.lists || []);
        setListsLoaded(true);
        // A push is an authoritative read by construction.
        setListsStoreProblem(null);
      },
    );
    return unsubscribe;
  }, []);

  // A list that was deleted (here or by hand) cannot stay open.
  useEffect(() => {
    if (!listsLoaded || !viewingListId) return;
    if (!sessionLists.some((l) => l.id === viewingListId)) setViewingListId(null);
  }, [listsLoaded, sessionLists, viewingListId]);

  // Fetch by id the rows a scope needs that the loaded list does not have:
  // the members of the list being viewed, and live sessions older than the
  // window. Same key-compare as the pins fetch, so a re-render is free.
  useEffect(() => {
    const loaded = new Set(allSessions.map((s: any) => s.sessionId));
    const wanted = new Set<string>();
    for (const m of viewingList?.members ?? []) wanted.add(m.sessionId);
    for (const p of liveReport?.live ?? []) {
      if (p.sessionId) wanted.add(p.sessionId);
    }
    const missing = [...wanted].filter((id) => !loaded.has(id));
    // The list's own missing members are part of the key: they get an extra
    // question below, also when a live session had already asked for the id.
    const missingMembers = (viewingList?.members ?? [])
      .map((m) => m.sessionId)
      .filter((id) => !loaded.has(id));
    const key = JSON.stringify([missing.sort(), missingMembers.sort()]);
    if (key === extraScopeKeyRef.current) return;
    extraScopeKeyRef.current = key;
    if (missing.length === 0) {
      extraScopeSessionsRef.current = [];
      setExtraScopeSessions([]);
      return;
    }
    window.electronAPI
      .getSessionsByIds(missing)
      .then((result: any[]) => {
        if (extraScopeKeyRef.current !== key) return;
        const found = result || [];
        extraScopeSessionsRef.current = found;
        setExtraScopeSessions(found);
        // List members with no history record at all are asked about too:
        // the enrichment says whether their transcript is gone (`expired`),
        // which the reopen checklist's count needs.
        const foundIds = new Set(found.map((s: any) => s.sessionId));
        const unresolved = (viewingList?.members ?? []).filter(
          (m) => missing.includes(m.sessionId) && !foundIds.has(m.sessionId),
        );
        const toEnrich = [
          ...found,
          ...unresolved.map((m) => ({ sessionId: m.sessionId, project: m.project })),
        ];
        if (toEnrich.length > 0) {
          window.electronAPI.loadSessionEnrichment(toEnrich).then(applyEnrichment);
        }
        if (found.length === 0) return;
        window.electronAPI
          .loadLastAssistantResponses(found)
          .then((responses: Record<string, string>) => {
            if (responses && Object.keys(responses).length > 0) {
              setAssistantResponses((prev: Record<string, string>) => ({ ...prev, ...responses }));
            }
          });
      })
      .catch(() => {});
  }, [viewingList, liveReport, allSessions]);
};
