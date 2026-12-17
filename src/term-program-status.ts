/**
 * Main-process half of OSC 7501 for the Term tab: which session the
 * program's reports describe, and the one record they leave.
 *
 * A report carries no session id. The Term tab has one pty, so:
 *
 * ```
 *  report ──► parse (program-status.ts) ──► root record
 *                                              │
 *  Term tab shell pid ──► its tty ──► the one registered claude process on
 *                                     that tty (live-sessions) ──► pid
 *                                              │
 *  sessions/<pid>.json, re-read on every report ──► session id
 *  (/clear and /branch move a running process to a new id)
 * ```
 *
 * It never guesses: no claude process on the tty, or two, leaves the
 * record unbound, and an unbound record changes no dot. The pid is cached
 * and re-resolved once that process is gone, or once the set of registered
 * pids changes (a second claude may have started on the tty, say after the
 * first was suspended with ⌃Z). The record is dropped on
 * a root `clear` (Claude Code sends one on /exit), when the bound process
 * exits, and when the pty exits or is respawned.
 */

import { normalizeTty } from './foreground-session';
import type { LiveSession, SessionRegistration } from './live-sessions';
import {
  applyReport,
  parseProgramStatus,
  type ProgramRecord,
} from './program-status';

export interface TermStatusDeps {
  /** The Term tab shell's pid, or null when no pty is running. */
  shellPid: () => number | null;
  /** `ps -o tty= -p <pid>`. */
  ttyOfPid: (pid: number) => Promise<string | null>;
  /** The live-sessions report's sessions. May throw. */
  liveSessions: () => Promise<LiveSession[]>;
  /** Every account's `sessions/<pid>.json`. */
  readRegistrations: () => SessionRegistration[];
  /** Whether a process still runs. */
  isAlive: (pid: number) => boolean;
  now: () => number;
}

interface Binding {
  pid: number;
  sessionId: string;
  /** Every registered pid when bound (`pidSet`): a new one may share the tty. */
  registeredPids: string;
}

const pidSet = (regs: readonly SessionRegistration[]): string =>
  regs
    .map((r) => r.pid)
    .sort((a, b) => a - b)
    .join(',');

export class TermProgramStatus {
  private record: ProgramRecord | null = null;
  private binding: Binding | null = null;
  // Reports are applied one at a time, in arrival order: binding may wait
  // on `ps`, and a later report must never land before an earlier one.
  private queue: Promise<unknown> = Promise.resolve();
  // Bumped by reset(), so a report still in the queue from the previous
  // pty cannot bring its record back.
  private generation = 0;

  constructor(private readonly deps: TermStatusDeps) {}

  /**
   * One forwarded OSC 7501 payload. Resolves true when what `current()`
   * returns may have changed (the caller then pushes statuses again).
   */
  report(payload: string): Promise<boolean> {
    // The pty this report came from is the one current now, not when its
    // turn in the queue comes.
    const generation = this.generation;
    const run = this.queue.then(() => this.apply(payload, generation));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async apply(payload: string, generation: number): Promise<boolean> {
    if (generation !== this.generation) return false;
    const report = parseProgramStatus(payload);
    if (!report) return false;
    const before = this.record;
    const next = applyReport(before, report, this.deps.now());
    if (next === before) return false;
    if (next) await this.bind(generation);
    if (generation !== this.generation) return false;
    this.record = next;
    if (!next) this.binding = null;
    return true;
  }

  /**
   * Bind to the claude process on the Term tab's tty, unless still bound.
   * `generation` is the pty the report came from: a reset() while `ps` runs
   * means the answer describes the old pty, so it is not kept.
   */
  private async bind(generation: number): Promise<void> {
    const regs = this.deps.readRegistrations();
    const registeredPids = pidSet(regs);
    if (
      this.binding &&
      this.binding.registeredPids === registeredPids &&
      this.deps.isAlive(this.binding.pid)
    ) {
      // Same process; its session id may have moved (/clear, /branch).
      const reg = regs.find((r) => r.pid === this.binding!.pid);
      if (reg) {
        this.binding = { ...this.binding, sessionId: reg.sessionId };
        return;
      }
      // No registration for it: resolve again rather than keep an old id.
    }
    this.binding = null;
    const shell = this.deps.shellPid();
    if (!shell) return;
    try {
      const tty = normalizeTty(await this.deps.ttyOfPid(shell));
      if (!tty) return;
      const onTty = (await this.deps.liveSessions()).filter(
        (s) => s.tty === tty && s.registered && s.sessionId,
      );
      if (onTty.length !== 1 || generation !== this.generation) return;
      this.binding = { pid: onTty[0].pid, sessionId: onTty[0].sessionId!, registeredPids };
    } catch {
      // ps failed: stay unbound; the next report tries again.
    }
  }

  /**
   * The record and the session it describes, or null: no record, not bound,
   * or the bound process has exited (`working` and `blocked` end with the
   * process, per the spec; so does the session's live dot).
   */
  current(): { sessionId: string; record: ProgramRecord } | null {
    if (!this.record || !this.binding) return null;
    if (!this.deps.isAlive(this.binding.pid)) {
      this.record = null;
      this.binding = null;
      return null;
    }
    return { sessionId: this.binding.sessionId, record: this.record };
  }

  /** The pty exited or was respawned: nothing it reported still holds. */
  reset(): boolean {
    this.generation++;
    const had = this.record !== null;
    this.record = null;
    this.binding = null;
    return had;
  }
}

/** `process.kill(pid, 0)`: true while the process exists (EPERM included). */
export const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === 'EPERM';
  }
};
