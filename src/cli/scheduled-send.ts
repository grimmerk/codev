/**
 * Scheduled sends: `codev session send --at <time> <target> "<text>"` stores
 * the message instead of sending it, and CodeV's main process sends it when
 * it is due (scheduled-send-runner.ts). `codev session scheduled` lists,
 * cancels or sends one now. Design: docs/session-send-design.md § 11.
 *
 * The store is a directory, one JSON file per message, so that two writers
 * (the CLI, a hook, the app's timer) never rewrite each other's data:
 *
 *   <store>/pending/<id>.json   waiting for its time, or — past it, with
 *                               `held` — for its closed session to run again
 *   <store>/sending/<id>.json   claimed by one process, being sent
 *   <store>/done/<id>.json      finished: sent · failed · expired · cancelled · unknown
 *   <store>/runner.json         the app's heartbeat (pid, last tick)
 *
 * Every file is written to a temporary name in the same directory and
 * renamed into place (atomic on one file system). A message changes state
 * by `rename`, which exactly one process can win: whoever renames
 * pending/<id>.json to sending/<id>.json owns it, and every other claimant
 * gets ENOENT. Nothing is ever retried — a send that may have arrived is
 * recorded, not repeated. A message to a session that is not running was not
 * sent at all: it goes back to pending/ and waits for the session, until it
 * is MAX_LATE_MS late like any other.
 *
 * <store> is `scheduled-sends` in CodeV's store directory: ~/.config/codev,
 * ~/.config/codev-<name> for a test instance (CODEV_INSTANCE), or
 * $CODEV_SCHEDULE_DIR when set.
 *
 * Imports nothing outside src/cli: the app ships this folder compiled by tsc
 * with no bundling (forge.config.ts).
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { Sender } from './session-send';

/** A due message more than this late is not sent: CodeV was not running, or its session was closed. */
export const MAX_LATE_MS = 24 * 60 * 60 * 1000;
/** A claim older than this is closed as `unknown` (never resent): its process most likely stopped. */
export const STALE_CLAIM_MS = 5 * 60 * 1000;
/** Finished records older than this are deleted by the runner. */
export const DONE_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
/** How old the runner's heartbeat may be before the CLI says no CodeV is firing. */
export const RUNNER_FRESH_MS = 2 * 60 * 1000;

export interface ScheduledSend {
  v: 1;
  /** A UUID; also the message id the envelope shows (its first 8 characters). */
  id: string;
  /** The target as given (`codev session send`'s syntax), resolved only when sent. */
  target: string;
  text: string;
  /** ISO time it is due. */
  dueAt: string;
  createdAt: string;
  /** Who scheduled it: the sender's display name (a session title, --from-name, `a terminal`). */
  creator: string;
  /** The sender as it was when scheduled; the envelope is rendered from it. */
  sender: Sender;
  noReply: boolean;
  /** The folder it was scheduled from: a `codex:<folder>` target is resolved against it. */
  cwd: string;
  /** Scheduling again with the same key replaces the pending one (`--key`). */
  key?: string;
  /** The caller's Claude account: a `codex:<folder>` target is resolved under it, as an immediate send would be. */
  account?: string;
  /**
   * Set when it was due and its session was not running: since when it waits,
   * and for which session. From then on it goes to that session only: a title
   * resolved again hours later could name another one. `retries` counts the
   * times the session looked reachable and was not, `triedAt` the last one.
   */
  held?: { since: string; sessionId: string; retries: number; triedAt: string };
}

export type Outcome = 'sent' | 'failed' | 'expired' | 'cancelled' | 'unknown';

export interface DoneRecord extends ScheduledSend {
  outcome: Outcome;
  finishedAt: string;
  /** How it went: the route, or why it was not sent. */
  detail: string;
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

const HHMM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const REL_RE = /^\+(\d{1,5})(m|h)$/;
const ISO_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/**
 * When `--at <raw>` is due, relative to `now`. Forms:
 *   HH:MM                 local time: today, or tomorrow when that has passed
 *   +<n>m | +<n>h         that many minutes / hours from now
 *   YYYY-MM-DDTHH:MM[:SS] local time, or with Z / ±HH:MM (a space for T works too)
 * A time that has already passed is refused (HH:MM never is). Pure.
 */
export const parseAt = (
  raw: string,
  now: Date,
): { at: Date } | { error: string } => {
  const s = (raw || '').trim();
  const hm = HHMM_RE.exec(s);
  if (hm) {
    const [h, m] = [Number(hm[1]), Number(hm[2])];
    const at = new Date(now);
    at.setHours(h, m, 0, 0);
    if (at.getTime() <= now.getTime()) {
      // Set the clock time again on the new day: today's could have been a
      // daylight-saving gap that setHours moved by an hour.
      at.setDate(at.getDate() + 1);
      at.setHours(h, m, 0, 0);
    }
    return { at };
  }
  const rel = REL_RE.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    if (n === 0) return { error: `--at ${s}: give a positive amount` };
    return {
      at: new Date(now.getTime() + n * (rel[2] === 'h' ? 3600000 : 60000)),
    };
  }
  if (ISO_RE.test(s)) {
    const t = Date.parse(s.replace(' ', 'T'));
    // Date.parse rolls 2026-02-30 over to March: check the written fields.
    const [y, mo, d] = s.slice(0, 10).split('-').map(Number);
    const [hh, mi] = s.slice(11, 16).split(':').map(Number);
    const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    if (
      Number.isNaN(t) ||
      mo < 1 ||
      mo > 12 ||
      d < 1 ||
      d > days ||
      hh > 23 ||
      mi > 59
    ) {
      return { error: `--at ${s}: not a valid date and time` };
    }
    if (t <= now.getTime()) return { error: `--at ${s}: that time has passed` };
    return { at: new Date(t) };
  }
  return {
    error: `--at ${s || '""'}: write HH:MM, +<n>m, +<n>h or an ISO date-time (2026-12-22T11:33, Z or +08:00 allowed)`,
  };
};

/** What to do with a pending message now. Pure. */
export const dueState = (
  dueAt: string,
  now: Date,
): 'wait' | 'send' | 'expired' => {
  const t = Date.parse(dueAt);
  if (Number.isNaN(t)) return 'expired';
  const late = now.getTime() - t;
  if (late < 0) return 'wait';
  return late > MAX_LATE_MS ? 'expired' : 'send';
};

// ---------------------------------------------------------------------------
// Where the store is
// ---------------------------------------------------------------------------

/** The same rule as instance.ts `instanceName` (a test keeps the two in step). */
const INSTANCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * The store directory for this process's environment. Throws on an unusable
 * CODEV_INSTANCE rather than falling back to the real store, as instance.ts
 * does. Pure.
 */
export const scheduleDir = (
  env: Record<string, string | undefined>,
  home: string,
): string => {
  const set = env.CODEV_SCHEDULE_DIR;
  if (set && set.trim()) return path.resolve(set.trim());
  const raw = env.CODEV_INSTANCE;
  if (raw === undefined || raw.trim() === '')
    return path.join(home, '.config', 'codev', 'scheduled-sends');
  const name = raw.trim();
  if (!INSTANCE_NAME_RE.test(name))
    throw new Error(
      `CODEV_INSTANCE=${JSON.stringify(raw)} is not a valid instance name`,
    );
  return path.join(home, '.config', `codev-${name}`, 'scheduled-sends');
};

export const defaultScheduleDir = (): string =>
  scheduleDir(process.env, os.homedir());

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const sub = (dir: string, state: 'pending' | 'sending' | 'done') =>
  path.join(dir, state);
const fileOf = (
  dir: string,
  state: 'pending' | 'sending' | 'done',
  id: string,
) => path.join(sub(dir, state), `${id}.json`);

/** Write `obj` to `file` atomically: a temporary name in the same folder, then rename. */
export const writeJsonAtomic = (file: string, obj: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`,
  );
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1) + '\n', { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // gone already
    }
    throw e;
  }
};

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as T;
  } catch {
    return null;
  }
};

const SENDER_KINDS = ['claude', 'codex', 'terminal'];

const isEntry = (o: unknown): o is ScheduledSend => {
  const e = o as ScheduledSend;
  if (!e || typeof e !== 'object') return false;
  const s = e.sender as Sender | undefined;
  return (
    typeof e.id === 'string' &&
    ID_RE.test(e.id) &&
    typeof e.target === 'string' &&
    typeof e.text === 'string' &&
    typeof e.dueAt === 'string' &&
    typeof e.createdAt === 'string' &&
    typeof e.creator === 'string' &&
    typeof e.cwd === 'string' &&
    typeof e.noReply === 'boolean' &&
    (e.key === undefined || typeof e.key === 'string') &&
    (e.account === undefined || typeof e.account === 'string') &&
    (e.held === undefined ||
      (!!e.held &&
        typeof e.held.since === 'string' &&
        typeof e.held.sessionId === 'string' &&
        typeof e.held.retries === 'number' &&
        typeof e.held.triedAt === 'string')) &&
    !!s &&
    typeof s === 'object' &&
    SENDER_KINDS.includes(s.kind) &&
    typeof s.name === 'string' &&
    (s.replyTo === null || typeof s.replyTo === 'string')
  );
};

/** Records in one state folder, oldest due first. Unreadable or foreign files are skipped. */
export const listState = <T extends ScheduledSend = ScheduledSend>(
  dir: string,
  state: 'pending' | 'sending' | 'done',
): T[] => {
  let names: string[];
  try {
    names = fs.readdirSync(sub(dir, state));
  } catch {
    return [];
  }
  const out: T[] = [];
  for (const n of names) {
    if (!n.endsWith('.json') || n.startsWith('.')) continue;
    const o = readJson<T>(path.join(sub(dir, state), n));
    if (isEntry(o) && `${o.id}.json` === n) out.push(o);
  }
  return out.sort(
    (a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id),
  );
};

export const listPending = (dir: string): ScheduledSend[] =>
  listState(dir, 'pending');

/** Store a new pending message. */
export const addScheduled = (dir: string, entry: ScheduledSend): void => {
  if (!ID_RE.test(entry.id)) throw new Error(`not an id: ${entry.id}`);
  writeJsonAtomic(fileOf(dir, 'pending', entry.id), entry);
};

/**
 * Take a pending message for this process: exactly one claimant wins.
 * Null when it is not pending (sent, cancelled, claimed by another process).
 */
export const claim = (dir: string, id: string): ScheduledSend | null => {
  if (!ID_RE.test(id)) return null;
  fs.mkdirSync(sub(dir, 'sending'), { recursive: true, mode: 0o700 });
  const to = fileOf(dir, 'sending', id);
  try {
    fs.renameSync(fileOf(dir, 'pending', id), to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  // rename keeps the scheduling time; the claim's age is what closeStaleClaims measures.
  try {
    const t = new Date();
    fs.utimesSync(to, t, t);
  } catch {
    // gone already
  }
  const entry = readJson<ScheduledSend>(to);
  if (isEntry(entry)) return entry;
  // Claimed but unreadable: close it so it does not sit in sending/.
  writeJsonAtomic(fileOf(dir, 'done', id), {
    v: 1,
    id,
    target: '',
    text: '',
    dueAt: '',
    createdAt: '',
    creator: '',
    noReply: true,
    cwd: '',
    sender: { kind: 'terminal', name: '', replyTo: null },
    outcome: 'failed',
    finishedAt: new Date().toISOString(),
    detail: 'the stored file could not be read',
  });
  fs.rmSync(to, { force: true });
  return null;
};

/** Close a claimed message with its outcome. */
export const finish = (
  dir: string,
  entry: ScheduledSend,
  outcome: Outcome,
  detail: string,
  now = new Date(),
): DoneRecord => {
  const rec: DoneRecord = {
    ...entry,
    outcome,
    finishedAt: now.toISOString(),
    detail,
  };
  writeJsonAtomic(fileOf(dir, 'done', entry.id), rec);
  fs.rmSync(fileOf(dir, 'sending', entry.id), { force: true });
  fs.rmSync(cancelMark(dir, entry.id), { force: true });
  return rec;
};

/** Asks the process that is trying a message not to put it back (`release`). */
const cancelMark = (dir: string, id: string): string => path.join(sub(dir, 'sending'), `${id}.cancel`);

/**
 * Put a claimed message back: nothing was sent, since its session is not
 * running. Written to pending/ before the claim goes, so a crash in between
 * loses nothing: the leftover claim is overwritten by the next one, or
 * dropped by `closeStaleClaims`.
 *
 * While it was claimed, nobody could cancel or replace it. Both are looked
 * for before it is back, so that no other process can send it in between, and
 * once more after, so whichever side comes second sees the other. Returns
 * whether it waits, or the record it was closed with.
 */
export const release = (dir: string, entry: ScheduledSend): 'waits' | DoneRecord => {
  const why = calledOff(dir, entry);
  if (why) return finish(dir, entry, 'cancelled', why);
  writeJsonAtomic(fileOf(dir, 'pending', entry.id), entry);
  try {
    fs.rmSync(fileOf(dir, 'sending', entry.id), { force: true });
  } catch {
    // Waiting all the same: the next claim, or closeStaleClaims, removes it.
  }
  const since = calledOff(dir, entry);
  if (since) cancelScheduled(dir, entry.id, since);
  if (fs.existsSync(fileOf(dir, 'pending', entry.id))) return 'waits';
  return readJson<DoneRecord>(fileOf(dir, 'done', entry.id)) ?? 'waits';
};

/** Why a claimed message must not be sent: cancelled, or replaced by a newer one with its key. */
const calledOff = (dir: string, entry: ScheduledSend): string | null => {
  if (fs.existsSync(cancelMark(dir, entry.id))) return 'cancelled';
  if (!entry.key) return null;
  const newer = newestOfKey([...listPending(dir), entry], entry.key);
  return newer && newer.id !== entry.id ? `replaced by ${newer.id.slice(0, 8)}` : null;
};

/** The one of these with this key that counts: the newest, then the greatest id. */
const newestOfKey = (list: readonly ScheduledSend[], key: string): ScheduledSend | null =>
  list
    .filter((e) => e.key !== undefined && sameKey(e.key) === sameKey(key))
    .reduce<ScheduledSend | null>(
      (best, e) =>
        !best || e.createdAt > best.createdAt || (e.createdAt === best.createdAt && e.id > best.id) ? e : best,
      null,
    );

/**
 * Cancel a pending message. False when it is not pending any more: then, if
 * it is being tried right now, it is marked, and not put back when nothing
 * was sent.
 */
export const cancelScheduled = (
  dir: string,
  id: string,
  why = 'cancelled',
): boolean => {
  let e = claim(dir, id);
  if (!e && ID_RE.test(id) && fs.existsSync(fileOf(dir, 'sending', id))) {
    fs.writeFileSync(cancelMark(dir, id), '', { mode: 0o600 });
    e = claim(dir, id); // put back meanwhile, before the mark was there
  }
  if (!e) return false;
  finish(dir, e, 'cancelled', why);
  return true;
};

/**
 * The pending message an id or id prefix (4+ hex) names. Pure over the list.
 */
export const findById = (
  list: ScheduledSend[],
  idOrPrefix: string,
): { entry: ScheduledSend } | { error: string; code: 1 | 2 } => {
  const q = idOrPrefix.trim().toLowerCase();
  if (!/^[0-9a-f-]{4,36}$/.test(q))
    return { error: `"${idOrPrefix}" is not an id or id prefix`, code: 2 };
  const hits = list.filter((e) => e.id.startsWith(q));
  if (hits.length === 0)
    return { error: `no pending scheduled send ${idOrPrefix}`, code: 1 };
  if (hits.length > 1)
    return {
      error: `${hits.length} pending scheduled sends start with ${idOrPrefix}; give more of the id`,
      code: 2,
    };
  return { entry: hits[0] };
};

/**
 * The key of a message that continues a session: `resume:<session id>`. Any
 * program may set it (a hook that pauses sessions, a script); CodeV then
 * leaves that session's loop to the message (pending-loop.ts).
 */
export const RESUME_KEY = 'resume:';

/** A key as it counts: the spelling used before `resume:` was documented (until 1.0.105) is the same key. */
export const sameKey = (key: string): string => key.replace(/^quiet-guard:/, RESUME_KEY);

/**
 * One pending message per key (`--key`): every pending message with this key
 * except the NEWEST (createdAt, then id) is cancelled. Every process computes
 * the same newest, so two schedulers racing on one key cannot cancel each
 * other and leave none: both cancel the older. `kept` is the survivor —
 * not `myId` when a newer one with the same key appeared meanwhile.
 */
export const replaceKeyed = (
  dir: string,
  key: string,
  myId: string,
): { cancelled: string[]; kept: string } => {
  const same = listPending(dir).filter((e) => e.key !== undefined && sameKey(e.key) === sameKey(key));
  const newest = newestOfKey(same, key);
  const kept = newest ? newest.id : myId;
  const cancelled: string[] = [];
  for (const e of same) {
    if (
      e.id !== kept &&
      cancelScheduled(dir, e.id, `replaced by ${kept.slice(0, 8)}`)
    )
      cancelled.push(e.id);
  }
  return { cancelled, kept };
};

// ---------------------------------------------------------------------------
// Firing (the app's timer, and `scheduled --now`)
// ---------------------------------------------------------------------------

/** How one delivery went. */
export interface DeliveryResult {
  ok: boolean;
  detail: string;
  /** Nothing was sent, because this session is not running: the message can wait for it. */
  notRunning?: string;
  /** It may have arrived all the same: recorded as `unknown`, never sent again. */
  unsure?: boolean;
}

/** A claim older than STALE_CLAIM_MS; null when its file is gone. */
const isStaleClaim = (dir: string, id: string, now: Date): boolean | null => {
  try {
    const { mtimeMs } = fs.statSync(fileOf(dir, 'sending', id));
    return now.getTime() - mtimeMs > STALE_CLAIM_MS;
  } catch {
    return null;
  }
};

/**
 * Messages that will still go out or are going out now. Left out, although
 * the runner may not have closed them yet: one too late to be sent, a stale
 * claim, which is never sent again, and a claim that is finished already
 * (`finish` writes done/ before it removes sending/).
 */
export const listUnsent = (dir: string, now: Date): ScheduledSend[] => [
  ...listPending(dir).filter((e) => dueState(e.dueAt, now) !== 'expired'),
  ...listState(dir, 'sending').filter(
    (e) =>
      isStaleClaim(dir, e.id, now) === false &&
      !fs.existsSync(fileOf(dir, 'done', e.id)),
  ),
];

/**
 * Close claims older than STALE_CLAIM_MS (by the file time `claim` sets):
 * outcome `unknown`, never resent. Normally that means the process sending
 * it stopped; a delivery still running after 5 minutes is closed too, and
 * its own result then overwrites this record.
 */
export const closeStaleClaims = (dir: string, now: Date): string[] => {
  const out: string[] = [];
  for (const e of listState(dir, 'sending')) {
    if (isStaleClaim(dir, e.id, now)) {
      if (
        fs.existsSync(fileOf(dir, 'done', e.id)) ||
        fs.existsSync(fileOf(dir, 'pending', e.id))
      ) {
        // Finished, or put back to wait, but its sending/ file was not removed.
        fs.rmSync(fileOf(dir, 'sending', e.id), { force: true });
        continue;
      }
      finish(
        dir,
        e,
        'unknown',
        'the process sending it stopped before recording the result; not resent (it may have arrived)',
        now,
      );
      out.push(e.id);
    }
  }
  return out;
};

/** Delete finished records older than DONE_KEEP_MS. */
export const pruneDone = (dir: string, now: Date): number => {
  let n = 0;
  for (const d of listState<DoneRecord>(dir, 'done')) {
    const t = Date.parse(d.finishedAt);
    if (!Number.isNaN(t) && now.getTime() - t > DONE_KEEP_MS) {
      fs.rmSync(fileOf(dir, 'done', d.id), { force: true });
      n++;
    }
  }
  return n;
};

/**
 * One pass: every pending message that is due is claimed and delivered;
 * one too late (MAX_LATE_MS) is closed as `expired` without sending. Sends
 * run one after another, in due order. Returns what it closed.
 *
 * A message whose session is closed is put back and waits, and is returned as
 * `held`. `runningNow` answers cheaply which sessions run, so that waiting
 * costs no delivery attempt (resolving a target reads every account's
 * history) until its session does.
 */
export const fireDue = async (
  dir: string,
  now: () => Date,
  deliver: (e: ScheduledSend) => Promise<DeliveryResult>,
  runningNow?: () => ReadonlySet<string>,
): Promise<(DoneRecord | HeldRecord)[]> => {
  const done: (DoneRecord | HeldRecord)[] = [];
  let running: ReadonlySet<string> | undefined;
  for (const e of listPending(dir)) {
    const st = dueState(e.dueAt, now());
    if (st === 'wait') continue;
    if (st === 'send' && e.held && runningNow) {
      if (now().getTime() < nextTry(e.held)) continue;
      try {
        running ??= runningNow();
      } catch {
        running = new Set(); // unknown: the next pass asks again, the others go out
      }
      if (!running.has(e.held.sessionId)) continue;
    }
    const mine = claim(dir, e.id);
    if (!mine) continue; // another process has it
    if (st === 'expired') {
      done.push(
        finish(
          dir,
          mine,
          'expired',
          mine.held
            ? `not sent: its session was closed at ${mine.held.since}, and CodeV could not reach it within ${MAX_LATE_MS / 3600000} h of ${mine.dueAt}`
            : `not sent: more than ${MAX_LATE_MS / 3600000} h overdue when CodeV next looked (it was not running at ${mine.dueAt})`,
          now(),
        ),
      );
      continue;
    }
    // Called off while another process had it.
    const why = calledOff(dir, mine);
    done.push(why ? finish(dir, mine, 'cancelled', why, now()) : await deliverClaimed(dir, mine, deliver, now));
  }
  return done;
};

/**
 * When a waiting message may be tried again. The cheap look can go on seeing
 * a session that delivery then does not find (a file left by a killed
 * process, whose pid another one has now): each such miss doubles the pause,
 * up to 15 minutes.
 */
const nextTry = (held: NonNullable<ScheduledSend['held']>): number =>
  held.retries === 0
    ? 0
    : Date.parse(held.triedAt) + Math.min(15 * 60_000, 20_000 * 2 ** Math.min(held.retries, 10));

/** Not finished: put back to wait for its session. */
export interface HeldRecord extends ScheduledSend {
  outcome: 'held';
  detail: string;
}

/**
 * Deliver a message this process has claimed and record the outcome, or put
 * it back when its session is not running. Never throws.
 */
export const deliverClaimed = async (
  dir: string,
  e: ScheduledSend,
  deliver: (e: ScheduledSend) => Promise<DeliveryResult>,
  now: () => Date = () => new Date(),
): Promise<DoneRecord | HeldRecord> => {
  let r: DeliveryResult;
  try {
    r = await deliver(e);
  } catch (err) {
    r = { ok: false, detail: (err as Error).message || String(err) };
  }
  const outcome: Outcome = r.ok ? 'sent' : r.unsure ? 'unknown' : 'failed';
  if (!r.ok && r.notRunning) {
    // `scheduled --now` before its time: it still waits for the time first.
    const due = dueState(e.dueAt, now()) !== 'wait';
    const waiting: ScheduledSend = due
      ? {
          ...e,
          held: {
            since: e.held?.since ?? now().toISOString(),
            sessionId: r.notRunning,
            retries: e.held ? e.held.retries + 1 : 0,
            triedAt: now().toISOString(),
          },
        }
      : e;
    try {
      const then = release(dir, waiting);
      return then === 'waits' ? { ...waiting, outcome: 'held', detail: r.detail } : then;
    } catch {
      // It could not be put back: recorded as failed below.
    }
  }
  try {
    return finish(dir, e, outcome, r.detail, now());
  } catch (err) {
    // The send happened (or failed) either way; only the record could not be written.
    return {
      ...e,
      outcome,
      finishedAt: now().toISOString(),
      detail: `${r.detail} (the outcome could not be recorded: ${(err as Error).message})`,
    };
  }
};

export interface RunnerBeat {
  pid: number;
  at: string;
  instance: string | null;
}

export const writeHeartbeat = (dir: string, beat: RunnerBeat): void =>
  writeJsonAtomic(path.join(dir, 'runner.json'), beat);

/**
 * Whether a CodeV that fires scheduled sends looked at this store recently.
 * `alive` checks the pid. Pure apart from the read.
 */
export const runnerStatus = (
  dir: string,
  now: Date,
  alive: (pid: number) => boolean,
): { running: boolean; lastTick: string | null } => {
  const b = readJson<RunnerBeat>(path.join(dir, 'runner.json'));
  if (!b || typeof b.pid !== 'number' || typeof b.at !== 'string')
    return { running: false, lastTick: null };
  const fresh = now.getTime() - Date.parse(b.at) <= RUNNER_FRESH_MS;
  return { running: fresh && alive(b.pid), lastTick: b.at };
};

export const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

// ---------------------------------------------------------------------------
// `codev session scheduled`
// ---------------------------------------------------------------------------

export const SCHEDULED_USAGE = `codev session scheduled [--all] [--pretty]      pending scheduled sends (--all: and finished ones)
codev session scheduled --cancel <id> [--pretty]
codev session scheduled --now <id> [--pretty]     send it now, from this process

A message whose Claude session is closed at its time is not lost: it waits, and
is sent soon after the session runs again (usually within 20 s), up to 24 h
after its time. A closed session is never started.`;

export interface ScheduledCliDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  dir: string;
  now: () => Date;
  /** Send one claimed message now (the CLI's own route: peer socket / Codex). */
  deliver: (e: ScheduledSend) => Promise<DeliveryResult>;
  alive?: (pid: number) => boolean;
}

const firstLine = (s: string, n = 80): string => {
  const l = s.split('\n')[0];
  return l.length > n ? l.slice(0, n - 1) + '…' : l;
};

const localTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** When a message still unsent is given up. */
const expiryOf = (e: ScheduledSend): string | null => {
  const t = Date.parse(e.dueAt);
  return Number.isNaN(t) ? null : new Date(t + MAX_LATE_MS).toISOString();
};

const row = (e: ScheduledSend | DoneRecord) => ({
  id: e.id,
  target: e.target,
  dueAt: e.dueAt,
  creator: e.creator,
  text: firstLine(e.text, 200),
  ...(e.key ? { key: e.key } : {}),
  ...('outcome' in e
    ? { outcome: e.outcome, finishedAt: e.finishedAt, detail: e.detail }
    : e.held
      ? { state: 'waiting-for-session', waitingSince: e.held.since, expiresAt: expiryOf(e) }
      : { state: 'scheduled' }),
});

/** `codev session scheduled …` */
export const runScheduledCli = async (
  args: string[],
  deps: ScheduledCliDeps,
): Promise<number> => {
  let pretty = false;
  let all = false;
  let cancel: string | undefined;
  let nowId: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--pretty') pretty = true;
    else if (a === '--all') all = true;
    else if (a === '--help' || a === '-h') {
      deps.out(SCHEDULED_USAGE);
      return 0;
    } else if (a === '--cancel' || a === '--now') {
      const v = args[++i];
      if (!v) {
        deps.err(`scheduled: ${a} needs an id\n\nUsage:\n${SCHEDULED_USAGE}`);
        return 2;
      }
      if (a === '--cancel') cancel = v;
      else nowId = v;
    } else {
      deps.err(
        `scheduled: unexpected argument "${a}"\n\nUsage:\n${SCHEDULED_USAGE}`,
      );
      return 2;
    }
  }
  const fail = (code: number, message: string): number => {
    deps.err(pretty ? message : JSON.stringify({ error: message }));
    return code;
  };
  if (cancel && nowId)
    return fail(2, 'scheduled: give --cancel or --now, not both');
  if (all && (cancel || nowId))
    return fail(
      2,
      'scheduled: --all lists; it does not go with --cancel or --now',
    );
  const pending = listPending(deps.dir);
  const pick = cancel ?? nowId;
  if (cancel && !pending.some((e) => e.id.startsWith(cancel.trim().toLowerCase()))) {
    // Being tried at this moment (a claim lasts a second, or a minute).
    const trying = findById(listState(deps.dir, 'sending'), cancel);
    if ('entry' in trying) {
      const { id } = trying.entry;
      if (!cancelScheduled(deps.dir, id))
        return fail(1, `scheduled: ${id.slice(0, 8)} is being sent right now; if that does not work out, it is cancelled (codev session scheduled --all shows which)`);
      deps.out(pretty ? `✓ cancelled ${id.slice(0, 8)}` : JSON.stringify({ cancelled: id }));
      return 0;
    }
  }
  if (pick) {
    const f = findById(pending, pick);
    if ('error' in f) return fail(f.code, `scheduled: ${f.error}`);
    const id = f.entry.id;
    if (cancel) {
      if (!cancelScheduled(deps.dir, id))
        return fail(
          1,
          `scheduled: ${id.slice(0, 8)} is no longer pending (sent or being sent)`,
        );
      deps.out(
        pretty
          ? `✓ cancelled ${id.slice(0, 8)}`
          : JSON.stringify({ cancelled: id }),
      );
      return 0;
    }
    const mine = claim(deps.dir, id);
    if (!mine)
      return fail(
        1,
        `scheduled: ${id.slice(0, 8)} is no longer pending (sent or being sent)`,
      );
    const rec = await deliverClaimed(deps.dir, mine, deps.deliver, deps.now);
    if (rec.outcome === 'held')
      return fail(1, `scheduled: ${id.slice(0, 8)} not sent, and still scheduled: ${rec.detail}`);
    if (rec.outcome !== 'sent')
      return fail(1, `scheduled: ${id.slice(0, 8)} not sent: ${rec.detail}`);
    deps.out(
      pretty
        ? `✓ sent ${id.slice(0, 8)}: ${rec.detail}`
        : JSON.stringify({ sent: id, detail: rec.detail }),
    );
    return 0;
  }
  const runner = runnerStatus(deps.dir, deps.now(), deps.alive ?? pidAlive);
  const done = all
    ? listState<DoneRecord>(deps.dir, 'done').sort((a, b) =>
        b.finishedAt.localeCompare(a.finishedAt),
      )
    : [];
  if (!pretty) {
    deps.out(
      JSON.stringify({
        pending: pending.map(row),
        ...(all ? { done: done.map(row) } : {}),
        runner,
      }),
    );
    return 0;
  }
  if (!pending.length) deps.out('No pending scheduled sends.');
  for (const e of pending) {
    deps.out(
      `${e.id.slice(0, 8)}  ${localTime(e.dueAt)}  → ${e.target}  (from ${e.creator})  ${firstLine(e.text)}` +
        (e.held ? `\n          its session is closed: sent once it can be reached again, until ${localTime(expiryOf(e) ?? '')}` : ''),
    );
  }
  if (all) {
    for (const d of done) {
      deps.out(
        `${d.id.slice(0, 8)}  ${localTime(d.dueAt)}  ${d.outcome.toUpperCase()}  → ${d.target}  ${firstLine(d.detail)}`,
      );
    }
  }
  if (!runner.running) {
    deps.out(
      `No CodeV is firing scheduled sends right now${runner.lastTick ? ` (last seen ${localTime(runner.lastTick)})` : ''}: they wait for the next CodeV start.`,
    );
  }
  return 0;
};
