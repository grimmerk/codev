/**
 * `codev session now`: asks every source at once and prints one report
 * (now.ts). What is specific to a source, and how each can fail, is in the
 * source's own file; codev-session.ts hands this command over before its own
 * parsing, like the Codex commands. Reads only, stores nothing.
 */
import {
  BREAK_MS, composeNow, lastBreak, LONGEST_MS, NO_USAGE, NOW_PARTS, NowInputs, nowJson, NowPart, NowSession, NowWaiting, parseSince, renderNow, SinceWhy,
} from './now';
import { PullAnswer } from './pr-state';
import { MachineState } from './resources';
import { NO_FACTS, SessionFacts } from './session-facts';
import { UsageAnswer } from './usage-reading';

export const NOW_USAGE = `codev session now [--since <time>] [--only <parts>] [--no-network] [--pretty]

  One look at everything: which sessions wait for you, stopped, work, finished
  or ended, of every Claude and Codex account, with what each one DID; the state
  of your pull requests; your usage limits; the load of this machine.

  --since <time>   90m, 8h, 2d, HH:MM, or a date and time (at most 7 days back).
                   Without it: your last message before your last break of
                   ${BREAK_MS / 60_000} minutes or more.
  --only <parts>   of ${NOW_PARTS.join(', ')}; several with commas
  --no-network     without the pull requests, which are read from GitHub with
                   your own gh login
  --pretty         for a person, at most 40 lines. Else JSON.

  Facts and words are kept apart. commits, prs, tests and files come from what
  Claude Code recorded about the commands that ran (a test run counts as passed
  only when its own summary line says so); says is the session's own words.
  A source that could not be read is null, with the reason in warnings: null
  is never "nothing". skipped names the parts you left out.
  Optional files: usage limits and shared locks, see "codev session now" in the
  README. Read-only; no model call. The answer names your private repositories.`;

/** One session as `list`, `list --codex` and `waiting` print it: the fields used here. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

export interface RecentTranscript {
  sessionId: string;
  account: string;
  file: string;
}

export interface NowCliDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  now: () => number;
  /** Run another `codev session` command: its stdout as JSON, and what it warned of. Rejects with a sentence. */
  ask: (argv: string[]) => Promise<{ answer: Json; warnings: string[] }>;
  /** When the user wrote, any session, epoch ms; and what could not be read of that. */
  promptTimes: () => { times: number[]; warnings: string[] };
  /** Transcripts that changed since a time, those of running sessions included; `unread`: accounts whose folder could not be read. */
  recent: (since: number) => { found: RecentTranscript[]; unread: string[] };
  /** Title and folder of sessions that no longer run; one-shot runs of a script are left out. */
  ended: (sessions: RecentTranscript[]) => { sessionId: string; account: string; title: string; projectPath: string; lastActivity: number }[];
  facts: (file: string, since: number) => SessionFacts | null;
  pulls: (since: number, now: number) => Promise<PullAnswer>;
  usage: (now: number) => UsageAnswer;
  machine: (now: number) => Promise<{ machine: MachineState; warnings: string[] }>;
}

const ms = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) || 0 : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const parse = (argv: string[], now: number): { since: number | null; parts: Set<NowPart>; pretty: boolean; help: boolean } => {
  const parts = new Set<NowPart>(NOW_PARTS);
  const found = { since: null as number | null, parts, pretty: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const [name, glued] = argv[i].startsWith('--') && argv[i].includes('=') ? [argv[i].slice(0, argv[i].indexOf('=')), argv[i].slice(argv[i].indexOf('=') + 1)] : [argv[i], undefined];
    const value = (): string => {
      const v = glued ?? argv[++i];
      if (!v) throw new Error(`${name} needs a value`);
      return v;
    };
    if (name === '--pretty') found.pretty = true;
    else if (name === '--help' || name === '-h') found.help = true;
    else if (name === '--no-network') parts.delete('prs');
    else if (name === '--since') {
      const v = value();
      const t = parseSince(v, now);
      if (t === null) throw new Error(`--since ${v}: give 90m, 8h, 2d, HH:MM or a past date`);
      if (now - t > LONGEST_MS) throw new Error('--since goes back 7 days at most');
      found.since = t;
    } else if (name === '--only') {
      const wanted = value().split(',').map((x) => x.trim());
      const wrong = wanted.find((x) => !(NOW_PARTS as readonly string[]).includes(x));
      if (wrong !== undefined) throw new Error(`--only: no part "${wrong}" (have: ${NOW_PARTS.join(', ')})`);
      for (const p of NOW_PARTS) if (!wanted.includes(p)) parts.delete(p);
    } else throw new Error(`unexpected argument "${argv[i]}"`);
  }
  return found;
};

/** The sessions of every agent, with what they did. A list that cannot be read is null; a part of it that cannot, a warning. */
const readSessions = async (
  deps: NowCliDeps,
  since: number,
  warnings: string[],
): Promise<Pick<NowInputs, 'sessions' | 'waiting' | 'prompts'>> => {
  const failed = (what: string) => (e: Error): null => {
    warnings.push(`${what}: ${e.message}`);
    return null;
  };
  /** A command can answer and still have missed a part: that part must not read as "nothing". */
  const ask = async (what: string, argv: string[]): Promise<Json> => {
    const { answer, warnings: said } = await deps.ask(argv);
    for (const w of said) warnings.push(w.startsWith(`${what}: `) ? w : `${what}: ${w}`);
    return answer;
  };
  const [live, waiting, codex] = await Promise.all([
    ask('sessions', ['list', '--live']).catch(failed('sessions')),
    ask('waiting', ['waiting']).catch(failed('waiting')),
    // All of them: one that waits at a prompt can be old. The command knows them all anyway.
    ask('Codex threads', ['list', '--codex', '--all']).catch(failed('Codex threads')),
  ]);
  if (!Array.isArray(live?.sessions)) return { sessions: null, waiting: null, prompts: [] };

  const { found: recent, unread: closed } = deps.recent(since);
  for (const account of closed) warnings.push(`sessions: the transcripts of "${account}" could not be listed; sessions of it that ended are missing, and what the others did is null`);
  const used = new Set<string>();
  let unread = 0;
  let part = 0;
  const facts = (account: string, sessionId: string): SessionFacts | null => {
    const same = recent.filter((r) => r.sessionId === sessionId);
    // Its own account's; another account's only when there is just that one (a shared folder).
    const file = (same.find((r) => r.account === account) ?? (same.length === 1 ? same[0] : undefined))?.file;
    if (!file) return closed.includes(account) ? null : NO_FACTS;
    used.add(file);
    const f = deps.facts(file, since);
    if (!f) unread++;
    if (f?.partial) part++;
    return f;
  };
  const sessions: NowSession[] = [];
  const have = new Set<string>();
  const add = (s: Omit<NowSession, 'agent' | 'facts'>): void => {
    // Two accounts can each have a session with one id.
    const key = `${s.account}\0${s.sessionId}`;
    if (have.has(key)) return;
    have.add(key);
    sessions.push({ agent: 'claude', ...s, facts: facts(s.account, s.sessionId) });
  };
  for (const s of live.sessions as Json[]) {
    add({
      sessionId: str(s.sessionId), title: str(s.title), account: str(s.account), projectPath: str(s.projectPath), live: true, background: false,
      status: s.status ?? null, lastActivity: ms(s.lastActivity), sendTo: s.sendTo ?? null,
    });
  }
  // A background session waits with no process: only `waiting` knows it.
  const items: Json[] | null = Array.isArray(waiting?.items) ? waiting.items : null;
  for (const { session: s, since: asked } of items ?? []) {
    // Two processes can run one session: the one that asks is the one to answer.
    const known = sessions.find((x) => x.sessionId === str(s?.sessionId) && x.account === str(s?.account));
    if (known && s?.sendTo) known.sendTo = s.sendTo;
    add({
      sessionId: str(s?.sessionId), title: str(s?.title), account: str(s?.account), projectPath: str(s?.projectPath), live: s?.live === true, background: s?.background === true,
      status: s?.status ?? null, lastActivity: ms(asked), sendTo: s?.sendTo ?? null,
    });
  }
  for (const s of deps.ended(recent.filter((r) => !used.has(r.file) && !have.has(`${r.account}\0${r.sessionId}`)))) {
    add({ ...s, live: false, background: false, status: null, sendTo: null });
  }
  const asks: NowWaiting[] | null =
    items?.map((i) => ({ kind: str(i.kind), text: str(i.text), since: ms(i.since), recap: i.detail?.recap === true, sessionId: str(i.session?.sessionId), account: str(i.session?.account) })) ?? null;
  /** What Codex threads ask comes with their list, whatever became of `waiting`. */
  const prompts: NowWaiting[] = [];
  for (const s of (Array.isArray(codex?.sessions) ? codex.sessions : []) as Json[]) {
    const lastActivity = ms(s.lastActivity);
    // `live` null: could not be told; the command says so in its warnings.
    const live = typeof s.live === 'boolean' ? s.live : null;
    if (live !== true && lastActivity < since) continue;
    const sessionId = str(s.sessionId);
    const account = str(s.account);
    sessions.push({
      agent: 'codex', sessionId, title: str(s.title), account, projectPath: str(s.projectPath), live, background: false,
      status: s.status ?? null, lastActivity, sendTo: s.sendTo ?? null, codexHome: str(s.codexHome), facts: null,
    });
    if (Array.isArray(s.activeFlags) && s.activeFlags.length) {
      prompts.push({ kind: 'prompt', text: s.activeFlags.includes('waitingOnUserInput') ? 'asks you something' : 'waits for your approval', since: lastActivity, sessionId, account });
    }
  }
  if (unread) warnings.push(`sessions: the transcripts of ${unread} could not be read; what they did is null`);
  if (part) warnings.push(`sessions: of ${part} only the last part was read; their counts may be too low`);
  return { sessions, waiting: asks, prompts };
};

/** Run it; resolves to the exit status. Never rejects. */
export const runNowCli = async (argv: string[], deps: NowCliDeps): Promise<number> => {
  const at = deps.now();
  const pretty = argv.includes('--pretty');
  const fail = (code: number, message: string): number => {
    deps.err(pretty ? message : JSON.stringify({ error: message }));
    return code;
  };
  let options: ReturnType<typeof parse>;
  try {
    options = parse(argv, at);
  } catch (e) {
    return fail(2, `now: ${(e as Error).message}`);
  }
  if (options.help) {
    deps.out(NOW_USAGE);
    return 0;
  }
  try {
    const warnings: string[] = [];
    // Also with a time given: what the user has seen depends on when they came back.
    const wrote = options.since === null || options.parts.has('sessions') ? deps.promptTimes() : { times: [], warnings: [] };
    warnings.push(...wrote.warnings);
    const pause = lastBreak(wrote.times, at);
    const since = options.since ?? pause.since;
    const sinceWhy: SinceWhy = options.since === null ? pause.why : 'asked';
    const { parts } = options;
    // GitHub first: it is the slowest, and it is only waited for.
    const pulls = parts.has('prs') ? deps.pulls(since, at) : null;
    const machine = parts.has('machine') ? deps.machine(at) : null;
    const local = parts.has('sessions') ? await readSessions(deps, since, warnings) : { sessions: null, waiting: null, prompts: [] };
    const usage = parts.has('usage') ? deps.usage(at) : null;
    const [p, m] = [await pulls, await machine];
    warnings.push(...(p?.warnings ?? []), ...(usage?.warnings ?? []), ...(m?.warnings ?? []));
    if (usage && !usage.readings && !usage.warnings.length) warnings.push(NO_USAGE);
    const report = composeNow({
      at, since, sinceWhy, back: pause.back, ...local,
      prs: p?.prs ?? null, allPrs: p?.all ?? false, usage: usage?.readings ?? null, machine: m?.machine ?? null,
      skipped: NOW_PARTS.filter((x) => !parts.has(x)), warnings: [...new Set(warnings)],
    });
    if (options.pretty) for (const l of renderNow(report)) deps.out(l);
    else deps.out(JSON.stringify(nowJson(report)));
    return 0;
  } catch (e) {
    return fail(1, `now: ${(e as Error)?.message ?? String(e)}`);
  }
};
