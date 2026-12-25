/** The command lines of `codev session start` and `finish`: options in, JSON or `--pretty` text out. */
import * as os from 'os';
import * as path from 'path';

import { FINISH_USAGE, FinishDeps, finishSession, listLeft, Reason } from './session-finish';
import { START_USAGE, StartDeps, startSession, Step } from './session-start';

export interface StartCliDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: string;
  /** codev-session's own option parser. */
  parse: (
    args: string[],
    value: string[],
    bool: string[],
  ) => { flags: Map<string, string | true>; positional: string[] };
  start: () => StartDeps;
  finish: () => FinishDeps;
}

const START_VALUES = [
  '--name', '--repo', '--worktree', '--from', '--branch', '--account', '--brief', '--prompt',
  '--model', '--effort', '--permission-mode', '--deps',
];

const tildify = (p: string): string => {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
};

const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, ' ');

type Io = { say: (line: string) => void; fail: (code: number, message: string, more?: object) => number };

const io = (deps: StartCliDeps, cmd: string, pretty: boolean): Io => ({
  say: deps.out,
  fail: (code, message, more = {}) => {
    deps.err(pretty ? `✗ ${message}` : JSON.stringify({ error: `${cmd}: ${message}`, ...more }));
    return code;
  },
});

const runStart = async (args: string[], deps: StartCliDeps): Promise<number> => {
  const { flags, positional } = deps.parse(args, START_VALUES, ['--trust', '--dry-run', '--pretty', '--help']);
  if (flags.has('--help')) {
    deps.out(START_USAGE);
    return 0;
  }
  const pretty = flags.has('--pretty');
  const { fail, say } = io(deps, 'start', pretty);
  const value = (name: string): string | undefined => {
    const v = flags.get(name);
    return typeof v === 'string' ? v : undefined;
  };
  const wrong = (message: string): number => fail(2, message, pretty ? {} : { usage: START_USAGE });
  if (positional.length) return wrong(`unexpected argument "${positional[0]}" (the first prompt goes into --prompt)`);
  const name = value('--name');
  if (!name) return wrong('--name is missing');
  const brief = value('--brief');
  const prompt = value('--prompt');
  if (!brief && !prompt) return wrong('--brief or --prompt is missing: a session with no task does nothing');
  const wanted = value('--deps') ?? 'auto';
  if (wanted !== 'auto' && wanted !== 'none') return wrong('--deps is auto or none');
  const worktree = value('--worktree');
  for (const only of ['--from', '--branch', '--deps']) {
    if (worktree === undefined && flags.has(only)) return wrong(`${only} belongs to --worktree`);
  }
  const real = deps.start();
  const result = await startSession(
    {
      name: name.trim(),
      repo: path.resolve(deps.cwd, value('--repo') ?? '.'),
      worktree,
      from: value('--from'),
      branch: value('--branch'),
      account: value('--account'),
      brief: brief && path.resolve(deps.cwd, brief),
      prompt,
      model: value('--model'),
      effort: value('--effort'),
      permissionMode: value('--permission-mode'),
      deps: wanted,
      trust: flags.has('--trust'),
      dryRun: flags.has('--dry-run'),
    },
    pretty ? { ...real, progress: (l) => deps.err(`… ${l}`) } : real,
  );
  for (const w of result.warnings) deps.err(pretty ? `! ${w}` : JSON.stringify({ warning: w }));
  if (!result.answer) {
    return fail(result.code, result.error ?? 'failed', result.problems ? { problems: result.problems } : {});
  }
  const a = result.answer;
  if (!pretty) {
    say(JSON.stringify(a));
    return result.code;
  }
  for (const w of (a.warnings as string[] | undefined) ?? []) deps.err(`! ${w}`);
  if (a.dryRun) {
    (a.steps as Step[]).forEach((s, i) => {
      say(`${i + 1}. ${s.step}: ${s.does}`);
      if (s.command) say(`     ${oneLine(s.command)}`);
    });
    for (const p of a.problems as { text: string }[]) say(`✗ ${p.text}`);
    say((a.problems as unknown[]).length ? 'It would be refused.' : 'Nothing was changed.');
    return result.code;
  }
  const w = a.worktree as { path: string; branch: string; from: string } | null;
  const d = a.dependencies as { how: string; from?: string; seconds?: number; why?: string };
  say(`${a.running ? '✓' : '?'} ${a.name} ${a.running ? 'runs' : 'was started, not seen running'} · ${a.account} · ${a.id ?? '—'}`);
  say(`  folder:   ${tildify(String(a.cwd))}${w ? ` (new branch ${w.branch}, from ${w.from})` : ''}`);
  if (w) say(`  packages: ${d.how === 'cloned' ? `cloned from ${tildify(d.from ?? '')}` : d.how === 'installed' ? 'installed' : `none (${d.why})`}`);
  say(`  message:  ${a.message}`);
  say(`  open it:  ${a.attach}`);
  say(`  when done: ${a.finish}`);
  return result.code;
};

const runFinish = async (args: string[], deps: StartCliDeps): Promise<number> => {
  const { flags, positional } = deps.parse(args, ['--yes', '--repo'], ['--list', '--dry-run', '--pretty', '--help']);
  if (flags.has('--help')) {
    deps.out(FINISH_USAGE);
    return 0;
  }
  const pretty = flags.has('--pretty');
  const { fail, say } = io(deps, 'finish', pretty);
  const wrong = (message: string): number => fail(2, message, pretty ? {} : { usage: FINISH_USAGE });
  const real = deps.finish();
  const real2 = pretty ? { ...real, progress: (l: string) => deps.err(`… ${l}`) } : real;
  if (flags.has('--list')) {
    if (positional.length || flags.has('--yes')) return wrong('--list takes no session');
    const repo = flags.get('--repo');
    const r = await listLeft(path.resolve(deps.cwd, typeof repo === 'string' ? repo : '.'), real2);
    if (!r.answer) return fail(r.code, r.error ?? 'failed');
    if (!pretty) {
      say(JSON.stringify(r.answer));
      return r.code;
    }
    for (const w of r.answer.warnings as string[]) deps.err(`! ${w}`);
    const rows = r.answer.worktrees as { path: string; free: boolean; left: Reason[] | null; note?: string; idleSession?: boolean }[];
    const free = rows.filter((x) => x.free);
    for (const x of rows.filter((y) => !y.free)) {
      say(tildify(x.path));
      if (x.note) say(`    ${x.note}`);
      for (const l of x.left ?? []) say(`    ${oneLine(l.text)}`);
    }
    if (free.length) say(`Nothing is left in ${free.length} of ${rows.length}:`);
    for (const x of free) say(`  codev session finish ${tildify(x.path)}${x.idleSession ? '   (an idle session is in it)' : ''}`);
    if (!rows.length) say('This repository has no other worktree.');
    return r.code;
  }
  if (flags.has('--repo')) return wrong('--repo belongs to --list');
  if (positional.length !== 1) return wrong(positional.length ? 'one session at a time' : 'which session? (--list shows the worktrees)');
  const yes = flags.get('--yes');
  const r = await finishSession(
    { query: positional[0], yes: typeof yes === 'string' ? yes : undefined, dryRun: flags.has('--dry-run') },
    real2,
  );
  if (!r.answer) return fail(r.code, r.error ?? 'failed');
  const a = r.answer;
  if (!pretty) {
    say(JSON.stringify(a));
    return r.code;
  }
  for (const w of (a.warnings as string[] | undefined) ?? []) deps.err(`! ${w}`);
  for (const l of a.done ? [] : (a.left as Reason[])) say(`• ${l.text}`);
  if (a.done) {
    const removed = a.removed as string[];
    say(`✓ ${a.name} is finished${removed.length ? `: ${tildify(removed[0])} is removed` : ''}`);
    if (a.branchKept) say(`  the branch ${a.branchKept} stays`);
    if (a.resume) say(`  the conversation: ${a.resume}`);
  } else if (a.dryRun) {
    say(a.wouldRemove ? `Would remove ${tildify(String(a.wouldRemove))}.` : 'Nothing would be removed.');
  }
  if (a.note) say(`  ${a.note}`);
  if (a.next) say(`Nothing was touched. To remove it although this is left: ${a.next}`);
  return r.code;
};

/** `codev session start|finish …`; resolves to the exit status. */
export const runStartCli = async (cmd: 'start' | 'finish', args: string[], deps: StartCliDeps): Promise<number> => {
  try {
    return await (cmd === 'start' ? runStart : runFinish)(args, deps);
  } catch (e) {
    const pretty = args.includes('--pretty');
    const message = (e as Error).message;
    deps.err(pretty ? `✗ ${message}` : JSON.stringify({ error: `${cmd}: ${message}` }));
    return /^--?\w[\w-]* needs a value|^unknown option|takes no value/.test(message) ? 2 : 1;
  }
};
