/**
 * When memory runs short, and what is said then (docs/session-load-design.md,
 * "Memory runs short"). Pure; src/memory-watch.ts does the looking.
 *
 * The signal is what macOS has moved out to the disk (swap) against the size
 * of the memory. Its own pressure level alone says nothing: on a Mac with
 * many sessions it was "warning" more than half of the time for two weeks,
 * and never "critical", also not shortly before everything froze. From about
 * half of the memory swapped out on, switching sessions took five times as
 * long.
 */
import type { LeftBehind, LoadReport, ProgramLoad, SessionTreeLoad } from '../cli/session-load';
import { countNames, INCOMPLETE, PausedLook, PausedRecord, programs, queueWaitsText, stoppingText } from '../cli/session-pause';

export interface MemoryNow {
  swapUsedMb: number;
  /** macOS's own level: 1 normal, 2 warning, 4 critical. */
  level: number;
  physicalMb: number;
}

/** The one place for every limit. Shares are swap in use against physical memory. */
export const MEMORY = {
  /** With macOS's level at `warnLevel` or higher: the first and the second warning. */
  warnAt: 0.4,
  warnAgainAt: 0.6,
  warnLevel: 2,
  /** Warns whatever the swap. */
  criticalLevel: 4,
  /** The next warning only after swap was below this. */
  armedBelow: 0.3,
  /** After a critical level at little swap, that alone would arm it at once. */
  quietAfterCriticalMs: 10 * 60_000,
  everyMs: 30_000,
  /** While the next warning is near. */
  everyMsNear: 10_000,
  /** Memory has been fine for so long: whoever paused something may continue it. */
  fineForMs: 5 * 60_000,
} as const;

const shareOf = (m: MemoryNow): number => m.swapUsedMb / m.physicalMb;

/** 2: the stronger warning. */
type Stage = 0 | 1 | 2;
const stageOf = (m: MemoryNow): Stage => {
  if (m.level >= MEMORY.criticalLevel) return 2;
  if (m.level < MEMORY.warnLevel) return 0;
  return shareOf(m) >= MEMORY.warnAgainAt ? 2 : shareOf(m) >= MEMORY.warnAt ? 1 : 0;
};

export interface WatchState {
  /** The strongest warning given since it was armed. */
  warned: Stage;
  criticalAt: number | null;
  fineSince: number | null;
}
export const WATCH_START: WatchState = { warned: 0, criticalAt: null, fineSince: null };

/**
 * Fine: little is swapped out, or macOS says that there is room. The second
 * counts too, because what is paused stays swapped out for as long as it is.
 */
const isFine = (m: MemoryNow): boolean => m.level < MEMORY.warnLevel || (shareOf(m) < MEMORY.armedBelow && m.level < MEMORY.criticalLevel);

/** One look. `warn`: the warning to give now, 0 for none. */
export const watchStep = (state: WatchState, m: MemoryNow, now: number): { state: WatchState; warn: Stage; nextInMs: number } => {
  const critical = m.level >= MEMORY.criticalLevel;
  const criticalAt = critical ? now : state.criticalAt;
  const armed = shareOf(m) < MEMORY.armedBelow && !critical && (criticalAt === null || now - criticalAt >= MEMORY.quietAfterCriticalMs);
  const before = armed ? 0 : state.warned;
  const stage = stageOf(m);
  const warned = stage > before ? stage : before;
  return {
    state: { warned, criticalAt: armed ? null : criticalAt, fineSince: isFine(m) ? state.fineSince ?? now : null },
    warn: stage > before ? stage : 0,
    nextInMs: warned < 2 && shareOf(m) >= MEMORY.armedBelow ? MEMORY.everyMsNear : MEMORY.everyMs,
  };
};

/** For the line above the rows: from the first warning's limit until it is armed again, so that it does not come and go. */
export const isTight = (was: boolean, m: MemoryNow): boolean => stageOf(m) > 0 || (was && shareOf(m) >= MEMORY.armedBelow);

/** Something paused that nobody was reminded of, and room for it for some minutes. */
export const shouldRemind = (state: WatchState, paused: readonly Pick<PausedRecord, 'pausedAt'>[], reminded: number, now: number): boolean => {
  if (state.fineSince === null || paused.length === 0) return false;
  const last = Math.max(...paused.map((r) => r.pausedAt));
  return last > reminded && now - Math.max(last, state.fineSince) >= MEMORY.fineForMs;
};

// --- who uses it ---

export interface MemoryUser {
  /** A running session, one that does not run now but left programs, or a program of no session. */
  kind: 'session' | 'left' | 'app';
  /** Of an app; a session is named by its id. */
  name?: string;
  /** Of an app: the shared service it runs in. A session may have started it there; nobody can tell. */
  within?: string;
  sessionId?: string;
  /** The session's process. */
  pid?: number;
  rssKb: number;
  processes: number;
  /** By memory. */
  programs: ProgramLoad[];
  /** What a pause would stop of a running session. */
  pausable?: { programs: number; rssKb: number };
}

const GB = 1024 * 1024;

/**
 * The one or two that a person can do something about: the heaviest, and the
 * next one if it matters too. `report` is one by memory.
 */
export const memoryUsers = (report: Pick<LoadReport, 'sessions' | 'leftBehind' | 'rest'>): MemoryUser[] => {
  const ofSession = (kind: 'session' | 'left') => (s: SessionTreeLoad | LeftBehind): MemoryUser => ({
    kind,
    sessionId: s.sessionId,
    ...('pid' in s ? { pid: s.pid } : {}),
    rssKb: s.rssKb,
    processes: s.processes,
    programs: s.programs,
  });
  const heavier = (a: MemoryUser, b: MemoryUser) => b.rssKb - a.rssKb;
  const sessions = [...report.sessions.map(ofSession('session')), ...report.leftBehind.map(ofSession('left'))].sort(heavier);
  const app = report.rest.programs
    .map((p): MemoryUser => ({ kind: 'app', name: p.name, ...(p.within ? { within: p.within } : {}), rssKb: p.rssKb, processes: p.processes, programs: [p] }))
    .sort(heavier)[0];
  const [first, second] = sessions;
  if (app && (!first || app.rssKb > first.rssKb)) return [app, ...(first && first.rssKb >= GB ? [first] : [])];
  if (!first) return [];
  return [first, ...(second && second.rssKb >= Math.max(GB, first.rssKb / 4) ? [second] : [])];
};

/** `19 GB`, `4.2 GB`, `800 MB`: for a sentence. */
export const roughSize = (kb: number): string => {
  const gb = kb / GB;
  return gb >= 10 ? `${Math.round(gb)} GB` : gb >= 1 ? `${gb.toFixed(1).replace(/\.0$/, '')} GB` : `${Math.round(kb / 1024)} MB`;
};

/** ` (vitest ×40, tsc ×6)`: what makes it heavy; nothing when that is claude itself. */
const mainNames = (u: MemoryUser): string => {
  const names = u.programs
    .filter((p) => !(p.name === 'claude' && p.processes === 1) && p.rssKb >= u.rssKb / 20)
    .slice(0, 2)
    .map((p) => (p.processes > 1 ? `${p.name} ×${p.processes}` : p.name));
  return names.length ? ` (${names.join(', ')})` : '';
};

/** Of what runs in a shared service: others can be using it. */
export const NOT_FROM_HERE = 'cannot be paused from here';

/** `“api tests” uses 19 GB in 63 programs (vitest ×40, tsc ×6)`; `In tmux: vitest uses 19 GB in 41 programs, …` */
export const userText = (u: MemoryUser, titleOf: (sessionId: string) => string, memoryIs: 'footprint' | 'resident'): string => {
  const amount = `${memoryIs === 'resident' ? 'at least ' : ''}${roughSize(u.rssKb)}`;
  if (u.kind === 'app') {
    const uses = `${u.name} uses ${amount}${u.processes > 1 ? ` in ${programs(u.processes)}` : ''}`;
    return u.within ? `In ${u.within}: ${uses}, and ${NOT_FROM_HERE}` : uses;
  }
  const title = `“${titleOf(u.sessionId ?? '')}”`;
  return u.kind === 'left'
    ? `${title}, which does not run now, left ${programs(u.processes)} with ${amount}${mainNames(u)}`
    : `${title} uses ${amount}${u.processes > 1 ? ` in ${programs(u.processes)}` : ''}${mainNames(u)}`;
};

export const swapText = (m: MemoryNow): string => `${roughSize(m.swapUsedMb * 1024)} swapped out`;

/** The notification of a warning; `users` null when they could not be measured. */
export const warningText = (
  stage: 1 | 2,
  m: MemoryNow,
  users: readonly MemoryUser[] | null,
  titleOf: (sessionId: string) => string,
  memoryIs: 'footprint' | 'resident',
  /** `ps` did not say of all processes whose they are: an app may be a session's program. */
  incomplete = false,
): { title: string; body: string } => {
  const title = stage === 2 ? `Memory is nearly full, and this Mac can freeze: ${swapText(m)}` : `Memory is nearly full: ${swapText(m)}`;
  if (!users?.length) return { title, body: 'Which session uses most of it could not be measured. Click to look.' };
  const canPause = users.some((u) => u.pausable?.programs);
  return {
    title,
    body: [
      ...(users[0].kind === 'app' && !users[0].within && !incomplete ? [`Not a session: ${userText(users[0], titleOf, memoryIs)}`] : [userText(users[0], titleOf, memoryIs)]),
      ...users.slice(1).map((u) => userText(u, titleOf, memoryIs)),
      ...(incomplete ? [INCOMPLETE[0].toUpperCase() + INCOMPLETE.slice(1)] : []),
      canPause ? 'Click to see it, and to pause its programs' : 'Click to see it',
    ].join('. '),
  };
};

export const minutes = (ms: number): string => {
  const min = Math.floor(ms / 60_000);
  return min < 1 ? 'less than a minute' : min < 120 ? `${min} min` : `${Math.round(min / 60)} h`;
};

/** `40 programs of “api tests”` */
export const pausedOf = (r: PausedRecord, titleOf: (sessionId: string) => string): string => `${programs(r.processes.length)} of “${titleOf(r.sessionId)}”`;

/** The same for the line above the rows, with those that are not stopped yet said apart. */
export const pausedLine = (r: PausedLook, titleOf: (sessionId: string) => string): { since: string | null; what: string } => {
  const title = `“${titleOf(r.sessionId)}”`;
  const stopped = r.processes.length - r.stopping;
  const queue = r.queueWaits === null ? '' : `; ${queueWaitsText(r.queueWaits)}`;
  if (!stopped) return { since: null, what: `${title}: ${stoppingText(r.stopping)}${queue}` };
  return { since: 'Paused for', what: `${programs(stopped)} of ${title}${r.stopping ? `; ${stoppingText(r.stopping)}` : ''}${queue}` };
};

export const reminderText = (paused: readonly PausedRecord[], titleOf: (sessionId: string) => string, now: number): { title: string; body: string } => ({
  title: 'Memory is fine again, and programs are still paused',
  body: `${paused.map((r) => `${pausedOf(r, titleOf)}, for ${minutes(now - r.pausedAt)}`).join('. ')}. Click to continue them.`,
});

export const pausedNames = (r: PausedRecord): string => countNames(r.processes.map((p) => p.name));
