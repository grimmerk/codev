/**
 * Which sessions wait for the user, and what they ask: `codev session waiting`.
 *
 * Three sources, none of them a model or the network:
 *   - the registration a running session keeps (`sessions/<pid>.json`), whose
 *     `status` is `waiting` at a permission prompt or a question tool;
 *   - `claude agents --json`, for background sessions: Claude Code itself says
 *     which are `blocked`, also when their process is gone (it stops the
 *     process of a session nobody looks at; a reply starts it again);
 *   - the end of the transcript, for everything else: a question in plain
 *     text (asks-user.ts), in the last reply or in the recap written after it,
 *     a usage limit, an API error.
 *
 * Design, measurements and what it misses: docs/session-waiting-design.md.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { findAsk } from './asks-user';
import { childEnv } from './child-env';
import { IdentityAccount } from './session-identity';
import { EarlierText, TurnEnd } from './turn-end';

/**
 * - `prompt`: a permission prompt or a question tool is open in the session;
 * - `question`: its last message asks something, in plain text;
 * - `usage-limit`: the turn ended at a usage limit;
 * - `error`: the turn ended in another API error (login expired, no connection);
 * - `cut-off`: the turn did not end: its process did (a crash, a restart of the
 *   Mac), and the one that runs the session now has not gone on with it;
 * - `unsure`: Claude Code says the session needs the user, its text does not
 *   show for what.
 *
 * More kinds may come: whoever reads the JSON must ignore one it does not know.
 */
export type WaitingKind =
  | 'prompt'
  | 'question'
  | 'usage-limit'
  | 'error'
  | 'cut-off'
  | 'unsure';

export interface Waiting {
  kind: WaitingKind;
  /** One line: what is asked, or what stopped the session. */
  text: string;
  /** The text around it, as written: enough to decide. */
  context: string;
  /** Epoch ms since when; 0 when unknown. */
  since: number;
  /** What only this kind has. */
  detail: Record<string, unknown>;
}

/** What Claude Code itself reports about the session, besides its transcript. */
export interface Reported {
  /** The status of each process that runs the session; none when it is not running. */
  statuses: { status: string; waitingFor?: string; updatedAt: number; startedAt?: number }[];
  /** A background session's `state` (`claude agents --json`); undefined for any other. */
  state?: string;
}

const CONTEXT_BEFORE = 500;
const CONTEXT_AFTER = 200;

const clipped = (s: string, max: number): string => {
  const points = Array.from(s);
  return points.length <= max ? s : `${points.slice(0, max - 1).join('')}…`;
};
const oneLine = (s: string, max = 300): string =>
  clipped(s.replace(/\s+/g, ' ').trim(), max);

/** The part of one very long line around `question`, or its end when the words are not found as they are. */
const partOf = (line: string, question: string): string => {
  if (line.length <= 4 * CONTEXT_BEFORE) return line;
  line = line.replace(/[*_]{2,}/g, ''); // as in the question
  const at = question ? line.lastIndexOf(question) : -1;
  const start = at < 0 ? line.length : at;
  const from = Math.max(0, start - 2 * CONTEXT_BEFORE);
  const to = Math.min(line.length, start + question.length + CONTEXT_AFTER);
  // Never half of a character that takes two units.
  const part = line
    .slice(from, to)
    .replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '');
  return `${from > 0 ? '…' : ''}${part}${to < line.length ? '…' : ''}`;
};

/**
 * The message's lines around `line`, where `question` is: what leads up to it
 * first, then a little of what follows. Pure.
 */
export const contextAround = (
  message: string,
  line: number,
  question = '',
): string => {
  const lines = message.split('\n');
  lines[line] = partOf(lines[line], question);
  let from = line;
  let to = line;
  for (let n = 0; from > 0 && n + lines[from - 1].length <= CONTEXT_BEFORE; )
    n += lines[--from].length;
  for (
    let n = 0;
    to < lines.length - 1 && n + lines[to + 1].length <= CONTEXT_AFTER;
  )
    n += lines[++to].length;
  const text = clipped(
    lines
      .slice(from, to + 1)
      .join('\n')
      .trim(),
    4 * CONTEXT_BEFORE,
  );
  const more = (part: string[]) => part.some((l) => l.trim());
  return `${more(lines.slice(0, from)) ? '…\n' : ''}${text}${more(lines.slice(to + 1)) ? '\n…' : ''}`;
};

/**
 * A request that is only a heading ("等你決定", "Decisions for you:") says
 * nothing by itself: the items under it, up to the next heading, on the same
 * line. Pure.
 */
export const withItems = (
  message: string,
  question: string,
  line: number,
): string => {
  const next = message
    .split('\n')
    .slice(line + 1)
    .filter((l) => l.trim());
  const heading = /[：:]$/.test(question) || Array.from(question).length <= 12;
  if (!heading || !next.length) return question;
  const end = next.findIndex((l) =>
    /^\s*(#{1,6}\s|\*\*[^*]+\*\*[：:]?\s*$)/.test(l),
  );
  const items = (end < 0 ? next : next.slice(0, end))
    .join(' ')
    .replace(/\*\*/g, '');
  return items ? `${question.replace(/[：:]$/, '')}: ${items}` : question;
};

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

/** An open prompt, from the tool call it is about when the transcript shows one. */
const promptOf = (
  end: TurnEnd | null,
  waitingFor: string,
  since: number,
): Waiting => {
  const detail: Record<string, unknown> = { waitingFor };
  if (end?.kind !== 'tool') {
    return { kind: 'prompt', text: waitingFor, context: '', since, detail };
  }
  detail.tool = end.name;
  const input: Json = end.input ?? {};
  const questions: Json[] = Array.isArray(input.questions)
    ? input.questions
    : [];
  if (end.name === 'AskUserQuestion' && questions.length) {
    const asked = questions.map((q) => ({
      question: String(q?.question ?? ''),
      options: (Array.isArray(q?.options) ? q.options : []) as Json[],
    }));
    detail.questions = asked.map((q) => ({
      question: q.question,
      options: q.options.map((o) => o?.label),
    }));
    const context = asked
      .map((q) =>
        [
          q.question,
          ...q.options.map((o) => `- ${o?.label}: ${o?.description ?? ''}`),
        ].join('\n'),
      )
      .join('\n\n');
    return {
      kind: 'prompt',
      text: oneLine(asked[0].question),
      context,
      since,
      detail,
    };
  }
  const what =
    input.command ??
    input.file_path ??
    input.url ??
    input.plan ??
    JSON.stringify(input);
  return {
    kind: 'prompt',
    text: oneLine(`${end.name}: ${what}`),
    context: clipped(String(what), 2 * CONTEXT_BEFORE),
    since,
    detail,
  };
};

/** Tools that ask the user something. */
const ASKING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

/**
 * A turn that died with its process: it stands still until the user says so.
 * What it asked with a tool is asked still, although its dialog is gone.
 */
const cutOffOf = (end: Extract<TurnEnd, { kind: 'tool' | 'open' }>): Waiting => {
  if (end.kind === 'open') {
    return { kind: 'cut-off', text: 'It was cut off before it had answered', context: '', since: end.at, detail: {} };
  }
  const { waitingFor: _, ...detail } = promptOf(end, '', end.at).detail;
  const call = { ...promptOf(end, '', end.at), detail };
  return ASKING_TOOLS.has(end.name)
    ? { ...call, kind: 'question', detail: { form: 'question', cutOff: true, ...detail } }
    : { ...call, kind: 'cut-off' };
};

/** The question one closing text asks, or null. Pure. */
const questionIn = (said: EarlierText): Waiting | null => {
  const ask = findAsk(said.text);
  return (
    ask && {
      kind: 'question',
      text: oneLine(
        ask.form === 'request'
          ? withItems(said.text, ask.question, ask.line)
          : ask.question,
      ),
      context: contextAround(said.text, ask.line, ask.question),
      since: said.at,
      detail: { form: ask.form },
    }
  );
};

/**
 * What the session waits for, or null: it is working, somebody has written to
 * it since, or its last message only reports. Pure.
 */
export const waitingOf = (
  end: TurnEnd | null,
  reported: Reported,
  /** The closing texts before the last one that only turns nobody started came after (turn-end.ts). Read only when needed. */
  earlier: () => readonly EarlierText[] = () => [],
): Waiting | null => {
  const { statuses, state } = reported;
  // Two processes can run one session: a prompt open in one is there whatever the other does.
  const open = statuses.find((s) => s.status === 'waiting');
  if (open)
    return promptOf(
      end,
      open.waitingFor || 'prompt',
      open.updatedAt || end?.at || 0,
    );
  if (statuses.some((s) => s.status === 'busy')) return null;
  // Between two steps of work it drives by itself (a /loop, a wait on CI).
  if (state === 'working') return null;
  if (!end) {
    // No transcript, or no turn in the part that is read: that is no sign that it waits no longer.
    if (state !== 'blocked') return null;
    const text =
      'Claude Code reports it as blocked; its last turn could not be read';
    return { kind: 'unsure', text, context: '', since: 0, detail: {} };
  }
  // The process went away with the prompt still open.
  if (end.kind === 'tool' && state === 'blocked') return promptOf(end, 'prompt', end.at);
  if (end.kind === 'tool' || end.kind === 'open') {
    // Every process there is began after the last record: the turn is not theirs.
    // In one that ran then, a call can wait for something in the background.
    const died = statuses.length ? statuses.every((s) => !!s.startedAt && s.startedAt > end.at) : state === undefined;
    return died && end.at && (end.kind === 'tool' || end.unanswered) ? cutOffOf(end) : null;
  }
  if (end.kind === 'error') {
    return {
      kind: end.limit ? 'usage-limit' : 'error',
      text: oneLine(end.text),
      context: clipped(end.text.trim(), 4 * CONTEXT_BEFORE),
      since: end.at,
      detail: {},
    };
  }
  const asked = questionIn(end);
  if (asked) return asked;
  // Its last words only report, but a background task or a wake-up started
  // that turn: the question before it is as open as it was.
  const before = earlier();
  for (let i = 0; i < before.length; i++) {
    const q = questionIn(before[i]);
    if (q) return { ...q, detail: { ...q.detail, laterTurns: i + 1 } };
  }
  // The recap looks further back than the last reply: "still waiting for you to
  // decide …", said some turns ago, after which the session only reported.
  // It is as old as the first turn after the last thing anybody wrote: with the
  // time of the last turn, each one that starts by itself would make it new.
  const at = before.length ? before[before.length - 1].at : end.at;
  const recapped = end.recap ? questionIn({ text: end.recap, at }) : null;
  if (recapped) return { ...recapped, detail: { ...recapped.detail, recap: true } };
  if (state !== 'blocked') return null;
  const lines = end.text.trimEnd().split('\n');
  return {
    kind: 'unsure',
    text: oneLine(lines[lines.length - 1]),
    context: contextAround(end.text, lines.length - 1),
    since: end.at,
    detail: {},
  };
};

/** A background session, as `claude agents --json` lists it. */
export interface BackgroundAgent {
  sessionId: string;
  /** What `claude attach` takes. */
  id: string;
  state: string;
  cwd: string;
  /** What it is called; '' when it has no name. */
  name?: string;
  accountLabel: string;
}

export interface AgentsResult {
  agents: BackgroundAgent[];
  /** Accounts that could not be asked: their background sessions are judged by their transcripts alone. */
  failed: { account: string; error: string }[];
}

/** The background sessions in one `claude agents --json` answer. Throws when it is not one. Pure. */
export const parseAgents = (
  stdout: string,
  accountLabel: string,
): BackgroundAgent[] => {
  const rows: Json = JSON.parse(stdout);
  if (!Array.isArray(rows)) throw new Error('not a list');
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return rows
    .filter((r) => r?.kind === 'background' && str(r.sessionId))
    .map((r) => ({
      sessionId: r.sessionId,
      id: str(r.id),
      state: str(r.state),
      cwd: str(r.cwd),
      ...(str(r.name) ? { name: str(r.name) } : {}),
      accountLabel,
    }));
};

const hasJobs = (dir: string): boolean => {
  try {
    return fs.readdirSync(path.join(dir, 'jobs')).length > 0;
  } catch (e) {
    // Only a folder that is not there says "none"; Claude Code is asked otherwise.
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
};

/**
 * Ask every account that has background jobs, all at the same time: each call
 * takes about half a second. The anchor account runs with CLAUDE_CONFIG_DIR
 * unset, never set to `~/.claude`: Claude Code would then keep its
 * `.claude.json` inside that folder, a new empty one.
 */
export const readBackgroundAgents = async (
  accounts: IdentityAccount[],
): Promise<AgentsResult> => {
  const result: AgentsResult = { agents: [], failed: [] };
  const ask = (account: IdentityAccount): Promise<void> =>
    new Promise((resolve) => {
      const env = childEnv();
      delete env.CLAUDE_CONFIG_DIR;
      if (account.configDirEnv) env.CLAUDE_CONFIG_DIR = account.configDirEnv;
      env.PATH = [
        env.PATH,
        path.join(os.homedir(), '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
      ]
        .filter(Boolean)
        .join(path.delimiter);
      execFile(
        'claude',
        ['agents', '--json'],
        {
          env,
          encoding: 'utf-8',
          timeout: 10_000,
          maxBuffer: 16 * 1024 * 1024,
        },
        (error, stdout) => {
          try {
            if (error) throw error;
            result.agents.push(...parseAgents(stdout, account.label));
          } catch (e) {
            result.failed.push({
              account: account.label,
              error: (e as Error).message.split('\n')[0],
            });
          }
          resolve();
        },
      );
    });
  await Promise.all(accounts.filter((a) => hasJobs(a.dir)).map(ask));
  return result;
};
