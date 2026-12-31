/** `codev session pause` and `codev session unpause`: session-pause-run.ts for a terminal or a script. */
import type { IdentityAccount } from './session-identity';
import { createLoadReader, LoadReading, realLoadDeps } from './session-load-read';
import { countNames, INCOMPLETE, PAUSE_MEANS, PausedRecord, programs, queueWaitsText, stoppingText } from './session-pause';
import { createPauser, Pauser, realPauseDeps } from './session-pause-run';
import { readAllRegistrations } from './session-self';

export interface PauseCliDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  accounts: () => IdentityAccount[];
  /** The sessions a title or an id means, running or not. */
  resolve: (query: string) => { sessionId: string; title: string; account: string }[];
  read?: () => Promise<LoadReading>;
  pauser?: Pauser;
  now?: () => number;
}

export const PAUSE_USAGE = `codev session pause <title | id> [--dry-run] [--pretty]
codev session unpause <title | id> [--dry-run] [--pretty]
codev session unpause --all [--dry-run] [--pretty]`;

const mb = (kb: number): number => Math.round(kb / 1024);
const size = (kb: number): string => (kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : `${mb(kb)} MB`);

/** Returns the exit status. */
export const runPauseCli = async (command: 'pause' | 'unpause', args: string[], deps: PauseCliDeps): Promise<number> => {
  const fail = (status: number, message: string): number => {
    deps.err(`${command}: ${message}`);
    return status;
  };
  const words: string[] = [];
  const flags = new Set<string>();
  const known = ['--dry-run', '--pretty', ...(command === 'unpause' ? ['--all'] : [])];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') {
      words.push(...args.slice(i + 1));
      break;
    }
    if (!args[i].startsWith('-')) words.push(args[i]);
    else if (known.includes(args[i])) flags.add(args[i]);
    else return fail(2, `unknown option ${args[i]}\n${PAUSE_USAGE}`);
  }
  const query = words.join(' ').trim();
  const all = flags.has('--all');
  if (!!query === all) return fail(2, `${all ? 'either a session or --all' : 'which session?'}\n${PAUSE_USAGE}`);

  const registrations = () => readAllRegistrations(deps.accounts());
  const loadDeps = realLoadDeps(deps.accounts);
  const pauser = deps.pauser ?? createPauser(realPauseDeps(loadDeps.ps, registrations));
  const dryRun = flags.has('--dry-run');
  const print = (json: unknown, pretty: string[]): number => {
    if (flags.has('--pretty')) pretty.forEach((l) => deps.out(l));
    else deps.out(JSON.stringify(json, null, 2));
    return 0;
  };
  const matches = all ? [] : deps.resolve(query);
  const titleOf = (id: string) => matches.find((m) => m.sessionId === id)?.title || deps.resolve(id)[0]?.title || id.slice(0, 8);

  if (command === 'unpause') {
    const ids = new Set(matches.map((m) => m.sessionId));
    // `/clear` and `/branch` give a running session another id: its process stays the same.
    const processes = new Set(registrations().filter((r) => ids.has(r.sessionId)).map((r) => `${r.pid} ${r.procStart.replace(/\s+/g, ' ').trim()}`));
    const wanted = (r: PausedRecord) =>
      all || ids.has(r.sessionId) || processes.has(`${r.sessionPid} ${r.sessionStart}`) || (/^[0-9a-f-]{4,}$/.test(query) && r.sessionId.startsWith(query));
    const before = (await pauser.paused()).filter(wanted);
    const chosen = [...new Set(before.map((r) => r.sessionId))];
    if (!all && chosen.length > 1) return fail(1, `"${query}" means several sessions with paused programs; use one of these ids:\n${chosen.map((id) => `  ${id}  ${titleOf(id)}`).join('\n')}`);
    const now = (deps.now ?? Date.now)();
    // Exactly these: what the app pauses at this moment is not in the question above, nor in the answer below.
    const done = dryRun ? { continued: [], stillStopped: 0 } : await pauser.unpause(before);
    const continued = new Set(done.continued.map((p) => p.pid));
    const sessions = before.map((r) => {
      const processes = dryRun ? r.processes : r.processes.filter((p) => continued.has(p.pid));
      return {
        sessionId: r.sessionId,
        title: titleOf(r.sessionId),
        pausedSeconds: Math.round((now - r.pausedAt) / 1000),
        programs: processes.length,
        names: countNames(processes.map((p) => p.name)),
        pids: processes.map((p) => p.pid),
      };
    });
    if (done.stillStopped) deps.err(`${command}: ${programs(done.stillStopped)} could not be continued`);
    print(
      { dryRun, continued: done.continued.length, stillStopped: done.stillStopped, sessions },
      sessions.length
        ? sessions.map((s) => `${dryRun ? 'Would continue' : 'Continued'} ${programs(s.programs)} of “${s.title}” (${s.names}), paused for ${Math.round(s.pausedSeconds / 60)} min`)
        : [`Nothing is paused${all ? '' : ` of “${query}”`}.`],
    );
    return done.stillStopped ? 1 : 0;
  }

  const reading = await (deps.read ?? (() => createLoadReader(loadDeps)({ footprint: true })))();
  const ids = new Set(matches.map((m) => m.sessionId));
  const running = reading.sessions.filter((s) => ids.has(s.sessionId));
  const several = new Set(running.map((s) => s.sessionId));
  if (several.size > 1) return fail(1, `"${query}" means several running sessions; use one of these ids:\n${[...several].map((id) => `  ${id}  ${titleOf(id)}`).join('\n')}`);
  if (!running.length) return fail(1, matches.length ? `“${matches[0].title || query}” does not run now` : `no session "${query}"`);
  // Two processes can run one session: both are it.
  const sessions = [];
  for (const s of running) {
    const root = { pid: s.pid, start: reading.facts.now.table.get(s.pid)?.start ?? '', sessionId: s.sessionId };
    const { plan, stopped, stopping, queueWaits } = dryRun ? { plan: pauser.plan(reading.facts, root), stopped: [], stopping: [], queueWaits: null } : await pauser.pause(reading.facts, root);
    if (!plan.processes.length && reading.incomplete) return fail(1, `nothing is paused: ${INCOMPLETE} (ps did not answer). Try again in a moment`);
    const list = dryRun ? plan.processes : stopped;
    sessions.push({
      sessionId: s.sessionId,
      title: titleOf(s.sessionId),
      pid: s.pid,
      programs: list.length,
      /** Told to stop, and not there yet. */
      stopping: stopping.length,
      /** Jobs that wait in `codev queue` while this one keeps its turn there; null when it has none. */
      queueWaits,
      names: countNames(list.map((p) => p.name)),
      memoryMb: mb(plan.rssKb),
      cpu: Math.round(plan.cpu),
      /** They weigh little and go on, so that Claude does not wait for them. */
      smallGoOn: plan.small,
      pids: list.map((p) => p.pid),
    });
  }
  return print(
    { dryRun, memoryIs: reading.memoryIs, incomplete: reading.incomplete, sessions },
    sessions.flatMap((s) =>
      s.programs + s.stopping
        ? [
            `${dryRun ? 'Would pause' : 'Paused'} ${programs(s.programs)} of “${s.title}” (${s.names}): ${size(s.memoryMb * 1024)}, ${s.cpu}% CPU. ${s.smallGoOn ? `${programs(s.smallGoOn)} that weigh little go on, and so does claude.` : 'claude itself goes on.'}`,
            ...(s.stopping ? [`${stoppingText(s.stopping)}.`] : []),
            ...(s.queueWaits === null ? [] : [`Until you continue it, ${queueWaitsText(s.queueWaits)}.`]),
            ...(reading.incomplete ? [`Perhaps not all of them: ${INCOMPLETE}.`] : []),
            ...(dryRun ? [] : [`To continue: codev session unpause ${s.sessionId.slice(0, 8)}`]),
            ...PAUSE_MEANS,
          ]
        : [`Nothing of “${s.title}” is worth pausing: no part of it uses 300 MB or a whole core.`],
    ),
  );
};
