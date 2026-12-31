/** `codev session load`: session-load.ts as JSON or as a table to read. */
import * as os from 'os';

import type { IdentityAccount } from './session-identity';
import type { ProgramLoad, TreeLoad } from './session-load';
import { createLoadReader, LoadReading, realLoadDeps } from './session-load-read';

export interface LoadCliDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  accounts: () => IdentityAccount[];
  /** Titles by session id: of every running session, and of these closed ones. */
  titles: (closed: string[]) => Map<string, string>;
  read?: () => Promise<LoadReading>;
  /** One-minute load average, and how many cores there are. */
  machine?: () => { load: number; cores: number };
}

const mb = (kb: number): number => Math.round(kb / 1024);
const programJson = (p: ProgramLoad) => ({ name: p.name, ...(p.within ? { within: p.within } : {}), processes: p.processes, cpu: Math.round(p.cpu), memoryMb: mb(p.rssKb) });
const treeJson = (t: TreeLoad) => ({
  cpu: Math.round(t.cpu),
  memoryMb: mb(t.rssKb),
  processes: t.processes,
  programs: t.programs.map(programJson),
});

export const loadJson = (r: LoadReading, titles: Map<string, string>, machine: { load: number; cores: number }) => ({
  measuredSeconds: Math.round(r.seconds * 10) / 10,
  cores: machine.cores,
  loadAverage: Math.round(machine.load * 10) / 10,
  /** An estimate; null when it cannot be told. */
  newProgramsPerSecond: r.newPerSecond === null ? null : Math.round(r.newPerSecond / 10) * 10,
  sessions: r.sessions.map((s) => {
    const reg = r.registrations.get(s.pid);
    return {
      title: titles.get(s.sessionId) || reg?.name || '',
      sessionId: s.sessionId,
      account: reg?.accountLabel ?? '',
      projectPath: reg?.cwd ?? '',
      pid: s.pid,
      ...treeJson(s),
      own: { cpu: Math.round(s.own.cpu), memoryMb: mb(s.own.rssKb) },
    };
  }),
  leftBehind: r.leftBehind.map((l) => ({ title: titles.get(l.sessionId) ?? '', sessionId: l.sessionId, ...treeJson(l), pids: l.pids })),
  rest: treeJson(r.rest),
  /** Whose some processes are could not be asked: `rest` can hold a session's. */
  incomplete: r.incomplete,
});

type LoadJson = ReturnType<typeof loadJson>;

const size = (m: number): string => (m >= 1024 ? `${(m / 1024).toFixed(1)} GB` : `${m} MB`);
const program = (p: LoadJson['rest']['programs'][number]): string =>
  `${p.name}${p.processes > 1 ? ` ×${p.processes}` : ''}${p.within ? ` in ${p.within}` : ''} ${p.cpu >= 1 ? `${p.cpu}%` : size(p.memoryMb)}`;
const figures = (t: { cpu: number; memoryMb: number }): string => `${`${t.cpu}%`.padStart(5)}  ${size(t.memoryMb).padStart(7)}`;

/** Quiet programs of a busy tree are noise: those that use CPU, else the two largest. */
const worthNaming = (t: { programs: LoadJson['rest']['programs'] }) => {
  const busy = t.programs.filter((p) => p.cpu >= 1);
  return (busy.length ? busy : t.programs).slice(0, busy.length ? 5 : 2);
};

export const prettyLoad = (j: LoadJson): string[] => {
  const lines = [`  CPU   memory  session`];
  for (const s of j.sessions) {
    lines.push(`${figures(s)}  ${s.title || s.sessionId.slice(0, 8)}${s.account ? ` (${s.account})` : ''}`);
    const below = worthNaming({ programs: s.programs.filter((p) => p.name !== 'claude') });
    if (s.processes > 1 && below.length) lines.push(`${' '.repeat(16)}${below.map(program).join(' · ')} · claude itself ${s.own.cpu}%`);
  }
  if (!j.sessions.length) lines.push('                no session is running');
  if (j.leftBehind.length) {
    lines.push('', 'Left behind by sessions that do not run now:');
    for (const l of j.leftBehind) {
      lines.push(`${figures(l)}  ${l.title || l.sessionId.slice(0, 8)}: ${worthNaming(l).map(program).join(' · ')}`);
      lines.push(`${' '.repeat(16)}pid ${l.pids.slice(0, 12).join(' ')}${l.pids.length > 12 ? ` and ${l.pids.length - 12} more` : ''}`);
    }
  }
  lines.push('', `${figures(j.rest)}  ${j.incomplete ? 'not in a session, or not known to be (ps did not say it of all)' : 'not in a session'}: ${worthNaming(j.rest).map(program).join(' · ')}`);
  lines.push('', `Measured over ${j.measuredSeconds} s; 100% is one of ${j.cores} cores. Load average ${j.loadAverage}.${j.newProgramsPerSecond === null ? '' : ` About ${j.newProgramsPerSecond} programs started per second.`}`);
  return lines;
};

/** Returns the exit status. */
export const runLoadCli = async (args: string[], deps: LoadCliDeps): Promise<number> => {
  const unknown = args.find((a) => a !== '--pretty');
  if (unknown !== undefined) {
    deps.err(`load: unexpected argument "${unknown}" (codev session load [--pretty])`);
    return 2;
  }
  const read = deps.read ?? createLoadReader(realLoadDeps(deps.accounts));
  const machine = deps.machine ?? (() => ({ load: os.loadavg()[0], cores: os.cpus().length }));
  const reading = await read();
  const json = loadJson(reading, deps.titles(reading.leftBehind.map((l) => l.sessionId)), machine());
  if (args.includes('--pretty')) prettyLoad(json).forEach((l) => deps.out(l));
  else deps.out(JSON.stringify(json, null, 2));
  return 0;
};
