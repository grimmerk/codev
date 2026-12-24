/**
 * "He has answered": takes a session off `needs-attention` when its
 * permission request is answered, not when the approved tool has finished.
 *
 * The status hook writes `needs-attention` at a PermissionRequest and the
 * next hook that fires is PostToolBatch, after the tool ran: allowing a
 * ten-minute build kept "1 needs you" up for ten minutes. No hook fires at
 * the answer itself. Two signals do say it:
 *
 *  1. The answer was given in the pill: CodeV knows at once (`noteAnswered`).
 *  2. Claude Code's own registration (`sessions/<pid>.json`) carries
 *     `status` / `statusUpdatedAt`: `waiting` while any prompt is open, a
 *     background subagent's included, and `busy` within ~0.1 s of the answer,
 *     wherever it was given (measured on 2.1.356; see
 *     docs/session-status-hooks-design.md, "Answered").
 *
 * This is a view over the hook's status files, never a write to them: every
 * CodeV on the machine and the hook itself share those files. main.ts lays it
 * over the statuses once, so the pill, the Sessions dots, `is:waiting` and
 * the request cards read the same answer.
 *
 * The second signal also works the other way round: a dialog that no hook
 * reports. A tool can draw its own (computer use asks for access or full
 * control that way), and Claude Code opens some itself (a sandbox request);
 * then the hook file still says `working` while the registration says
 * `waiting`. Such a session is shown as waiting too, after ASK_DELAY_MS. An
 * idle session that says `waiting` is not: there the user has just opened
 * /config or /model in the terminal (measured on 2.1.358: `waitingFor` is
 * `dialog open` for those as well, so the field cannot tell the two apart).
 *
 * When in doubt the request stays shown: a pill that stays too long is a
 * nuisance, a pill that leaves an open prompt unnoticed is a failure.
 *
 * No I/O here: the registrations (answered-registrations.ts) and the clock
 * are passed in.
 */
import type { Registration } from './cli/session-self';

/** The registration fields read here. */
export type AnsweredRegistration = Pick<
  Registration,
  'sessionId' | 'status' | 'statusUpdatedAt' | 'entrypoint'
>;

/**
 * How long an answer from the pill outweighs a registration that still says
 * `waiting`: Claude Code needs a moment to take the hook's decision. After
 * it, `waiting` means a prompt really is open (the decision did not land, or
 * another request took its place).
 */
export const ANSWER_GRACE_MS = 3_000;

/**
 * A status hook can be slow on a loaded machine and stamp the request a few
 * seconds after it was answered in the pill. An entry stamped up to this much
 * later than the answer is still that request, unless another one is pending.
 */
export const LATE_HOOK_MS = 5_000;

/** An answer is forgotten this long after it, once no hook entry waits: no late one can still come. */
const ANSWER_KEPT_MS = 2 * LATE_HOOK_MS;

/** A dialog no hook reported is shown after this long: one answered at once must not flash. */
export const ASK_DELAY_MS = 2_000;

/**
 * How long a working session without a readable registration is still looked
 * at: the file may be read while it is rewritten, and a new process is found
 * by the reader's next scan (every 10 s). After that its status file is taken
 * for the leftover of a session that has ended.
 */
export const UNSEEN_MS = 20_000;

/** The line under such a session in the pill's list: CodeV knows no more. */
export const ASKS_IN_TERMINAL = 'Asks something in the terminal';

interface HookEntry {
  status?: unknown;
  timestamp?: unknown;
}

/** One session's registrations as a single word on whether a prompt is open. */
type Activity =
  | { kind: 'waiting'; atMs: number }
  | { kind: 'moved-on'; status: 'working' | 'idle'; atMs: number }
  | null;

/**
 * Several registrations can name one session (a crashed process's file, the
 * hidden `claude --resume` of a reply, for a few seconds): one that says
 * `waiting` decides, else the latest. Only terminal and background sessions
 * count: whether VS Code or Claude Desktop keeps the field right for its own
 * permission dialog is not known.
 */
const activityOf = (regs: readonly AnsweredRegistration[]): Activity => {
  let latest: Activity = null;
  for (const r of regs) {
    if (r.entrypoint && r.entrypoint !== 'cli') continue;
    const atMs = r.statusUpdatedAt;
    if (!atMs) continue;
    if (r.status === 'waiting') return { kind: 'waiting', atMs };
    // `shell`: the turn is over and a background command still runs.
    const status =
      r.status === 'busy' ? 'working' : r.status === 'idle' || r.status === 'shell' ? 'idle' : null;
    if (status && (!latest || atMs > latest.atMs)) latest = { kind: 'moved-on', status, atMs };
  }
  return latest;
};

export interface AnsweredDeps {
  now: () => number;
  /** The registrations of these sessions' running processes, every account. */
  registrations: (sessionIds: string[]) => AnsweredRegistration[];
  /** Is a request of this session waiting for a click in the pill? */
  isPending: (sessionId: string) => boolean;
}

export class AnsweredStatuses {
  /** Session id → when it was answered in the pill (ms). */
  private readonly answers = new Map<string, number>();
  /** Working session → when its registration was last read, for which hook entry. */
  private readonly seen = new Map<string, { at: number; entry: unknown }>();
  /** Working session shown as waiting → since when (ms). */
  private readonly asking = new Map<string, number>();
  private unsettled = false;
  /** The last `apply`: its waiting entries as they came, and as shown. */
  private last: Record<string, HookEntry> = {};
  private shown = new Map<string, unknown>();
  /** What was shown at the last publish: a mere read must not use up a change. */
  private published = new Map<string, unknown>();

  constructor(private readonly deps: AnsweredDeps) {}

  /** Allow or Deny was applied to a request of this session, now. */
  noteAnswered(sessionId: string): void {
    this.answers.set(sessionId, this.deps.now());
  }

  /**
   * After the last `apply`: is there a reason to `recheck` soon? A running
   * session still waits, or works and may open a dialog, or a read (`get-session-statuses`) saw an answer
   * that was not published yet. False when every session is idle, and for a
   * status file whose session is gone.
   */
  get watching(): boolean {
    return this.unsettled || this.unpublished();
  }

  /** What the last `apply` returned went to every subscriber. */
  notePublished(): void {
    this.published = new Map(this.shown);
  }

  private unpublished(): boolean {
    // A working session seen for the first time is no news.
    return [...this.shown].some(([id, status]) => (this.published.get(id) ?? 'working') !== status);
  }

  /**
   * Read the registrations again for the entries of the last `apply`: true
   * when one is now shown differently than at the last publish. The caller
   * then publishes, so this counts as published.
   */
  recheck(): boolean {
    this.apply(this.last);
    const changed = this.unpublished();
    if (changed) this.notePublished();
    return changed;
  }

  /**
   * The hook statuses, with every answered request shown as what follows it,
   * and a working session whose dialog no hook reported as waiting.
   */
  apply<T>(statuses: Record<string, T>): Record<string, T> {
    this.unsettled = false;
    const waiting = Object.keys(statuses).filter(
      (id) => (statuses[id] as HookEntry | null)?.status === 'needs-attention',
    );
    const working = Object.keys(statuses).filter(
      (id) => (statuses[id] as HookEntry | null)?.status === 'working',
    );
    for (const [id, at] of [...this.answers]) {
      if (!waiting.includes(id) && this.deps.now() - at > ANSWER_KEPT_MS) this.answers.delete(id);
    }
    for (const id of this.seen.keys()) if (!working.includes(id)) this.seen.delete(id);
    for (const id of this.asking.keys()) if (!working.includes(id)) this.asking.delete(id);
    this.last = {};
    this.shown = new Map();
    if (waiting.length + working.length === 0) return statuses;

    const bySession = new Map<string, AnsweredRegistration[]>();
    for (const r of this.deps.registrations([...waiting, ...working])) {
      const list = bySession.get(r.sessionId);
      if (list) list.push(r);
      else bySession.set(r.sessionId, [r]);
    }
    const out = { ...statuses };
    for (const id of waiting) {
      const regs = bySession.get(id) ?? [];
      const entry = statuses[id] as HookEntry;
      const next = this.answered(id, entry, activityOf(regs));
      this.last[id] = entry;
      this.shown.set(id, next?.status ?? entry.status);
      if (next) out[id] = { ...statuses[id], ...next };
      // An answer from the pill is looked at again too: it may not have landed.
      if (regs.length > 0 && (!next || this.answers.has(id))) this.unsettled = true;
    }
    for (const id of working) {
      const activity = activityOf(bySession.get(id) ?? []);
      const now = this.deps.now();
      const stamp = (statuses[id] as HookEntry).timestamp;
      const seen = this.seen.get(id);
      if (activity || seen?.entry !== stamp) this.seen.set(id, { at: now, entry: stamp });
      else if (now - seen.at >= UNSEEN_MS) {
        this.asking.delete(id);
        // Shown as waiting until now: that has to be taken back once.
        if (this.published.get(id) === 'needs-attention') this.shown.set(id, 'working');
        continue;
      }
      // One read that found nothing changes nothing.
      if (activity?.kind === 'waiting' && now - activity.atMs >= ASK_DELAY_MS) this.asking.set(id, activity.atMs);
      else if (activity) this.asking.delete(id);
      const since = this.asking.get(id);
      const asks = since !== undefined;
      this.last[id] = statuses[id] as HookEntry;
      this.shown.set(id, asks ? 'needs-attention' : 'working');
      this.unsettled = true;
      if (asks) {
        out[id] = {
          ...statuses[id],
          status: 'needs-attention',
          timestamp: Math.floor(since / 1000),
          msg: ASKS_IN_TERMINAL,
        };
      }
    }
    return out;
  }

  /** What the entry becomes, or null while its request is (or may be) open. */
  private answered(
    id: string,
    entry: HookEntry,
    activity: Activity,
  ): { status: 'working' | 'idle'; timestamp: number } | null {
    const at = typeof entry.timestamp === 'number' ? entry.timestamp : 0;
    // The hook's timestamps are whole seconds: a change within the request's
    // own second can be the `busy` from just before the prompt.
    if (activity?.kind === 'moved-on' && activity.atMs >= (at + 1) * 1000) {
      this.answers.delete(id);
      return { status: activity.status, timestamp: Math.floor(activity.atMs / 1000) };
    }
    const answer = this.answers.get(id);
    if (answer === undefined) return null;
    const newRequest = this.deps.isPending(id) || at * 1000 > answer + LATE_HOOK_MS;
    const stillWaiting =
      activity?.kind === 'waiting' &&
      (activity.atMs > answer || this.deps.now() - answer > ANSWER_GRACE_MS);
    if (newRequest || stillWaiting) {
      this.answers.delete(id);
      return null;
    }
    return { status: 'working', timestamp: Math.floor(answer / 1000) };
  }
}
