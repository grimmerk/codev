/**
 * The live view: one row per running process, and which process a session row stands for.
 *
 * Moved out of SwitcherApp (src/switcher-ui.tsx) by
 * scripts/split/split-switcher-phase2.ts (docs/refactor-split-plan.md,
 * phase 2). The statements inside the function are unchanged; they read
 * what they used to close over from `ctx`, which the component builds from
 * the same render.
 */
import type { MutableRefObject } from 'react';
import type { ListViewSession, LiveRowInfo } from '../session-list-view';
import type { LiveReport } from './types';

/** What the live-row building reads from SwitcherApp: state values of one render, and a ref. */
export interface LiveRowsContext {
  allSessions: ListViewSession[];
  extraScopeSessions: ListViewSession[];
  liveReport: LiveReport | null;
  activeStateRef: MutableRefObject<Record<string, number>>;
}

export const buildLiveRows = (ctx: LiveRowsContext) => {
  const { allSessions, extraScopeSessions, liveReport, activeStateRef } = ctx;

  // Process facts by session, plus a synthetic row for every running process
  // that has no session row to carry them: no id at all (the "unregistered"
  // case the live view exists for), or an id the session list does not know —
  // a session with no prompt yet, or one the by-id fetch has not returned.
  // Either way the live scope must show every process the chip counted; the
  // first live test caught "33 live" beside a 32-row list.
  const liveBySession: Record<string, LiveRowInfo> = {};
  const liveOrphans: ListViewSession[] = [];
  const knownById = new Map<string, ListViewSession>();
  for (const s of allSessions) knownById.set(s.sessionId, s);
  for (const s of extraScopeSessions) {
    if (!knownById.has(s.sessionId)) knownById.set(s.sessionId, s);
  }
  // Which process represents a session that has several? The one the
  // registration-based detection mapped to it — IF that pid is still in the
  // live report; the detection's map is cached and can name a process that
  // has since been replaced. Otherwise the first live process on that id.
  // Choosing from the report, not the cache, is what keeps a stale map from
  // classifying every current process as an "extra" row.
  const livePidsById = new Map<string, number[]>();
  for (const p of liveReport?.live ?? []) {
    if (!p.sessionId) continue;
    const pids = livePidsById.get(p.sessionId) ?? [];
    pids.push(p.pid);
    livePidsById.set(p.sessionId, pids);
  }
  const representativeOf = (id: string): number | undefined => {
    const pids = livePidsById.get(id) ?? [];
    const mapped = activeStateRef.current[id];
    return mapped !== undefined && pids.includes(mapped) ? mapped : pids[0];
  };
  for (const p of liveReport?.live ?? []) {
    const info: LiveRowInfo = {
      pid: p.pid,
      rssKb: p.rssKb,
      tty: p.tty,
      uptimeSec: p.uptimeSec,
      registered: p.registered,
      ...(p.terminalGone ? { terminalGone: true } : {}),
      ...(p.background ? { background: true } : {}),
      ...(p.background && p.viewer?.terminal ? { viewerTerminal: p.viewer.terminal } : {}),
      ...(p.background && p.viewer ? { hasViewer: true } : {}),
      ...(p.background && p.branchedFrom ? { branchedFrom: p.branchedFrom } : {}),
    };
    const id = p.sessionId;
    const known = id ? knownById.get(id) : undefined;
    if (id && known) {
      // A real row represents ONE process. Any other process on the same id
      // (a resumed copy, a /branch parent and child) gets a row of its own —
      // the chip counts processes, so the list must show processes, and the
      // memory total must add every one of them.
      if (representativeOf(id) === p.pid) {
        liveBySession[id] = info;
        continue;
      }
      liveOrphans.push({
        ...known,
        isActive: true,
        activePid: p.pid,
        __live: info,
        __liveExtra: true,
      });
      continue;
    }
    if (id && representativeOf(id) === p.pid) liveBySession[id] = info;
    liveOrphans.push({
      sessionId: id || `pid:${p.pid}`,
      project: p.cwd || '',
      projectName: (p.cwd || '').split('/').filter(Boolean).pop() || `pid ${p.pid}`,
      accountLabel: p.accountLabel,
      accountIsAnchor: p.accountIsAnchor,
      firstUserMessage: '',
      lastUserMessage: '',
      lastTimestamp: 0,
      messageCount: undefined,
      isActive: true,
      activePid: p.pid,
      __liveOrphan: !id,
      __live: info,
    });
  }
  return { liveBySession, liveOrphans };
};
