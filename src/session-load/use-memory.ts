/**
 * What the Sessions tab knows about the memory: whether it runs short, who
 * uses it, and what is paused. Main measures and pauses; this asks.
 */
import { useEffect, useRef, useState } from 'react';

import { INCOMPLETE, PausedLook, PausedRecord, programs, queueWaitsText, stoppingText } from '../cli/session-pause';
import { isTight, MemoryNow, MemoryUser } from './memory';

export type UsersAnswer = { ok: true; users: MemoryUser[]; memoryIs: 'footprint' | 'resident'; incomplete: boolean } | { ok: false; message: string };
/** `unseen`: the window is hidden, so nothing was asked. */
export type PausedAnswer = { ok: true; paused: PausedLook[] } | { ok: false; message: string; unseen?: true };
export type ActionAnswer = { ok: true; programs: number; names: string; stopping?: number; queueWaits?: number | null; incomplete?: boolean } | { ok: false; message: string };

export interface MemoryApi {
  users: () => Promise<UsersAnswer>;
  paused: () => Promise<PausedAnswer>;
  pause: (pid: number, sessionId: string) => Promise<ActionAnswer>;
  unpause: (sessionPid: number, sessionStart: string) => Promise<ActionAnswer>;
  onPausedChanged: (callback: () => void) => void;
  /** A warning has measured again who uses the memory. */
  onUsersChanged: (callback: () => void) => void;
}

/** While something is paused and the tab is on screen: programs can end, or be continued from elsewhere. */
export const LOOK_AGAIN_MS = 30_000;
/** While a program is told to stop and has not yet. */
export const LOOK_SOON_MS = 3000;

export const useMemory = (
  api: MemoryApi,
  ctx: {
    onSessionsTab: boolean;
    /** Of the newest load reading; null while nobody looks at the load. */
    memory: MemoryNow | null;
    titleOf: (sessionId: string) => string;
    say: (message: string) => void;
  },
) => {
  const [paused, setPaused] = useState<PausedLook[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [users, setUsers] = useState<Extract<UsersAnswer, { ok: true }> | null>(null);
  /** The session, by its process, that is being paused or continued. */
  const [busy, setBusy] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const onTabRef = useRef(ctx.onSessionsTab);
  onTabRef.current = ctx.onSessionsTab;
  const refreshRef = useRef<() => Promise<void>>(async () => undefined);
  const seq = useRef(0);
  refreshRef.current = async () => {
    // Whoever comes back to the tab or the window looks again.
    if (!onTabRef.current || document.hidden) return;
    const mine = ++seq.current;
    const answer = await api.paused().catch((): PausedAnswer => ({ ok: false, message: 'the request failed' }));
    if (mine !== seq.current || (answer.ok === false && answer.unseen)) return;
    setNow(Date.now());
    if (answer.ok === true) setPaused(answer.paused);
    setProblem(answer.ok === true ? null : answer.message);
  };
  useEffect(() => {
    api.onPausedChanged(() => void refreshRef.current());
  }, []);
  const everyMs = paused.some((r) => r.stopping > 0) ? LOOK_SOON_MS : paused.length > 0 ? LOOK_AGAIN_MS : null;
  useEffect(() => {
    if (!ctx.onSessionsTab) return undefined;
    const look = () => void refreshRef.current();
    look();
    const timer = everyMs ? setInterval(look, everyMs) : undefined;
    document.addEventListener('visibilitychange', look);
    window.addEventListener('focus', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('focus', look);
    };
  }, [ctx.onSessionsTab, everyMs]);

  const wasTight = useRef(false);
  const tight = !!ctx.memory && isTight(wasTight.current, ctx.memory);
  wasTight.current = tight;
  // Once when it runs short or the view is opened then, not with every reading: it costs a second of CPU.
  // A warning asks again too: it has just measured, and what it names is what the line and its button must name.
  const [warnings, setWarnings] = useState(0);
  useEffect(() => {
    api.onUsersChanged(() => setWarnings((n) => n + 1));
  }, []);
  useEffect(() => {
    if (!tight) setUsers(null);
  }, [tight]);
  useEffect(() => {
    if (!tight) return undefined;
    let over = false;
    void api
      .users()
      .catch((): UsersAnswer => ({ ok: false, message: '' }))
      .then((a) => {
        if (!over) setUsers(a.ok === true ? a : null);
      });
    return () => {
      over = true;
    };
  }, [tight, warnings]);

  const act = async (pid: number, work: () => Promise<ActionAnswer>, said: (a: Extract<ActionAnswer, { ok: true }>) => string, failed: string) => {
    if (busy !== null) return;
    setBusy(pid);
    const a = await work().catch((): ActionAnswer => ({ ok: false, message: 'the request failed' }));
    setBusy(null);
    ctx.say(a.ok === true ? said(a) : `${failed}: ${a.message}`);
    void refreshRef.current();
  };
  return {
    memory: tight ? ctx.memory : null,
    users,
    paused,
    problem,
    now,
    busy,
    isPaused: (pid: number | undefined): boolean => paused.some((r) => r.sessionPid === pid && r.sessionNow !== null),
    pause: (pid: number, sessionId: string) =>
      act(
        pid,
        () => api.pause(pid, sessionId),
        (a) => {
          const title = `“${ctx.titleOf(sessionId)}”`;
          const parts = [
            ...(a.programs ? [`Paused ${programs(a.programs)} of ${title} (${a.names})`] : []),
            ...(a.stopping ? [`${a.programs ? '' : `${title}: `}${stoppingText(a.stopping)}`] : []),
          ];
          if (!parts.length) return `Nothing of ${title} is worth pausing: no part of it uses 300 MB or a whole core`;
          return [...parts, ...(typeof a.queueWaits === 'number' ? [queueWaitsText(a.queueWaits)] : []), ...(a.incomplete ? [`perhaps not all of them, since ${INCOMPLETE}`] : [])].join('; ');
        },
        'Not paused',
      ),
    unpause: (r: Pick<PausedRecord, 'sessionPid' | 'sessionStart' | 'sessionId'>) =>
      act(
        r.sessionPid,
        () => api.unpause(r.sessionPid, r.sessionStart),
        (a) => `Continued ${programs(a.programs)} of “${ctx.titleOf(r.sessionId)}”`,
        'Not continued',
      ),
  };
};

export type MemoryState = ReturnType<typeof useMemory>;
