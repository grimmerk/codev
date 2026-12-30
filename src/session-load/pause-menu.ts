/** Pause and continue in the right-click menu of a session. */
import { programs } from '../cli/session-pause';
import type { MenuItem } from '../session-identity-ui';
import { minutes } from './memory';
import type { MemoryState } from './use-memory';

/**
 * One item for each running process of the session, and for each of its pauses:
 * those stay when the session is closed or got another id.
 */
export const pauseMenuItems = (
  sessionId: string,
  live: readonly { pid: number; sessionId: string }[],
  state: Pick<MemoryState, 'paused' | 'now' | 'pause' | 'unpause'>,
): MenuItem[] => {
  const pids = live.filter((p) => p.sessionId === sessionId).map((p) => p.pid);
  const paused = state.paused.filter((r) => r.sessionId === sessionId || pids.includes(r.sessionPid));
  const items = [
    ...paused.map(
      (r): MenuItem => ({
        kind: 'action',
        label: 'Continue its paused programs',
        preview: `${programs(r.processes.length)}, paused for ${minutes(state.now - r.pausedAt)}`,
        run: () => void state.unpause(r),
      }),
    ),
    ...pids
      .filter((pid) => !paused.some((r) => r.sessionPid === pid))
      .map(
        (pid): MenuItem => ({
          kind: 'action',
          label: 'Pause its heavy programs',
          preview: pids.length > 1 ? `pid ${pid}` : 'tests, builds … not claude itself',
          run: () => void state.pause(pid, sessionId),
        }),
      ),
  ];
  return items.length ? [{ kind: 'separator' }, ...items] : [];
};
