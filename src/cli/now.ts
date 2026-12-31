/**
 * `codev session now`: one answer to "what is going on", composed from the
 * sources of their own files (sessions, session-facts.ts, pr-state.ts,
 * usage-reading.ts, resources.ts). Pure: no file, no process, no network.
 *
 * The rule of this file: a source that failed is `null` here and a line in
 * `warnings`, never an empty list. "No open pull requests" after `gh` failed
 * would be believed.
 *
 * Design and measurements: docs/session-now-design.md.
 */
import { PullChange, pullChanges, PullState } from './pr-state';
import type { MachineState } from './resources';
import type { SessionFacts, TestRun } from './session-facts';
import { limitReset, stopIsNews } from './usage-limit';
import type { UsageReading } from './usage-reading';

/** What the sources know of one session. */
export interface NowSession {
  agent: 'claude' | 'codex';
  sessionId: string;
  title: string;
  account: string;
  projectPath: string;
  /** Null: could not be told (Codex). */
  live: boolean | null;
  background: boolean;
  /** As its agent reports it: busy, idle, waiting, … (Codex: active, idle). */
  status: string | null;
  /** Epoch ms of the last sign of life; 0 when unknown. */
  lastActivity: number;
  /** How another session writes to it (`codev session send`). */
  sendTo: string | null;
  /** Codex only: the CODEX_HOME the thread is in. */
  codexHome?: string;
  /** What it did since the time; null when that could not be read, and for Codex, whose files are not read for it. */
  facts: SessionFacts | null;
}

/** One item of `codev session waiting`. */
export interface NowWaiting {
  kind: string;
  text: string;
  since: number;
  /** Only its recap says so, not its own last words. */
  recap?: boolean;
  sessionId: string;
  account: string;
}

export interface NowInputs {
  at: number;
  since: number;
  sinceWhy: SinceWhy;
  sessions: NowSession[] | null;
  /** What `waiting` says of the Claude Code sessions; null when it did not answer. */
  waiting: NowWaiting[] | null;
  /** The prompts of Codex threads, from the threads' own list. */
  prompts?: NowWaiting[];
  prs: PullState[] | null;
  /** False: there are more pull requests than were read. */
  allPrs: boolean;
  /** When the user came back from the last break; 0 when there is none, or they are away. */
  back: number;
  usage: UsageReading[] | null;
  machine: MachineState | null;
  /** The sources that were left out on purpose: null there is no failure. */
  skipped: NowPart[];
  warnings: string[];
}

export const NOW_PARTS = ['sessions', 'prs', 'usage', 'machine'] as const;
export type NowPart = (typeof NOW_PARTS)[number];

/**
 * - `waiting`: a question, a prompt;
 * - `stopped`: its last turn ended at a usage limit or in another error, or was
 *   cut off with its process;
 * - `working`: a turn runs;
 * - `finished`: at rest, and it did something since the time;
 * - `idle`: at rest, and nothing was recorded since the time;
 * - `ended`: no process any more, it did something since the time.
 */
export type NowGroup = 'waiting' | 'stopped' | 'working' | 'finished' | 'idle' | 'ended';
export const NOW_GROUPS: readonly NowGroup[] = ['waiting', 'stopped', 'working', 'finished', 'ended', 'idle'];

export interface NowItem extends NowSession {
  /** For `waiting` and `stopped`: the kind and the words of `codev session waiting`. */
  asks: { kind: string; text: string; since: number; recap?: true } | null;
  /** For a usage limit: when it ends, null when its text does not say for certain. */
  limitResetsAt: number | null;
  /** Asked over two days ago, or stopped by a limit that ended over a day ago: it is still so, but no news. */
  old: boolean;
  /**
   * The user has been there: they wrote in it since they came back from the
   * last break, or after everything it did, and it has asked nothing new.
   */
  seen: boolean;
}

export interface NowPull extends PullState {
  changes: { what: PullChange; at: number; by?: string }[];
  /** The sessions that made or used it since the time. */
  sessions: { sessionId: string; title: string; account: string }[];
}

export interface NowReport {
  at: number;
  since: number;
  sinceWhy: SinceWhy;
  back: number;
  sessions: Record<NowGroup, NowItem[]> | null;
  prs: NowPull[] | null;
  allPrs: boolean;
  usage: UsageReading[] | null;
  machine: MachineState | null;
  skipped: NowPart[];
  warnings: string[];
}

/** The rule of "Waiting for you" too (waiting-view.ts): hardly a question gets its answer after two days. */
export const OLD_MS = 2 * 86_400_000;

/** The reason for `usage: null` when nobody writes readings. */
export const NO_USAGE = 'usage: no reading; the README says under "Usage limits" what can write one';

export type SinceWhy = 'asked' | 'last-break' | 'default';

/** A pause this long is a break: under it he is reading or typing elsewhere. */
export const BREAK_MS = 30 * 60_000;
const DAY = 86_400_000;
/** Nobody reads a week back, and every transcript of that time would be read. */
export const LONGEST_MS = 7 * DAY;

/**
 * The time to look back to when none is given: the last thing the user wrote
 * before the last break of half an hour or more. Not simply the last thing:
 * the first word after coming back would then empty the list that is being
 * worked through. `back`: the first thing they wrote after it, 0 while they
 * are away. Pure.
 */
export const lastBreak = (promptTimes: readonly number[], now: number): { since: number; back: number; why: SinceWhy } => {
  const times = promptTimes.filter((t) => t > now - LONGEST_MS && t <= now).sort((a, b) => b - a);
  let next = now;
  for (const t of times) {
    if (next - t >= BREAK_MS) return { since: t, back: next === now ? 0 : next, why: 'last-break' };
    next = t;
  }
  return { since: Math.min(next, now - DAY / 2), back: 0, why: 'default' };
};

/** `--since`: `90m`, `8h`, `2d`, `HH:MM` (the last such time) or a date; null when it is none or lies ahead. Pure. */
export const parseSince = (text: string, now: number): number | null => {
  const ago = /^(\d+(?:\.\d+)?)\s*(m|min|h|d)$/i.exec(text.trim());
  if (ago) return now - Number(ago[1]) * { m: 60_000, h: 3600_000, d: DAY }[ago[2][0].toLowerCase() as 'm' | 'h' | 'd'];
  const clock = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (clock && Number(clock[1]) < 24 && Number(clock[2]) < 60) {
    const d = new Date(now);
    d.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    if (d.getTime() > now) d.setDate(d.getDate() - 1);
    return d.getTime();
  }
  // Only a full date: `Date.parse` also takes "5" for a year. And a date
  // alone it takes for midnight in Greenwich, with a time for the local one.
  const full = /^\d{4}-\d{2}-\d{2}(.*)$/s.exec(text.trim());
  const t = full ? Date.parse(full[1] ? text.trim() : `${text.trim()}T00:00`) : NaN;
  return Number.isFinite(t) && t <= now ? t : null;
};

const keyOf = (s: { account: string; sessionId: string }): string => `${s.account}\0${s.sessionId}`;

/** The kinds of `codev session waiting` that ask nothing: the session stands still. */
const STOPS = new Set(['usage-limit', 'error', 'cut-off']);

/** Null: closed, and nothing happened there; its file only got a title or other bookkeeping. */
const groupOf = (s: NowSession, asks: NowItem['asks'], since: number): NowGroup | null => {
  if (asks) return STOPS.has(asks.kind) ? 'stopped' : 'waiting';
  if (s.live === false) return s.facts && !s.facts.didAt && !s.facts.wroteAt ? null : 'ended';
  if (s.status === 'busy' || s.status === 'active') return 'working';
  // Codex: no turn ends are read, so it goes by its last sign of life.
  // An interrupted turn leaves no record of its end, so what was done counts too.
  const last = s.agent === 'codex' ? s.lastActivity : Math.max(s.facts?.lastTurnEnd ?? 0, s.facts?.didAt ?? 0);
  return last >= since ? 'finished' : 'idle';
};

/** Everything the sources said, as one report. Pure. */
export const composeNow = (i: NowInputs): NowReport => {
  const { at, since, sinceWhy, back, allPrs, usage, machine, skipped } = i;
  const warnings = [...i.warnings];
  let sessions: NowReport['sessions'] = null;
  if (i.sessions) {
    if (!i.waiting) warnings.push('sessions: which Claude Code sessions wait for you could not be told, so none of them is listed as waiting');
    const asked = new Map([...(i.waiting ?? []), ...(i.prompts ?? [])].map((w) => [keyOf(w), w]));
    const groups: Record<NowGroup, NowItem[]> = { waiting: [], stopped: [], working: [], finished: [], idle: [], ended: [] };
    for (const s of i.sessions) {
      const w = asked.get(keyOf(s));
      const asks = w ? { kind: w.kind, text: w.text, since: w.since, ...(w.recap ? { recap: true as const } : {}) } : null;
      const f = s.facts;
      const resetsAt = asks?.kind === 'usage-limit' ? (limitReset(asks.text, asks.since || null)?.at ?? null) : null;
      const group = groupOf(s, asks, since);
      if (!group) continue;
      groups[group].push({
        ...s,
        asks,
        limitResetsAt: resetsAt,
        old: !!asks && (resetsAt !== null ? !stopIsNews(resetsAt, asks.since, at) : at - asks.since > OLD_MS),
        seen: !!f && f.wroteAt > 0 && f.wroteAt >= (asks?.since ?? 0) && (f.wroteAt >= f.didAt || (back > 0 && f.wroteAt >= back)),
      });
    }
    // Newest first, by what the group is about.
    const time = (s: NowItem): number => s.asks?.since || s.facts?.lastTurnEnd || s.lastActivity;
    for (const g of NOW_GROUPS) groups[g].sort((a, b) => time(b) - time(a));
    sessions = groups;
  }
  const users = Object.values(sessions ?? {}).flat();
  const prs =
    i.prs?.map((p) => ({
      ...p,
      changes: pullChanges(p, since),
      sessions: users.filter((s) => s.facts?.prs.some((r) => r.url === p.url)).map(({ sessionId, title, account }) => ({ sessionId, title, account })),
    })) ?? null;
  return { at, since, sinceWhy, back, sessions, prs, allPrs, usage, machine, skipped, warnings };
};

const iso = (t: number): string | null => (t > 0 && t <= 8.64e15 ? new Date(t).toISOString() : null);

/** The report as the command prints it: every time as ISO 8601, null for one not known. Pure. */
export const nowJson = (r: NowReport): unknown => {
  const facts = (f: SessionFacts | null) =>
    f && {
      ...f,
      lastTurnEnd: iso(f.lastTurnEnd),
      wroteAt: iso(f.wroteAt),
      didAt: iso(f.didAt),
      commits: f.commits.map((c) => ({ ...c, at: iso(c.at) })),
      prs: f.prs.map((p) => ({ ...p, at: iso(p.at) })),
      tests: f.tests && { ...f.tests, at: iso(f.tests.at) },
      says: f.says && { ...f.says, at: iso(f.says.at) },
    };
  const item = (s: NowItem) => ({
    ...s,
    lastActivity: iso(s.lastActivity),
    asks: s.asks && { ...s.asks, since: iso(s.asks.since) },
    limitResetsAt: iso(s.limitResetsAt ?? 0),
    facts: facts(s.facts),
  });
  return {
    at: iso(r.at),
    since: iso(r.since),
    sinceWhy: r.sinceWhy,
    back: iso(r.back),
    sessions: r.sessions && Object.fromEntries(NOW_GROUPS.map((g) => [g, (r.sessions as Record<NowGroup, NowItem[]>)[g].map(item)])),
    prs:
      r.prs?.map((p) => ({
        ...p,
        ci: { ...p.ci, at: iso(p.ci.at) },
        reviews: p.reviews.map((x) => ({ ...x, at: iso(x.at) })),
        changes: p.changes.map((c) => ({ ...c, at: iso(c.at) })),
        mergedAt: iso(p.mergedAt), closedAt: iso(p.closedAt), updatedAt: iso(p.updatedAt),
      })) ?? null,
    allPrs: r.allPrs,
    usage: r.usage?.map(({ ageMs, ...u }) => ({ ...u, at: iso(u.at), resetsAt: iso(u.resetsAt ?? 0), ageSeconds: Math.round(ageMs / 1000) })) ?? null,
    machine: r.machine,
    skipped: r.skipped,
    warnings: r.warnings,
  };
};

// --- words, shared by --pretty and the Sessions tab ---

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What `factPhrases` reads: the same in the report and in its JSON. */
export interface FactWords {
  tests: Pick<TestRun, 'result' | 'summary' | 'editedAfter'> | null;
  commits: readonly unknown[];
  prs: readonly { number: number; actions: string[] }[];
  files: number;
}

/** What a session did, as short phrases: only what was recorded. Pure. */
export const factPhrases = (f: FactWords | null): string[] => {
  if (!f) return [];
  const out: string[] = [];
  // A run whose result is not known says nothing here; the JSON has it.
  if (f.tests && f.tests.result !== 'unknown') {
    const { result, summary, editedAfter } = f.tests;
    const count = /([\d,]+) passed/.exec(summary)?.[1];
    const words = summary.replace(/ \(\d+\)$/, '').slice(0, 60);
    out.push(
      (result === 'passed' ? `${count ? `${count} ` : ''}tests passed` : `tests FAILED${words ? ` (${words})` : ''}`) + (editedAfter ? ', files edited since' : ''),
    );
  }
  if (f.commits.length) out.push(plural(f.commits.length, 'commit'));
  for (const p of f.prs) if (p.actions.length) out.push(`#${p.number} ${p.actions.includes('merged') ? 'merged' : p.actions.includes('created') ? 'opened' : p.actions[0]}`);
  if (f.files) out.push(plural(f.files, 'file') + ' edited');
  return out;
};

export type PullWords = Pick<PullState, 'state' | 'mergeable' | 'decision' | 'openThreads' | 'draft' | 'bots'> & { ci: Pick<PullState['ci'], 'state' | 'failed'> };

/** A pull request's state in a few words, what needs a look first. Pure. */
export const pullPhrases = (p: PullWords): string[] => {
  if (p.state !== 'open') return [p.state];
  const out: string[] = [];
  if (p.ci.state === 'failed') out.push(`red: ${p.ci.failed.slice(0, 3).join(', ')}${p.ci.failed.length > 3 ? ` +${p.ci.failed.length - 3}` : ''}`);
  if (p.mergeable === 'conflicts') out.push('conflicts');
  if (p.decision === 'changes-requested') out.push('changes requested');
  if (p.openThreads) out.push(plural(p.openThreads, 'open thread'));
  if (p.draft) out.push('draft');
  if (p.decision === 'approved') out.push('approved');
  if (p.ci.state === 'running') out.push('checks running');
  if (p.ci.state === 'passed') out.push('checks passed');
  if (p.ci.state === 'unknown') out.push('checks not known');
  for (const b of p.bots) if (b.verdict !== 'reviewed') out.push(`${b.name.split(' ')[0]}: ${b.verdict === 'unknown' ? 'no verdict' : b.verdict}`);
  return out;
};

const WINDOW_NAMES: Record<string, string> = { five_hour: '5 h', seven_day: 'week' };
export const windowName = (kind: string): string => WINDOW_NAMES[kind] ?? kind.replace(/_/g, ' ');

export const ageText = (ms: number): string => {
  const min = Math.max(0, Math.round(ms / 60_000));
  return min < 60 ? `${min} min` : min < 48 * 60 ? `${Math.floor(min / 60)} h${min % 60 && min < 600 ? ` ${min % 60} min` : ''}` : `${Math.floor(min / 1440)} days`;
};

const two = (n: number): string => String(n).padStart(2, '0');
/** `09:41`, with the day in front when it is another one. Local time. */
export const clockText = (t: number, now: number): string => {
  const d = new Date(t);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString() ? clock : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock}`;
};

/** Text from a transcript or GitHub, safe to print. */
// eslint-disable-next-line no-control-regex
const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
const clip = (s: string, max: number): string => {
  const points = Array.from(clean(s).replace(/\s+/g, ' ').trim());
  return points.length <= max ? points.join('') : `${points.slice(0, max - 1).join('')}…`;
};

/** Of a Codex thread whose state could not be read: it may be at rest or at work. */
export const NOT_KNOWN_LIVE = 'not known whether it still runs';

const HEADINGS: Record<NowGroup, string> = {
  waiting: 'WAITS FOR YOU', stopped: 'STOPPED', working: 'WORKING', finished: 'FINISHED', ended: 'ENDED', idle: 'IDLE',
};
type Room = Record<NowGroup, number>;
/** Rows of each group: those that need the user get the room. The second is for a full house. */
const ROOM: Room = { waiting: 6, stopped: 3, working: 6, finished: 5, ended: 3, idle: 0 };
const LITTLE_ROOM: Room = { waiting: 3, stopped: 1, working: 3, finished: 3, ended: 1, idle: 0 };
const LINES = 40;

const sessionLines = (r: NowReport, room: Room, says: boolean): string[] => {
  const out: string[] = [];
  if (!r.sessions) return r.skipped.includes('sessions') ? [] : ['SESSIONS not known, see below'];
  for (const g of NOW_GROUPS) {
    const items = r.sessions[g];
    if (!items.length) continue;
    const fresh = items.filter((s) => !s.old);
    const older = items.length - fresh.length;
    out.push(`${HEADINGS[g]} ${fresh.length}${older ? ` + ${older} older` : ''}${g === 'idle' ? ', nothing new' : ''}`);
    for (const s of fresh.slice(0, room[g])) {
      const time = s.asks?.since || s.facts?.lastTurnEnd || s.lastActivity;
      const facts = s.asks ? '' : s.live === null ? NOT_KNOWN_LIVE : factPhrases(s.facts).slice(0, 3).join(', ');
      out.push(`  ${[clip(s.title || '(no title)', 44), s.agent === 'codex' ? `codex ${s.account}` : s.account, time ? ageText(r.at - time) : '', facts].filter(Boolean).join(' · ')}`);
      if (s.asks) out.push(`    ▸ ${clip(s.asks.text, 110)}${s.asks.recap ? ' (says its recap)' : ''}`);
      else if (says && g === 'finished' && s.facts?.says) out.push(`    says: ${clip(s.facts.says.text, 110)}`);
    }
    if (room[g] && fresh.length > room[g]) out.push(`  + ${fresh.length - room[g]} more`);
  }
  return out.length ? out : ['No session is running, and none did anything since then'];
};

/** The report for a person, at most 40 lines. Pure. */
export const renderNow = (r: NowReport): string[] => {
  const why = r.sinceWhy === 'last-break' ? ', your last message before the last break' : '';
  const head = `Since ${clockText(r.since, r.at)} (${ageText(r.at - r.since)}${why})`;
  const pulls: string[] = [];
  if (r.prs) {
    const open = r.prs.filter((p) => p.state === 'open');
    // What happened, and what stands in the way; the rest is a number.
    const blocked = (p: NowPull): boolean => p.ci.state === 'failed' || p.decision === 'changes-requested' || p.mergeable === 'conflicts';
    const listed = r.prs.filter((p) => p.changes.length > 0 || (p.state === 'open' && blocked(p)));
    const merged = r.prs.filter((p) => p.state === 'merged' && p.changes.length).length;
    pulls.push(`PULL REQUESTS ${r.allPrs ? '' : 'at least '}${open.length} open, ${merged} merged since then`);
    const rank = (p: NowPull): number => (p.changes.length ? 0 : 2) + (p.state === 'open' && blocked(p) ? 0 : 1);
    listed.sort((a, b) => rank(a) - rank(b));
    const quiet = open.filter((p) => !listed.includes(p)).length;
    for (const p of listed) pulls.push(`  ${p.repo}#${p.number} ${pullPhrases(p).slice(0, 5).join(', ')} · ${clip(p.title, 50)}`);
    if (quiet) pulls.push(`  ${quiet} more open, nothing new`);
  }
  const tail: string[] = [];
  const failed = (part: NowPart): boolean => !r.skipped.includes(part);
  if (!r.prs && failed('prs')) pulls.push('PULL REQUESTS not known, see below');
  if (r.usage) {
    const by = new Map<string, string[]>();
    for (const u of r.usage) {
      const words = `${windowName(u.kind)} ${Math.round(u.percent)}%${u.resetsAt ? ` until ${clockText(u.resetsAt, r.at)}` : ''}${u.stale ? ` (${ageText(u.ageMs)} old)` : ''}`;
      by.set(u.account, [...(by.get(u.account) ?? []), words]);
    }
    tail.push(`USAGE ${[...by].map(([a, w]) => `${a}: ${w.join(', ')}`).join(' · ')}`);
  } else if (failed('usage')) tail.push('USAGE no reading (README, "Usage limits")');
  if (r.machine) {
    const m = r.machine;
    const parts = [`load ${m.load[0]} on ${plural(m.cores, 'core')}`];
    if (m.swapUsedGB !== null) parts.push(`swap ${m.swapUsedGB} GB`);
    if (m.memoryPressure && m.memoryPressure !== 'normal') parts.push(`memory ${m.memoryPressure}`);
    for (const l of m.locks) parts.push(`${clip(l.name, 30)}: ${clip(l.text, 40) || 'taken'} for ${ageText(l.ageSeconds * 1000)}${l.ownerAlive === false ? ', its process is gone' : ''}`);
    for (const h of m.holds) parts.push(`${clip(h.name, 30)} for ${ageText(h.ageSeconds * 1000)}`);
    tail.push(`MACHINE ${parts.join(' · ')}`);
  }
  // The line above says that one already.
  const told = r.warnings.filter((w) => w !== NO_USAGE);
  for (const w of told.slice(0, 3)) tail.push(`! ${clip(w, 150)}`);
  if (told.length > 3) tail.push(`! ${told.length - 3} more warnings in the JSON`);
  const free = LINES - 1 - tail.length - Math.min(pulls.length, 6);
  const wide = sessionLines(r, ROOM, true);
  const short = wide.length <= free ? wide : sessionLines(r, ROOM, false);
  const out = [head, ...(short.length <= free ? short : sessionLines(r, LITTLE_ROOM, false))];
  // The pull requests get what is left.
  const room = Math.max(3, LINES - out.length - tail.length);
  const kept = pulls.length > room ? [...pulls.slice(0, room - 1), `  + ${pulls.length - room + 1} more`] : pulls;
  // Once more over the whole line: names of checks and test summaries come from outside too.
  return [...out, ...kept, ...tail].map(clean);
};
