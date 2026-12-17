/**
 * Stopping a session whose terminal is gone (#94) — the only process CodeV
 * offers to stop, and only after the user confirms.
 *
 * Such a process (`LiveSession.terminalGone`) still holds memory and its
 * status dot still says idle, but nothing can type into it: its terminal
 * window was closed and the process lived on. Resuming the session needs the
 * transcript, not the process, so stopping it loses nothing that is saved.
 *
 * The guard runs in the main process, on a FRESH live report, twice: before
 * asking and again after the answer (the dialog can stay open for minutes,
 * and a pid can be reused in between). The renderer only names a pid and a
 * session; it cannot make this stop anything else. Never automatic: no
 * caller stops a process without the dialog's explicit "Stop" answer, and
 * the signal is SIGTERM, which lets Claude Code exit cleanly.
 *
 * No Electron imports: the flow runs under vitest with injected deps.
 */
import type { LiveSession, LiveSessionsReport } from './live-sessions';

/** The live process the request names, if it is still a terminal-gone session. Pure. */
export const terminalGoneTarget = (
  report: Pick<LiveSessionsReport, 'live'>,
  pid: unknown,
  sessionId: unknown,
): LiveSession | null => {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1) return null;
  if (typeof sessionId !== 'string' || !sessionId) return null;
  const s = report.live.find((x) => x.pid === pid);
  if (!s || s.sessionId !== sessionId || !s.terminalGone) return null;
  return s;
};

export interface StopDeps {
  /** A fresh live report (`collectLiveSessions`); may throw. */
  collect: () => Promise<Pick<LiveSessionsReport, 'live'>>;
  /** Ask the user; true only for an explicit "Stop". */
  confirm: (target: LiveSession) => Promise<boolean>;
  /** `process.kill(pid, 'SIGTERM')`; may throw. */
  kill: (pid: number) => void;
}

export type StopResult =
  | { ok: true }
  | { ok: false; reason: 'not-terminal-gone' | 'cancelled' | 'changed' | 'failed'; error?: string };

export const stopTerminalGoneSession = async (
  pid: unknown,
  sessionId: unknown,
  deps: StopDeps,
): Promise<StopResult> => {
  let before: LiveSession | null;
  try {
    before = terminalGoneTarget(await deps.collect(), pid, sessionId);
  } catch (err) {
    return { ok: false, reason: 'failed', error: String((err as Error)?.message ?? err) };
  }
  if (!before) return { ok: false, reason: 'not-terminal-gone' };
  if (!(await deps.confirm(before))) return { ok: false, reason: 'cancelled' };
  // The same process, still without its terminal, after the answer.
  let after: LiveSession | null;
  try {
    after = terminalGoneTarget(await deps.collect(), pid, sessionId);
  } catch (err) {
    return { ok: false, reason: 'failed', error: String((err as Error)?.message ?? err) };
  }
  if (!after) return { ok: false, reason: 'changed' };
  try {
    deps.kill(after.pid);
  } catch (err) {
    return { ok: false, reason: 'failed', error: String((err as Error)?.message ?? err) };
  }
  return { ok: true };
};
