/**
 * The app side of scheduled sends (src/cli/scheduled-send.ts): a timer in
 * the main process that sends every stored message when it is due, and the
 * ones that fell due while CodeV was not running when it starts (catch-up;
 * more than MAX_LATE_MS late they are closed as `expired`, not sent). There
 * is no launchd job: with CodeV not running, a message waits for its start.
 * A message whose session is closed waits as well, and goes out on the first
 * pass after the session runs again; no session is ever started for it.
 *
 * Delivery is `codev session send`'s own (deliverScheduledWith), plus one
 * route only the app has: a Claude session running in the background
 * (`claude --bg`) with no `claude attach` viewer gets the message as a real
 * next turn through a hidden `claude --resume <id> "<text>"`
 * (background-reply.ts, the route the Sessions view uses to reply).
 * Everything else — a session in a terminal tab, a background session with
 * a viewer or one waiting on a prompt, a Codex thread — goes the way the CLI
 * sends it (peer socket / `codex queue`). Design: docs/session-send-design.md § 11.
 */
import type { HiddenSendOutcome } from './background-reply';
import type { LiveSession } from './live-sessions';
import {
  closeStaleClaims,
  DeliveryResult,
  DoneRecord,
  HeldRecord,
  fireDue,
  pruneDone,
  ScheduledSend,
  writeHeartbeat,
} from './cli/scheduled-send';
import type { SendDeps } from './cli/session-send';

/** How often the store is looked at. A message is sent at most this late. */
export const RUNNER_INTERVAL_MS = 20000;
/** How often finished records are pruned. */
const PRUNE_EVERY_MS = 60 * 60 * 1000;

export interface BackgroundRouteDeps {
  liveProcesses: (sessionId: string) => Promise<LiveSession[]>;
  statusOf: (sessionId: string) => Promise<{ status?: string } | undefined>;
  sendToBackground?: (req: {
    sessionId: string;
    proc: LiveSession;
    text: string;
    line?: string | null;
  }) => Promise<HiddenSendOutcome>;
  /** As in `ReplyDeps`: made before the last look at the session. */
  backgroundLine?: (req: {
    sessionId: string;
    proc: LiveSession;
    text: string;
  }) => Promise<string | null>;
}

/**
 * `SendDeps.viaBackground` over the reply machinery: a real next turn for a
 * background session with no viewer, or null to use the peer socket.
 *   - not a background session, or it has a viewer → null (peer socket)
 *   - waiting on a prompt (needs-attention) → null: a peer message is held
 *     until the prompt is answered and can never answer it
 *   - the hidden resume could not start → null: nothing was sent, so the
 *     peer socket is safe to try
 *   - started, but the transcript did not show the text in time → failed,
 *     NOT retried through the socket (it may have arrived; a second route
 *     would deliver it twice)
 */
export const backgroundRoute =
  (deps: BackgroundRouteDeps): NonNullable<SendDeps['viaBackground']> =>
  async (sessionId, content) => {
    if (!deps.sendToBackground) return null;
    let procs: LiveSession[];
    try {
      procs = await deps.liveProcesses(sessionId);
    } catch {
      return null;
    }
    const bg = procs.find((p) => p.background && !p.viewer);
    if (!bg) return null;
    const request = { sessionId, proc: bg, text: content };
    const line = await deps.backgroundLine?.(request);
    const st = await deps.statusOf(sessionId).catch((): undefined => undefined);
    if (st?.status === 'needs-attention') return null;
    const out = await deps.sendToBackground({ ...request, line });
    if (out.kind === 'sent') {
      return {
        ok: true,
        route: 'background-resume',
        note: `delivered as the next turn of background session ${sessionId.slice(0, 8)} (its transcript showed it after ${Math.max(1, Math.round(out.afterMs / 1000))} s)`,
      };
    }
    // Ended meanwhile: the socket finds nobody, and the message waits for the session.
    if (out.kind === 'spawn-failed' || out.kind === 'ended') return null;
    return {
      ok: false,
      route: 'background-unconfirmed',
      note: `handed to background session ${sessionId.slice(0, 8)} through a hidden claude --resume, but delivery was not confirmed (its transcript did not show it in time); not resent — check the session before sending it again, it may have arrived`,
    };
  };

/** What one pass closed, or put back to wait. */
type Passed = (DoneRecord | HeldRecord)[];

export interface RunnerOptions {
  dir: string;
  /** Send one claimed message. */
  deliver: (e: ScheduledSend) => Promise<DeliveryResult>;
  /** Which sessions could take a message, told cheaply; asked while one waits. */
  runningNow?: () => ReadonlySet<string>;
  now?: () => Date;
  intervalMs?: number;
  instance: string | null;
  log?: (line: string) => void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

/**
 * Start the timer; the first pass runs at once (the catch-up). Passes never
 * overlap: a slow send (a hidden resume can take a minute) delays the next.
 */
export const startScheduledSendRunner = (
  o: RunnerOptions,
): { stop: () => void; tick: () => Promise<Passed> } => {
  const now = o.now ?? (() => new Date());
  const log = o.log ?? ((l: string) => console.log(l));
  let busy: Promise<Passed> | null = null;
  let lastPrune = 0;
  const pass = async (): Promise<Passed> => {
    try {
      writeHeartbeat(o.dir, {
        pid: process.pid,
        at: now().toISOString(),
        instance: o.instance,
      });
      for (const id of closeStaleClaims(o.dir, now()))
        log(`[scheduled-send] ${id.slice(0, 8)} unknown (stale claim)`);
      const done = await fireDue(o.dir, now, o.deliver, o.runningNow);
      for (const d of done)
        log(`[scheduled-send] ${d.id.slice(0, 8)} ${d.outcome}: ${d.detail}`);
      if (now().getTime() - lastPrune > PRUNE_EVERY_MS) {
        lastPrune = now().getTime();
        pruneDone(o.dir, now());
      }
      return done;
    } catch (e) {
      log(`[scheduled-send] pass failed: ${(e as Error).message}`);
      return [];
    }
  };
  const beat = () => {
    try {
      writeHeartbeat(o.dir, {
        pid: process.pid,
        at: now().toISOString(),
        instance: o.instance,
      });
    } catch {
      // the pass reports store errors
    }
  };
  const tick = (): Promise<Passed> => {
    if (busy) {
      beat(); // a long batch (slow hidden resumes) is still a running runner
      return busy;
    }
    busy = pass().finally(() => {
      busy = null;
    });
    return busy;
  };
  void tick();
  const si =
    o.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const ci =
    o.clearInterval ??
    ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>));
  const handle = si(() => void tick(), o.intervalMs ?? RUNNER_INTERVAL_MS);
  return { stop: () => ci(handle), tick };
};
