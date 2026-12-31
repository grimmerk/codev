/**
 * The command line of `codev queue`: run · show · hold · release · install.
 * What it does is in queue.ts (rules, files) and queue-run.ts (wait and run).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  Hold,
  holdFor,
  inTurn,
  Job,
  MAX_SLOTS,
  mayStart,
  newJobId,
  openQueueDir,
  outlook,
  queueDir,
  QueueState,
  readQueue,
  removeHold,
  repositoryName,
  setHold,
  slotsInUse,
  Ticket,
} from './queue';
import { continueWith, pauseOf, readPaused } from './queue-paused';
import { mostTogether } from './queue-room';
import { endLike, runInTurn, RunOptions } from './queue-run';
import type { PausedRecord } from './session-pause';
import { SHELL } from './shell-line';
import { shellQuote } from './shell-quote';
import { formatDuration } from './turn-lines';

export const QUEUE_USAGE = `codev queue — heavy commands take turns, for everything on this Mac

  codev queue run [options] -- <command> [args…]
      Wait for a turn, run the command, end with its exit status. Its input and
      output are untouched; what the queue says goes to stderr.
      --name <who>     shown to the others; default: the folder's name
      --class <word>   turns go round the classes; default: the repository
      --max <time>     it should not run longer: others see when it does
      --kill           with --max: stop it then (exit status 124)
      --wait <time>    give up when no turn came by then (exit status 75)
      --first          before the others, at most every second turn
      --room           not alone, but beside others that say --room too, while
                       memory and CPU have room; else it waits as without it.
                       At most a third of the number of cores run together.
      --slots <n>      it may run beside others, n in all (1 to ${MAX_SLOTS}; default 1:
                       alone). The smallest number among those that run counts.
                       With --room: at most so many.
      --nice           gives way to what you do yourself
      --quiet          no word about waiting
  codev queue [--pretty]
      Who runs, who waits and for what, which pauses hold. JSON, or for people.
  codev queue hold --for <time> [--reason <text>] [--class <word>] [--name <who>]
      Nothing new starts until then; what runs goes on. With --class only that
      class pauses. The same name again replaces the earlier pause.
  codev queue release [--name <who> | --all]
      End a pause early.
  codev queue install [--dir <folder>]
      Write a program "codev-queue" (default: ~/.local/bin) for shells that do
      not have the codev function: Codex, make, scripts.

<time> is 90s, 10m, 2h or 1h30m. For a whole shell line:
  codev queue run -- sh -c 'yarn lint && yarn test'

Whoever may not write in the queue's folder (a read-only sandbox) runs without
a turn and is told so. The folder: /tmp/codev-queue-<your user id>, or
$CODEV_QUEUE_DIR.`;

/** 90s, 10m, 2h, 1h30m → ms; undefined for anything else, also for nothing or zero. Pure. */
export const parseDuration = (s: string | undefined): number | undefined => {
  const m = /^(?:(\d{1,4})h)?(?:(\d{1,5})m)?(?:(\d{1,6})s)?$/.exec(s ?? '');
  if (!m) return undefined;
  return (
    (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) *
      1000 || undefined
  );
};

/** One line, no control characters: it is printed in other sessions' terminals. */
const word = (s: string, max = 80): string =>
  Array.from(s.replace(/[\p{Cc}\s]+/gu, ' ').trim())
    .slice(0, max)
    .join('');

type Values = Record<string, string | true>;

/**
 * Options up to the first word that is none, or to `--`; the rest is `rest`.
 * `takes`: the options that have a value. An error is a sentence. Pure.
 */
export const parseOptions = (
  argv: readonly string[],
  takes: readonly string[],
  flags: readonly string[],
): { values: Values; rest: string[] } | { error: string } => {
  const values: Values = {};
  let i = 0;
  for (; i < argv.length && argv[i].startsWith('-'); i++) {
    if (argv[i] === '--') {
      i++;
      break;
    }
    const [, key, inline] = /^(--?[a-z-]+)(?:=(.*))?$/s.exec(argv[i]) ?? [
      undefined,
      argv[i],
      undefined,
    ];
    if (flags.includes(key) && inline === undefined) values[key] = true;
    else if (takes.includes(key)) {
      const value = inline ?? argv[++i];
      if (value === undefined || (inline === undefined && value === '--'))
        return { error: `${key} needs a value` };
      values[key] = value;
    } else return { error: `unknown option ${argv[i]}` };
  }
  return { values, rest: argv.slice(i) };
};

/** The options of `run` that have a value; the launcher needs them too. */
const RUN_VALUES = ['--name', '--class', '--max', '--wait', '--slots'];

export interface QueueEnv {
  env: Record<string, string | undefined>;
  cwd: string;
  uid: number;
  now: number;
  /** Of the processor. */
  cores: number;
}

/** The program's name; for a whole shell line given as one word, only what it begins with. */
const programName = (first: string): string =>
  word(path.basename(fs.existsSync(first) ? first : first.split(/\s/)[0]));

/** What `run …` asks for, or a sentence about what is wrong with it. Pure but for the look at .git. */
export const runOptions = (
  argv: readonly string[],
  at: QueueEnv,
): RunOptions | { error: string } => {
  const parsed = parseOptions(argv, RUN_VALUES, [
    '--kill',
    '--first',
    '--room',
    '--nice',
    '--quiet',
  ]);
  if ('error' in parsed) return parsed;
  const { values, rest: command } = parsed;
  if (!command.length)
    return { error: 'no command: codev queue run -- <command>' };
  const [maxMs, waitMs] = [values['--max'], values['--wait']].map((v) =>
    parseDuration(v as string),
  );
  if (values['--max'] !== undefined && !maxMs)
    return { error: '--max needs a time such as 90s, 10m or 1h30m' };
  if (values['--wait'] !== undefined && !waitMs)
    return { error: '--wait needs a time such as 90s, 10m or 1h30m' };
  if (values['--kill'] && !maxMs)
    return { error: '--kill needs --max: when should it be stopped?' };
  const room = values['--room'] === true;
  const most = room ? Math.min(MAX_SLOTS, mostTogether(at.cores)) : MAX_SLOTS;
  const asked = Number(values['--slots'] ?? (room ? most : 1));
  if (!Number.isInteger(asked) || asked < 1 || asked > MAX_SLOTS)
    return { error: `--slots is a number from 1 to ${MAX_SLOTS}` };
  const slots = Math.min(asked, most);
  const name =
    word((values['--name'] as string) ?? path.basename(at.cwd)) || '/';
  const session = at.env.CODEX_THREAD_ID || at.env.CLAUDE_CODE_SESSION_ID;
  const job: Job = {
    id: newJobId(at.now),
    name,
    class:
      word((values['--class'] as string) ?? repositoryName(at.cwd)) || name,
    program: programName(command[0]),
    cwd: at.cwd,
    pid: process.pid,
    ...(session ? { session } : {}),
    waitsSince: at.now,
    ...(maxMs ? { maxMs } : {}),
    slots,
    ...(room ? { room } : {}),
    ...(values['--first'] ? { first: true } : {}),
  };
  const on = (k: string) => values[k] === true;
  return {
    dir: queueDir(at.env, at.uid),
    uid: at.uid,
    job,
    command,
    waitMs,
    kill: on('--kill'),
    nice: on('--nice'),
    quiet: on('--quiet'),
  };
};

// ---------------------------------------------------------------- show

const seconds = (ms: number): number => Math.max(0, Math.round(ms / 1000));

/** The waiting jobs in the order of their turns, those that a hold keeps last. Pure. */
export const lineOf = (
  s: QueueState,
  now: number,
): (Ticket & { hold?: Hold })[] => {
  const held = s.waiting.map((t) => ({
    ...t,
    hold: holdFor(t.class, s.holds, now),
  }));
  return [
    ...inTurn(
      held.filter((t) => !t.hold),
      s.turns,
      now,
    ),
    ...inTurn(
      held.filter((t) => t.hold),
      s.turns,
      now,
    ),
  ];
};

/**
 * Why a waiting job does not start although nobody goes before it, where that
 * is not plain from who runs: it is about memory, CPU or running together. Pure.
 */
export const waitsFor = (
  s: QueueState,
  t: Ticket,
  now: number,
): string | undefined => {
  const { before, hold, noRoom } = outlook(s, t, now);
  if (hold || before.length) return undefined;
  if (noRoom) return noRoom;
  const used = slotsInUse(s);
  if (mayStart(t.slots, used)) return undefined; // it starts in a moment
  if (t.slots === 1)
    return used.some((n) => n > 1) ? 'waits to run alone' : undefined;
  if (used.includes(1)) return 'waits for one that runs alone';
  return `waits for a place, at most ${Math.min(t.slots, ...used)} together`;
};

/** The JSON of `codev queue`; `paused`: what CodeV has paused. Pure. */
export const queueJson = (
  s: QueueState,
  now: number,
  paused: readonly PausedRecord[] = [],
) => {
  const pauseText = (t: Ticket) => {
    const p = pauseOf(t, paused);
    return p ? { ...p, continueWith: continueWith(p) } : null;
  };
  const about = (t: Ticket) => ({
    name: t.name,
    class: t.class,
    program: t.program,
    folder: t.cwd,
    session: t.session ?? null,
    pid: t.pid,
    slots: t.slots,
    room: Boolean(t.room),
    first: Boolean(t.first),
    waitsSince: t.waitsSince,
  });
  return {
    at: now,
    running: s.running.map((t) => ({
      ...about(t),
      runsSince: t.runsSince,
      waitedSeconds: seconds(t.runsSince - t.waitsSince),
      runsSeconds: seconds(now - t.runsSince),
      maxSeconds: t.maxMs ? seconds(t.maxMs) : null,
      overMax: Boolean(t.maxMs && now - t.runsSince > t.maxMs),
      commandPid: t.commandPid ?? null,
      /** Its `codev queue run` was killed; the command still runs, and still has its place. */
      orphan: Boolean(t.orphan),
      /** Paused by `codev session pause` or in the app: it keeps its turn, and goes on with this command. */
      paused: pauseText(t),
    })),
    /** Jobs that run, and about which the disk had no room for a word. */
    runningUnknown: s.unknown,
    waiting: lineOf(s, now).map((t) => ({
      ...about(t),
      waitsSeconds: seconds(now - t.waitsSince),
      heldBy: t.hold?.name ?? null,
      /** A sentence, for the one whose turn it would be. */
      waitsFor: waitsFor(s, t, now) ?? null,
    })),
    holds: s.holds.map((h) => ({
      name: h.name,
      class: h.class ?? null,
      reason: h.reason,
      since: h.since,
      until: h.until,
      leftSeconds: seconds(h.until - now),
    })),
    warnings: s.warnings,
  };
};

/** Columns a terminal uses: Chinese, Japanese and Korean characters and emoji take two. */
const width = (s: string): number =>
  Array.from(s).reduce(
    (n, c) =>
      n +
      (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u.test(
        c,
      )
        ? 2
        : 1),
    0,
  );

/** Rows as columns, two spaces apart; the last cell of a row is not padded. Pure. */
const table = (rows: readonly string[][]): string[] => {
  const widths = rows[0].map((_, i) =>
    Math.max(...rows.map((r) => width(r[i]))),
  );
  return rows.map((r) =>
    r
      .map((cell, i) => cell + ' '.repeat(widths[i] - width(cell) + 2))
      .join('')
      .trimEnd(),
  );
};

/** `codev queue --pretty`. Pure. */
export const queueText = (
  s: QueueState,
  now: number,
  paused: readonly PausedRecord[] = [],
): string => {
  const about = (t: Ticket) => [t.name, t.program, t.class];
  const blocks: string[][] = [];
  if (s.holds.length)
    blocks.push(
      s.holds.map(
        (h) =>
          `PAUSED  ${h.class ? `class ${h.class}` : 'nothing new starts'}, ${formatDuration(h.until - now)} more · ${h.name}${h.reason ? `: ${h.reason}` : ''}`,
      ),
    );
  if (s.running.length || s.unknown) {
    const rows = s.running.map((t) => {
      const ran = now - t.runsSince;
      const p = pauseOf(t, paused);
      const notes = [
        ...(p
          ? [
              `${p.part ? 'programs it started PAUSED' : 'PAUSED'} for ${formatDuration(now - p.since)}, keeps its turn, goes on with: ${continueWith(p)}`,
            ]
          : []),
        ...(t.maxMs && ran > t.maxMs
          ? [`OVER its --max of ${formatDuration(t.maxMs)}`]
          : []),
        ...(t.orphan
          ? [`its codev was killed, process ${t.commandPid} goes on`]
          : []),
      ];
      const waited = t.runsSince - t.waitsSince;
      return [
        '',
        formatDuration(ran),
        waited < 1000 ? '-' : formatDuration(waited),
        ...about(t),
        notes.join(' · '),
      ];
    });
    const head = ['RUNS', 'for', 'waited', 'who', 'program', 'class', ''];
    blocks.push([
      ...(rows.length ? table([head, ...rows]) : ['RUNS']),
      ...(s.unknown
        ? [
            `      ${s.unknown} more, about which nothing could be written (is the disk full?)`,
          ]
        : []),
    ]);
  }
  const line = lineOf(s, now);
  if (line.length)
    blocks.push(
      table([
        ['WAITS', 'for', 'who', 'program', 'class', ''],
        ...line.map((t, i) => [
          String(i + 1).padStart(5),
          formatDuration(now - t.waitsSince),
          ...about(t),
          t.hold
            ? `paused by ${t.hold.name}`
            : [t.first ? 'first' : '', waitsFor(s, t, now) ?? '']
                .filter(Boolean)
                .join(' · '),
        ]),
      ]),
    );
  if (s.warnings.length) blocks.push(s.warnings.map((w) => `NOTE  ${w}`));
  return (
    blocks.map((b) => b.join('\n')).join('\n\n') ||
    'Nothing runs, nothing waits.'
  );
};

// ---------------------------------------------------------------- install

const MARK = 'Written by "codev queue install"';

/**
 * `codev-queue`, a program of its own: `codev` is a function that only the
 * user's own shells have, and only with more than one account. When CodeV is
 * not where it was, `run` still runs the command. Pure.
 */
export const launcher = (
  execPath: string,
  script: string,
  electron: boolean,
): string => {
  const args = [
    execPath,
    script,
    ...(path.basename(script) === 'codev-queue.js' ? [] : ['queue']),
  ]
    .map(shellQuote)
    .join(' ');
  // Not /bin/sh where it can be helped: on a busy Mac it can take seconds to start, bash by its own name does not.
  return `#!${SHELL}
# codev queue, for shells without the codev function. ${MARK}.
if [ ! -x ${shellQuote(execPath)} ] || [ ! -f ${shellQuote(script)} ]; then
  echo "codev-queue: CodeV is not where it was; run its \\"queue install\\" again" >&2
  [ "$1" = run ] || exit 127
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --) shift; break ;;
      ${RUN_VALUES.join(' | ')}) shift; [ $# -gt 0 ] && shift ;;
      -*) shift ;;
      *) break ;;
    esac
  done
  [ $# -gt 0 ] || exit 2
  echo "codev-queue: running without a turn" >&2
  exec "$@"
fi
exec ${electron ? 'env ELECTRON_RUN_AS_NODE=1 ' : ''}${args} "$@"
`;
};

const install = (
  dir: string,
  env: QueueEnv['env'],
  out: (l: string) => void,
  err: (l: string) => void,
): number => {
  const file = path.join(dir, 'codev-queue');
  let before: string | undefined;
  try {
    before = fs.readFileSync(file, 'utf-8');
  } catch (e) {
    // There, but not readable: then it is not from here.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') before = '';
  }
  if (before !== undefined && !before.includes(MARK)) {
    err(
      `codev queue: ${file} is there already and is not from here; left as it is`,
    );
    return 1;
  }
  fs.mkdirSync(dir, { recursive: true });
  // A new file under the name, so that a shell that reads the old one now is not disturbed.
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(
    tmp,
    launcher(
      process.execPath,
      fs.realpathSync(process.argv[1]),
      Boolean(process.versions.electron),
    ),
    { mode: 0o755 },
  );
  fs.renameSync(tmp, file);
  out(`${file} written`);
  const onPath = (env.PATH ?? '')
    .split(':')
    .some((d) => d && path.resolve(d) === path.resolve(dir));
  if (!onPath) out(`${dir} is not on your PATH: add it, or use the full path`);
  return 0;
};

// ---------------------------------------------------------------- the command

export interface QueueIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Everything but `run`, which ends the process itself. */
export const runQueueCli = (
  argv: readonly string[],
  at: QueueEnv,
  io: QueueIo,
): number => {
  const wrong = (message: string): number => {
    io.err(`codev queue: ${message}\n(codev queue help)`);
    return 2;
  };
  const command =
    argv[0] === undefined ||
    (argv[0].startsWith('-') && !['-h', '--help'].includes(argv[0]))
      ? 'show'
      : argv[0];
  const args = command === argv[0] ? argv.slice(1) : [...argv];
  if (
    ['help', '-h', '--help'].includes(command) ||
    args.some((a) => a === '--help' || a === '-h')
  ) {
    io.out(QUEUE_USAGE);
    return 0;
  }
  const dir = queueDir(at.env, at.uid);
  const defaultName = word(path.basename(at.cwd)) || '/';

  switch (command) {
    case 'show': {
      const p = parseOptions(args, [], ['--pretty', '--json']);
      if ('error' in p) return wrong(p.error);
      if (p.rest.length) return wrong(`unexpected "${p.rest[0]}"`);
      const state = readQueue(dir, at.now);
      const paused = readPaused(at.env);
      io.out(
        p.values['--pretty']
          ? queueText(state, at.now, paused)
          : JSON.stringify(queueJson(state, at.now, paused), null, 2),
      );
      return 0;
    }
    case 'hold': {
      const p = parseOptions(
        args,
        ['--for', '--reason', '--class', '--name'],
        [],
      );
      if ('error' in p) return wrong(p.error);
      if (p.rest.length) return wrong(`unexpected "${p.rest[0]}"`);
      const ms = parseDuration(p.values['--for'] as string);
      if (!ms)
        return wrong(
          'hold needs --for <time>, such as 30m: a pause always has an end',
        );
      const cls =
        p.values['--class'] === undefined
          ? undefined
          : word(p.values['--class'] as string);
      if (cls === '') return wrong('--class needs a word');
      const name =
        word((p.values['--name'] as string) ?? defaultName) || defaultName;
      openQueueDir(dir, at.uid);
      setHold(dir, {
        name,
        ...(cls ? { class: cls } : {}),
        reason: word((p.values['--reason'] as string) ?? '', 200),
        since: at.now,
        until: at.now + ms,
      });
      io.out(
        `${cls ? `Class ${cls} pauses` : 'Nothing new starts'} for ${formatDuration(ms)}. To end it early: codev queue release --name ${/^[\w.-]+$/.test(name) ? name : shellQuote(name)}`,
      );
      return 0;
    }
    case 'release': {
      const p = parseOptions(args, ['--name'], ['--all']);
      if ('error' in p) return wrong(p.error);
      if (p.rest.length) return wrong(`unexpected "${p.rest[0]}"`);
      const { holds } = readQueue(dir, at.now);
      const name = word((p.values['--name'] as string) ?? defaultName);
      const mine = p.values['--all']
        ? holds
        : holds.filter((h) => h.name === name);
      mine.forEach((h) => removeHold(dir, h));
      if (mine.length) io.out(`Ended: ${mine.map((h) => h.name).join(', ')}`);
      else if (holds.length)
        io.err(
          `codev queue: no pause of "${name}"; there is: ${holds.map((h) => h.name).join(', ')}`,
        );
      else io.out('No pause holds.');
      return mine.length || !holds.length ? 0 : 1;
    }
    case 'install': {
      const p = parseOptions(args, ['--dir'], []);
      if ('error' in p) return wrong(p.error);
      if (p.rest.length) return wrong(`unexpected "${p.rest[0]}"`);
      return install(
        path.resolve(
          at.cwd,
          (p.values['--dir'] as string) ??
            path.join(os.homedir(), '.local', 'bin'),
        ),
        at.env,
        io.out,
        io.err,
      );
    }
    default:
      return wrong(`unknown command "${command}"`);
  }
};

/** `codev queue …` as a process. `run` goes on after this returns, and ends the process like its command. */
export const runQueueMain = (argv: readonly string[]): number => {
  const io: QueueIo = {
    out: (l) => process.stdout.write(`${l}\n`),
    err: (l) => process.stderr.write(`${l}\n`),
  };
  const at: QueueEnv = {
    env: process.env,
    cwd: process.cwd(),
    uid: process.getuid?.() ?? 0,
    now: Date.now(),
    cores: os.cpus().length,
  };
  try {
    const own = argv.slice(
      1,
      argv.includes('--') ? argv.indexOf('--') : undefined,
    );
    if (argv[0] !== 'run' || own[0] === '--help' || own[0] === '-h')
      return runQueueCli(argv, at, io);
    const options = runOptions(argv.slice(1), at);
    if ('error' in options) {
      io.err(`codev queue: ${options.error}\n(codev queue help)`);
      return 2;
    }
    runInTurn(options).then(endLike, (e) => {
      io.err(`codev queue: ${(e as Error).stack}`);
      process.exit(1);
    });
    return 0;
  } catch (e) {
    io.err(`codev queue: ${(e as Error).message}`);
    return 1;
  }
};
