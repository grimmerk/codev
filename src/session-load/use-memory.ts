/**
 * What the Sessions tab knows about the memory: whether it runs short, who
 * uses it, and what is paused. Main measures and pauses; this asks.
 */
import { useEffect, useRef, useState } from 'react';

import { PausedRecord, programs } from '../cli/session-pause';
import { isTight, MemoryNow, MemoryUser } from './memory';

export type UsersAnswer = { ok: true; users: MemoryUser[]; memoryIs: 'footprint' | 'resident' } | { ok: false; message: string };
export type PausedAnswer = { ok: true; paused: PausedRecord[] } | { ok: false; message: string };
export type ActionAnswer = { ok: true; programs: number; names: string } | { ok: false; message: string };

export interface MemoryApi {
  users: () => Promise<UsersAnswer>;
  paused: () => Promise<PausedAnswer>;
  pause: (pid: number, sessionId: string) => Promise<ActionAnswer>;
  unpause: (sessionPid: number, sessionStart: string) => Promise<ActionAnswer>;
  onPausedChanged: (callback: () => void) => void;
}

/** While something is paused and the tab is on screen: programs can end, or be continued from elsewhere. */
export const LOOK_AGAIN_MS = 30_000;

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
  const [paused, setPaused] = useState<PausedRecord[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [users, setUsers] = useState<Extract<UsersAnswer, { ok: true }> | null>(null);
  /** The session, by its process, that is being paused or continued. */
  const [busy, setBusy] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const refreshRef = useRef<() => Promise<void>>(async () => undefined);
  const seq = useRef(0);
  refreshRef.current = async () => {
    const mine = ++seq.current;
    const answer = await api.paused().catch((): PausedAnswer => ({ ok: false, message: 'the request failed' }));
    if (mine !== seq.current) return;
    setNow(Date.now());
    if (answer.ok === true) setPaused(answer.paused);
    setProblem(answer.ok === true ? null : answer.message);
  };
  useEffect(() => {
    api.onPausedChanged(() => void refreshRef.current());
  }, []);
  const some = paused.length > 0;
  useEffect(() => {
    if (!ctx.onSessionsTab) return undefined;
    const look = () => {
      if (!document.hidden) void refreshRef.current();
    };
    look();
    const timer = some ? setInterval(look, LOOK_AGAIN_MS) : undefined;
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [ctx.onSessionsTab, some]);

  const wasTight = useRef(false);
  const tight = !!ctx.memory && isTight(wasTight.current, ctx.memory);
  wasTight.current = tight;
  // Once when it runs short or the view is opened then, not with every reading: it costs a second of CPU.
  useEffect(() => {
    if (!tight) return undefined;
    let over = false;
    void api
      .users()
      .catch((): UsersAnswer => ({ ok: false, message: '' }))
      .then((a) => {
        if (!over && a.ok === true) setUsers(a);
      });
    return () => {
      over = true;
      setUsers(null);
    };
  }, [tight]);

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
    isPaused: (pid: number | undefined): boolean => paused.some((r) => r.sessionPid === pid),
    pause: (pid: number, sessionId: string) =>
      act(
        pid,
        () => api.pause(pid, sessionId),
        (a) =>
          a.programs
            ? `Paused ${programs(a.programs)} of “${ctx.titleOf(sessionId)}” (${a.names})`
            : `Nothing of “${ctx.titleOf(sessionId)}” is worth pausing: no part of it uses 300 MB or a whole core`,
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
