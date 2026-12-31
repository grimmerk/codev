/**
 * What the Sessions tab shows of a load reading (docs/session-load-design.md):
 * words, and the order of the rows. Pure; the reading is src/cli/session-load.ts.
 */
import type { LeftBehind, LoadReport, ProgramLoad, SessionTreeLoad, TreeLoad } from '../cli/session-load';
import { MemoryNow, NOT_FROM_HERE } from './memory';

export type LoadAnswer =
  | {
      ok: true;
      report: LoadReport;
      /** How long `ps` took for it. */
      busyMs: number;
      /** One-minute load average, and the cores it is shared by. */
      loadAverage: number;
      cores: number;
      /** Null when it could not be read. */
      memory: MemoryNow | null;
    }
  | { ok: false; message: string };

/** From one reading to the next. */
export const READ_EVERY_MS = 5000;
/** A Mac on which `ps` takes long is asked less often: at most 1/8 of the time goes to it. */
export const nextReadIn = (busyMs: number): number => Math.min(30_000, Math.max(READ_EVERY_MS, busyMs * 7));

export const percent = (cpu: number): string => `${Math.round(cpu)}%`;
export const size = (kb: number): string => (kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`);

const times = (p: ProgramLoad): string => (p.processes > 1 ? `${p.name} ×${p.processes}` : p.name);

/** Its programs, one per line; not those that weigh nothing, nor the session's own process. */
const programLines = (t: TreeLoad): string[] =>
  t.programs.filter((p) => !(p.name === 'claude' && p.processes === 1) && (p.cpu >= 0.5 || p.rssKb >= 20 * 1024)).map((p) => `${times(p)}${p.within ? ` in ${p.within}` : ''}: ${percent(p.cpu)}, ${size(p.rssKb)}`);

/** More than one whole core: worth a colour. */
export const isHeavy = (t: TreeLoad): boolean => t.cpu >= 100;

export const rowTip = (s: SessionTreeLoad): string =>
  [
    `This session and all it started: ${s.processes} process${s.processes === 1 ? '' : 'es'}. 100% is one core.`,
    ...programLines(s),
    `claude itself: ${percent(s.own.cpu)}, ${size(s.own.rssKb)} (pid ${s.pid})`,
    ...(s.adopted ? [`${s.adopted} of them no longer hang on the session, but name it in their environment`] : []),
  ].join('\n');

export const restTip = (r: LoadReport): string =>
  [
    r.incomplete ? 'Processes of no session, and some of which could not be found out whose they are' : 'Processes of no session, as far as can be told',
    // Which of the sessions started it, or the person, is not to be told there.
    ...(r.rest.programs.some((p) => p.within) ? [`A session can have started what runs in ${[...new Set(r.rest.programs.flatMap((p) => p.within ?? []))].join(' or ')}: nothing tells it from what others run there, so it ${NOT_FROM_HERE}`] : []),
    ...programLines(r.rest),
  ].join('\n');

/**
 * Worth telling from here on. Many short programs slow a Mac down without any
 * of them standing in a row: each costs its start, and is gone before a look.
 */
export const MANY_NEW = 150;
/** In steps, since it is an estimate. */
export const newProgramsText = (perSecond: number): string => `about ${Math.round(perSecond / 10) * 10} new programs a second`;

/** The program that makes a session heavy, when it is not `claude` itself. */
export const mainProgram = (s: SessionTreeLoad): string | null => {
  const p = s.programs[0];
  return p && p.name !== 'claude' && p.cpu >= 1 ? times(p) : null;
};

export const sumOf = (sessions: readonly TreeLoad[]): { cpu: number; rssKb: number } =>
  sessions.reduce((sum, s) => ({ cpu: sum.cpu + s.cpu, rssKb: sum.rssKb + s.rssKb }), { cpu: 0, rssKb: 0 });

/**
 * What closed sessions left, when it is worth a line: small helpers are not.
 * What was told once stays told (`told`, ids): a line that comes and goes moves
 * every row below it.
 */
export const worthTelling = (r: LoadReport, told: ReadonlySet<string> = new Set()): LeftBehind[] =>
  r.leftBehind.filter((l) => l.cpu >= 5 || l.rssKb >= 50 * 1024 || told.has(l.sessionId));

export const leftTip = (l: LeftBehind): string =>
  [
    'Still running, although the session that started them does not run now (or got a new id by /branch or /clear):',
    ...programLines(l),
    `pid ${l.pids.join(' ')}`,
  ].join('\n');

/** Rows in the order of `pids`; the others keep their order, behind them. */
export const orderRows = <T>(rows: T[], pids: readonly number[] | null, pidOf: (row: T) => number | undefined): T[] => {
  if (!pids) return rows;
  const place = new Map(pids.map((pid, i) => [pid, i]));
  const at = (row: T) => place.get(pidOf(row) ?? -1) ?? pids.length;
  return rows.map((row, i) => ({ row, i })).sort((a, b) => at(a.row) - at(b.row) || a.i - b.i).map((x) => x.row);
};
