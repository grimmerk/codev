/**
 * The reopen checklist of the saved list on screen: ticks, the armed button,
 * and the stopped loops of its members.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-ui.ts
 * (docs/refactor-split-plan.md, phase 5c). The moved code is
 * unchanged; what it used to close over arrives as one typed parameter.
 */
import { useEffect } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  buildChecklist,
  openSetKey,
  setAllTicks,
  toggleTick,
} from '../list-checklist';
import type { MemberLoop } from '../member-loops';
import type { ListViewSession } from '../session-list-view';
import type { SessionList } from '../session-lists';

/** What useListChecklist reads from one render of SwitcherApp. */
export interface UseListChecklistContext {
  displayedSessions: ListViewSession[];
  listViewActive: boolean;
  viewingList: SessionList | null;
  liveSessionIds: () => Set<string>;
  untickedMemberIds: Set<string>;
  isRunning: (
    s: { sessionId: string; isActive?: boolean },
    liveIds: Set<string>,
  ) => boolean;
  expiredSessions: Record<string, true>;
  stoppedLoops: Record<string, MemberLoop>;
  restartLoops: boolean;
  setArmedOpenKey: Dispatch<SetStateAction<string | null>>;
  loopsAsked: number;
  setStoppedLoops: Dispatch<SetStateAction<Record<string, MemberLoop>>>;
  setUntickedMemberIds: Dispatch<SetStateAction<Set<string>>>;
}

/** Null checklist while no list is viewed. */
export const useListChecklist = (ctx: UseListChecklistContext) => {
  const {
    displayedSessions,
    listViewActive,
    viewingList,
    liveSessionIds,
    untickedMemberIds,
    isRunning,
    expiredSessions,
    stoppedLoops,
    restartLoops,
    setArmedOpenKey,
    loopsAsked,
    setStoppedLoops,
    setUntickedMemberIds,
  } = ctx;

  // The reopen checklist of the list being viewed: the box on each row, the
  // counts line and the open button all read this one value.
  const listShownIds = new Set(displayedSessions.map((s) => s.sessionId));
  const checklist = (() => {
    if (!listViewActive || !viewingList) return null;
    const liveIds = liveSessionIds();
    return buildChecklist({
      members: viewingList.members,
      unticked: untickedMemberIds,
      isRunning: (m) => isRunning(m, liveIds),
      isExpired: (m) => expiredSessions[m.sessionId] === true,
      loopOf: (m) => {
        const loop = stoppedLoops[m.sessionId];
        return loop?.restart === 'offered' ? loop.command : undefined;
      },
      shownIds: listShownIds,
    });
  })();
  /** The loops that start with the open: none while the switch is off. */
  const loopsToRestart = restartLoops && checklist ? checklist.loops : [];
  // The first press confirms one exact set. Once the set differs the
  // confirmation is gone for good: ticking a member off and on again must not
  // bring it back.
  const openKey =
    checklist && viewingList
      ? openSetKey(viewingList.id, checklist, loopsToRestart)
      : null;
  useEffect(() => {
    setArmedOpenKey((armed) => (armed === openKey ? armed : null));
  }, [openKey]);
  // Which loops stopped: asked when a list opens, when the window is shown
  // again, and when a member starts or ends, since a loop dies with its process.
  const loopsFor =
    checklist && viewingList
      ? JSON.stringify([loopsAsked, viewingList.id, [...checklist.tickableIds]])
      : null;
  useEffect(() => {
    if (!loopsFor || !viewingList) return undefined;
    let stale = false;
    window.electronAPI
      .loadStoppedLoops(
        viewingList.members.map((m) => ({
          sessionId: m.sessionId,
          project: m.project,
          accountLabel: m.accountLabel,
        })),
      )
      .then((loops) => {
        if (!stale) setStoppedLoops(loops);
      })
      .catch(() => {
        // Unknown: offer none rather than what was true earlier.
        if (!stale) setStoppedLoops({});
      });
    return () => {
      stale = true;
    };
  }, [loopsFor]);
  const toggleMemberTick = (id: string) => {
    if (!checklist?.tickableIds.has(id)) return;
    setUntickedMemberIds((prev) => toggleTick(prev, id));
  };
  const tickAllMembers = (ticked: boolean) => {
    if (!checklist || !viewingList) return;
    setUntickedMemberIds((prev) =>
      setAllTicks(
        { members: viewingList.members, unticked: prev, shownIds: listShownIds },
        checklist.partlyShown,
        ticked,
      ),
    );
  };
  return {
    checklist,
    loopsToRestart,
    openKey,
    toggleMemberTick,
    tickAllMembers,
  };
};
