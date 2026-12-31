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
 * With any other word the session itself asks: a subagent, after the turn.
 *
 * And it says whether a turn runs, which the hook's file does not when no hook
 * fires: a usage limit ends a turn (the file says `working` for ever), a
 * finished background task begins one (the file says `idle`). So this is the
 * one place where a session's state is decided, for the window, the pill, and
 * the list and the conversation of the remote page.
 *
 * When in doubt the request stays shown: a pill that stays too long is a
 * nuisance, a pill that leaves an open prompt unnoticed is a failure.
 *
 * No I/O here: the registrations (answered-registrations.ts) and the clock
 * are passed in.
 */
import type { Registration } from './cli/session-self';
import { STALE_WORKING_SEC } from './session-dot-status';

/** The registration fields read here. */
export type AnsweredRegistration = Pick<
  Registration,
  'sessionId' | 'status' | 'statusUpdatedAt' | 'entrypoint' | 'waitingFor'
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
  /** `prompt`: the session asks; else it can be a dialog that the user opened. */
  | { kind: 'waiting'; atMs: number; prompt: boolean }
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
    if (r.status === 'waiting') return { kind: 'waiting', atMs, prompt: !!r.waitingFor && r.waitingFor !== 'dialog open' };
    // `shell`: the turn is over and a background command still runs.
    const status =
      r.status === 'busy' ? 'working' : r.status === 'idle' || r.status === 'shell' ? 'idle' : null;
    if (status && (!latest || atMs > latest.atMs)) latest = { kind: 'moved-on', status, atMs };
  }
  return latest;
};

/** What is shown in place of the hook's words; the entry's other fields stay. */
interface Correction {
  status: 'needs-attention' | 'working' | 'idle';
  timestamp: number;
  msg?: string;
  /** Claude Code itself says that the turn runs: it is not a stale `working` (session-dot-status.ts). */
  busy?: true;
}

/** From here on a `working` needs Claude Code's own word: a minute before the dot takes it for stale. */
const LONG_TURN_SEC = STALE_WORKING_SEC - 60;

/** A `working` or `idle` entry as the registration knows it better; null: it stands as the hook wrote it. */
const corrected = (entry: HookEntry, said: Activity, now: number): Correction | null => {
  if (!said) return null;
  const at = typeof entry.timestamp === 'number' ? entry.timestamp : 0;
  const saidAt = Math.floor(said.atMs / 1000);
  const works = entry.status === 'working';
  if (said.kind === 'waiting') {
    return (works || said.prompt) && now - said.atMs >= ASK_DELAY_MS
      ? { status: 'needs-attention', timestamp: saidAt, msg: ASKS_IN_TERMINAL }
      : null;
  }
  // The hook's times are whole seconds: within the same one it may be the later word.
  const later = said.atMs >= (at + 1) * 1000;
  if (said.status === 'idle') return works && later ? { status: 'idle', timestamp: saidAt } : null;
  if (!works && !later) return null;
  const timestamp = works ? at : saidAt;
  if (now / 1000 - timestamp > LONG_TURN_SEC) return { status: 'working', timestamp, busy: true };
  return works ? null : { status: 'working', timestamp };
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
  /** Working or idle session → what its registration said last, when, and for which hook entry. */
  private readonly seen = new Map<string, { at: number; entry: unknown; said: Activity }>();
  private unsettled = false;
  /** The last `apply`: the entries to look at again as they came, and as shown (`hook`: by the hook alone). */
  private last: Record<string, HookEntry> = {};
  private shown = new Map<string, { status: unknown; hook: string }>();
  /** What was shown at the last publish: a mere read must not use up a change. */
  private published = new Map<string, { status: unknown; hook: string }>();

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
    // A session seen for the first time is news only when it is not what the hook says.
    return [...this.shown].some(([id, { status, hook }]) => (this.published.get(id)?.status ?? hook) !== status);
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
   * and a working or idle session as its registration knows it better
   * (`corrected`). An idle one is looked at only here, not again and again.
   */
  apply<T>(statuses: Record<string, T>): Record<string, T> {
    this.unsettled = false;
    const waiting = Object.keys(statuses).filter(
      (id) => (statuses[id] as HookEntry | null)?.status === 'needs-attention',
    );
    const others = Object.keys(statuses).filter((id) =>
      ['working', 'idle'].includes((statuses[id] as HookEntry | null)?.status as string),
    );
    for (const [id, at] of [...this.answers]) {
      if (!waiting.includes(id) && this.deps.now() - at > ANSWER_KEPT_MS) this.answers.delete(id);
    }
    for (const id of this.seen.keys()) if (!others.includes(id)) this.seen.delete(id);
    this.last = {};
    this.shown = new Map();
    if (waiting.length + others.length === 0) return statuses;

    const bySession = new Map<string, AnsweredRegistration[]>();
    for (const r of this.deps.registrations([...waiting, ...others])) {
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
      this.shown.set(id, { status: next?.status ?? entry.status, hook: 'working' });
      if (next) out[id] = { ...statuses[id], ...next };
      // An answer from the pill is looked at again too: it may not have landed.
      if (regs.length > 0 && (!next || this.answers.has(id))) this.unsettled = true;
    }
    for (const id of others) {
      const entry = statuses[id] as HookEntry;
      const hook = entry.status as string;
      const said = this.heard(id, entry, activityOf(bySession.get(id) ?? []));
      const next = said === 'gone' ? null : corrected(entry, said, this.deps.now());
      const status = next ? `${next.status}${next.busy ? ', busy' : ''}` : hook;
      // An idle one that was shown as something else has to be taken back once.
      if (next || hook === 'working' || this.published.get(id)?.hook === hook) {
        this.shown.set(id, { status, hook });
      }
      if (next) out[id] = { ...statuses[id], ...next };
      if (said !== 'gone' && (next || hook === 'working')) {
        this.last[id] = entry;
        this.unsettled = true;
      }
    }
    return out;
  }

  /**
   * What the registration says, or said a moment ago: one read that found
   * nothing changes nothing. `gone`: nothing for UNSEEN_MS.
   */
  private heard(id: string, entry: HookEntry, read: Activity): Activity | 'gone' {
    const now = this.deps.now();
    const was = this.seen.get(id);
    if (!read && was && was.entry === entry.timestamp) {
      if (now - was.at < UNSEEN_MS) return was.said;
      was.said = null;
      return 'gone';
    }
    const said = read ?? was?.said ?? null;
    this.seen.set(id, { at: now, entry: entry.timestamp, said });
    return said;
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
