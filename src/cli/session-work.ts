/**
 * The work INSIDE a session: the agents and commands it runs in the
 * background, read from what Claude Code writes into the session's transcript
 * anyway (docs/session-work-design.md). Nothing is asked of the agents.
 *
 * Record shapes, counted over 1,123 transcripts of 14 days on 2027-01-02
 * (Claude Code 2.1.35x):
 *
 * - **A start** is the result of a call: `toolUseResult.status:
 *   "async_launched"` with `agentId` and `description` for an agent,
 *   `backgroundTaskId` for a command. A command that ran too long and was
 *   moved to the background has that too; its description stands in the call.
 * - **A new run** of an agent that had stopped is a SendMessage whose result
 *   has `resumedAgentId`.
 * - **An end** is a `<task-notification>` with the task's id and a status. It
 *   is written two or three times, each time with the same text: when it comes
 *   (`queue-operation`) and when the session reads it (an `attachment`, or a
 *   `user` record), which can be after a newer notice, or after the same agent
 *   was sent on again. So a copy changes nothing, and an end counts for the
 *   run it names, or for the one that had begun by its time.
 * - The notices for the commands of an AGENT pass through the same queue, and
 *   the session never reads them: they are not its work.
 * - **A stopped command** has no such notice: only the result of `TaskStop`.
 * - An agent that `is waiting on its own background work` has the status
 *   `completed` all the same. It is not done.
 *
 * Of 1,314 agents and 2,670 commands all but 17 had an end that could be read;
 * those 17 were open when their session's process ended.
 *
 * Pure: no fs. `session-work-service.ts` reads the files.
 */
import { createHash } from 'crypto';

import { Named, namedIn } from './handed-over';
import { piecesOfRecord, tagged, timeOfRecord } from './transcript-record';

export type WorkState =
  | 'running'
  /** An agent that stopped to wait for something it started itself. */
  | 'waiting'
  | 'finished'
  | 'failed'
  | 'stopped'
  /** The process of the session ended first: nobody wrote how this ended. */
  | 'unknown';

export interface WorkItem {
  id: string;
  kind: 'agent' | 'command';
  /** Its description, '' when only its id is known. */
  what: string;
  state: WorkState;
  /** When its last run began, epoch ms; null when that was not read. */
  startedAt: number | null;
  /** When it ended; null while it runs, and when unknown. */
  endedAt: number | null;
  /** Why it failed or who stopped it, as far as Claude Code says. */
  why: string;
}

interface Task extends WorkItem {
  /** The calls that started its runs, oldest first. */
  runs: string[];
  /** The session it was started in, when its output file says so: a forked session begins with a copy of another one's records. */
  owner: string | null;
  /** Where a command writes its output. */
  output: string | null;
  /** The notices that were counted. */
  seen: Set<string>;
}

export type WorkEvent =
  /** A Bash call, whose result may say that it went to the background. */
  | { type: 'call'; use: string; what: string }
  | { type: 'start'; kind: 'agent' | 'command'; id: string; use: string; what: string; at: number; output: string | null }
  | { type: 'again'; id: string; use: string; at: number }
  | { type: 'stop'; id: string; what: string; at: number }
  | {
      type: 'end';
      ids: string[];
      use: string;
      at: number;
      state: 'waiting' | 'finished' | 'failed' | 'stopped';
      why: string;
      /** What the notice is about, in its words; null when it does not say. */
      about: { kind: 'agent' | 'command'; what: string } | null;
      /** The session has read it, so it is about its own work. */
      isRead: boolean;
      /** Tells its copies from another notice. */
      mark: string;
    }
  /** A pull request this session made: a link to it is a result, a link to another one is not. */
  | { type: 'made'; url: string }
  /** What a reply to the person names. */
  | { type: 'named'; at: number; named: Named[] };

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const oneLine = (text: string, max = 160): string => {
  const points = Array.from(text.replace(/\s+/g, ' ').trim());
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : points.join('');
};

/** Claude Code escapes the texts it puts between tags. */
const unescaped = (text: string): string =>
  text.replace(/&(lt|gt|quot|#39|amp);/g, (_, n: string) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[n] ?? '');

const NEEDLES = ['"async_launched"', '"backgroundTaskId"', '"resumedAgentId"', '"task_type"', '<task-notification>', '"gitOperation"'].map((s) => Buffer.from(s));
const ASSISTANT = Buffer.from('"type":"assistant"');
const SAYS = [Buffer.from('"type":"text"'), Buffer.from('"name":"Bash"')];

/** Whether a raw line can hold an event, before paying for its parse. */
export const mayHoldWork = (line: Buffer): boolean => {
  const has = (needle: Buffer) => line.includes(needle);
  return NEEDLES.some(has) || (has(ASSISTANT) && SAYS.some(has));
};

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((b: Json) => (b?.type === 'text' ? str(b.text) : '')).join('\n')
      : '';

const WHAT = /^(Agent|Background command) "([\s\S]*)" (?:finished|completed|failed|was stopped|is waiting|stopped at|didn't)/;

/** Why, from the words behind the description, which is in quotes. */
const reasonOf = (summary: string): string => {
  const exit = /" failed with exit code (\d+)\s*$/.exec(summary);
  if (exit) return `exit code ${exit[1]}`;
  if (/" was stopped because the system is running low on memory\s*$/.test(summary)) return 'memory was low';
  if (/" was stopped by Claude\s*$/.test(summary)) return 'by Claude';
  if (/" was stopped by the user\b/.test(summary)) return 'by you';
  if (/ before the previous session ended\b/.test(summary)) return 'the session ended first';
  const limit = /" stopped at its (\d+)-turn limit\b/.exec(summary);
  if (limit) return `at its limit of ${limit[1]} turns`;
  const failed = /" failed: (?:Agent terminated early due to an API error: )?([\s\S]+)$/.exec(summary);
  return failed ? oneLine(failed[1]) : '';
};

const endOf = (text: string, at: number, isRead: boolean): WorkEvent[] => {
  const status = tagged(text, 'status');
  // Without a status it is a word on the way, not an end.
  if (!status) return [];
  const summary = unescaped(tagged(text, 'summary') ?? '');
  const id = tagged(text, 'task-id');
  if (!id) return [];
  // One notice for several commands has the id of the first and names all: "Task ids: b1, b2."
  const ids = [...new Set([id, ...(/\bTask ids: ([\w, ]+)/.exec(summary)?.[1].split(/[ ,]+/).filter(Boolean) ?? [])])];
  const said = WHAT.exec(summary);
  const state =
    status === 'completed'
      ? /" is waiting on its own background work\s*$/.test(summary)
        ? 'waiting'
        : 'finished'
      : status === 'failed'
        ? 'failed'
        : 'stopped';
  return [
    {
      type: 'end',
      ids,
      use: tagged(text, 'tool-use-id') ?? '',
      at,
      state,
      why: reasonOf(summary),
      about: said && { kind: said[1] === 'Agent' ? 'agent' : 'command', what: oneLine(said[2]) },
      isRead,
      mark: createHash('sha1').update(text.trim()).digest('hex'),
    },
  ];
};

/** The notice a record brings, '' when it brings none. The person's own words are never one. */
const noticeOf = (r: Json): string => {
  let text = '';
  if (r.type === 'queue-operation') text = r.operation === 'enqueue' ? str(r.content) : '';
  else if (r.type === 'attachment') text = r.attachment?.type === 'queued_command' && r.attachment.origin?.kind !== 'human' ? textOf(r.attachment.prompt) : '';
  else if (r.type === 'user' && r.origin?.kind !== 'human') text = textOf(r.message?.content);
  return /^\s*<task-notification>/.test(text) ? text : '';
};

/** What one parsed record says about the session's work. Pure. */
export const workEvents = (record: unknown): WorkEvent[] => {
  const r = record as Json;
  if (!r || typeof r !== 'object' || r.isSidechain) return [];
  const at = Date.parse(timeOfRecord(r)) || 0;
  const notice = noticeOf(r);
  if (notice) return endOf(notice, at, r.type !== 'queue-operation');

  if (r.type === 'assistant') {
    const out: WorkEvent[] = [];
    // What is said between two tool calls is not the reply: it names temporary files.
    const isReply = r.message?.stop_reason === 'end_turn' && !r.isApiErrorMessage;
    for (const p of piecesOfRecord(r)) {
      if (p.type === 'said' && !p.interim && isReply) {
        const named = namedIn(p.text);
        if (named.length) out.push({ type: 'named', at, named });
      } else if (p.type === 'tool' && p.name === 'Bash') {
        const input = p.input as Json;
        out.push({ type: 'call', use: p.id, what: oneLine(str(input?.description) || str(input?.command)) });
      }
    }
    return out;
  }

  const u = r.toolUseResult;
  if (r.type !== 'user' || !u || typeof u !== 'object') return [];
  const result = Array.isArray(r.message?.content) ? r.message.content.find((b: Json) => b?.type === 'tool_result') : null;
  const use = str(result?.tool_use_id);
  const out: WorkEvent[] = [];
  const made = u.gitOperation?.pr;
  if (made?.action === 'created' && str(made.url)) out.push({ type: 'made', url: made.url });
  if (u.status === 'async_launched' && str(u.agentId)) {
    out.push({ type: 'start', kind: 'agent', id: u.agentId, use, what: oneLine(str(u.description)), at, output: str(u.outputFile) || null });
  } else if (str(u.backgroundTaskId)) {
    out.push({ type: 'start', kind: 'command', id: u.backgroundTaskId, use, what: '', at, output: str(u.backgroundOutputPath) || null });
  } else if (str(u.resumedAgentId)) {
    out.push({ type: 'again', id: u.resumedAgentId, use, at });
  } else if (str(u.task_id) && str(u.task_type) && result?.is_error !== true) {
    out.push({ type: 'stop', id: u.task_id, what: oneLine(str(u.command)), at });
  }
  return out;
};

export interface WorkLog {
  tasks: Map<string, Task>;
  /** Descriptions of the last Bash calls, by the call's id. */
  calls: Map<string, string>;
  made: Set<string>;
  /** What the replies named, newest mention last. */
  named: Map<string, Named & { at: number }>;
}

export const emptyLog = (): WorkLog => ({ tasks: new Map(), calls: new Map(), made: new Set(), named: new Map() });

/** Calls that run beside each other are at most a few dozen. */
const MAX_CALLS = 200;

/** `…/<session id>/tasks/<task id>.output` */
const ownerOf = (output: string | null): string | null => /\/([0-9a-f-]{36})\/tasks\/[^/]+$/.exec(output ?? '')?.[1] ?? null;

const unheard = (id: string, kind: 'agent' | 'command'): Task => ({
  id, kind, what: '', state: 'running', startedAt: null, endedAt: null, why: '', runs: [], owner: null, output: null, seen: new Set(),
});

/** One more event, in the order of the file. Changes `log`. */
export const addWorkEvent = (log: WorkLog, e: WorkEvent): void => {
  switch (e.type) {
    case 'call':
      log.calls.set(e.use, e.what);
      if (log.calls.size > MAX_CALLS) log.calls.delete(log.calls.keys().next().value as string);
      return;
    case 'made':
      log.made.add(e.url);
      return;
    case 'named':
      for (const n of e.named) {
        // Named again: it moves up, and the newer words about it count.
        const had = log.named.get(n.target);
        log.named.delete(n.target);
        log.named.set(n.target, { ...n, about: n.about || had?.about || '', at: e.at });
      }
      return;
    case 'start':
      log.tasks.set(e.id, {
        ...unheard(e.id, e.kind),
        what: e.what || log.calls.get(e.use) || '',
        startedAt: e.at,
        runs: [e.use],
        owner: ownerOf(e.output),
        output: e.output,
      });
      log.calls.delete(e.use);
      return;
    case 'again': {
      const t = log.tasks.get(e.id) ?? unheard(e.id, 'agent');
      log.tasks.set(e.id, { ...t, state: 'running', startedAt: e.at, endedAt: null, why: '', runs: [...t.runs, e.use] });
      return;
    }
    case 'stop': {
      const t = log.tasks.get(e.id);
      if (t) Object.assign(t, { state: 'stopped', endedAt: e.at, why: 'by Claude', what: t.what || e.what });
      return;
    }
    case 'end':
      for (const id of e.ids) {
        const t = log.tasks.get(id) ?? (e.isRead && e.about ? unheard(id, e.about.kind) : null);
        if (!t || t.seen.has(e.mark)) continue;
        log.tasks.set(id, t);
        t.seen.add(e.mark);
        // Of an earlier run, read only now: this one goes on.
        const run = t.runs.indexOf(e.use);
        if (run >= 0 && run < t.runs.length - 1) continue;
        if (e.at < Math.max(t.startedAt ?? 0, t.endedAt ?? 0)) continue;
        // Stopped by a call, which its notice only confirms: when it ended stays.
        if (t.state === 'stopped' && e.state === 'stopped') continue;
        Object.assign(t, { state: e.state, endedAt: e.at, why: e.why, what: t.what || e.about?.what || '' });
      }
  }
};

/** Forgets what ended, or was named, before `since`. Changes `log`. */
export const forgetBefore = (log: WorkLog, since: number): void => {
  for (const [id, t] of log.tasks) if (t.endedAt !== null && t.state !== 'waiting' && t.endedAt < since) log.tasks.delete(id);
  for (const [target, n] of log.named) if (n.at < since) log.named.delete(target);
};

const isOpen = (t: WorkItem): boolean => t.state === 'running' || t.state === 'waiting';

/**
 * The tasks to show: what runs, the longest first, then what ended, the
 * newest first. `aliveSince` is when the oldest process of the session that
 * runs now began, null when none does: what was started before it has nobody
 * left who could say how it ended. Pure.
 */
export const workItems = (log: WorkLog, sessionId: string, aliveSince: number | null): Task[] => {
  const out: Task[] = [];
  for (const t of log.tasks.values()) {
    if (!isOpen(t)) out.push(t);
    // Copied from another session's transcript, where its end will be written.
    else if (t.owner !== null && t.owner !== sessionId) continue;
    else if (aliveSince === null || (t.startedAt !== null && t.startedAt < aliveSince)) out.push({ ...t, state: 'unknown', endedAt: null, why: '' });
    else out.push(t);
  }
  const ended = (t: Task): number => t.endedAt ?? t.startedAt ?? 0;
  const open = out.filter(isOpen).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  return [...open, ...out.filter((t) => !isOpen(t)).sort((a, b) => ended(b) - ended(a))];
};

/** What the replies named as results: the newest reply first, and each in its own order. Pure. */
export const handedOver = (log: WorkLog): (Named & { at: number })[] =>
  [...log.named.values()].filter((n) => n.kind !== 'pull' || log.made.has(n.target)).sort((a, b) => b.at - a.at);
