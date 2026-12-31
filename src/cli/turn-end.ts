/**
 * How a session's transcript ends: what `codev session waiting` needs to know
 * about its last turn. Read from the last line back, so only the end of the
 * file is read.
 *
 * Record shapes, counted over 260 real transcripts on 2026-12-23: a turn ends
 * in an assistant record with a `text` block and `stop_reason` `end_turn`
 * (216 of 260 files ended so) or in one Claude Code wrote itself for an API
 * error (`isApiErrorMessage`, 9). Every prompt that starts a turn says where
 * it came from (`turnOrigin`: human, peer, scheduled, task_notification, …),
 * a message from another session included, although that one is `isMeta`.
 */
import { scanLinesBackward } from './session-transcript';
import { piecesOfRecord } from './transcript-record';

export type TurnEnd = {
  /** What ran the turn: `cli` (a terminal), `sdk-cli` (`claude -p`), …; '' when not said. */
  entrypoint: string;
  /** The recap Claude Code wrote after this turn, while nobody was there. */
  recap?: string;
} & End;

type End =
  /** The assistant finished its turn with this text. */
  | { kind: 'text'; text: string; at: number }
  /** Claude Code ended the turn with an API error; `limit` = a usage limit. */
  | { kind: 'error'; text: string; at: number; limit: boolean }
  /** A tool call without a result: running, or waiting at a prompt. */
  | { kind: 'tool'; name: string; input: unknown; at: number }
  /**
   * Nothing is asked: a prompt came after the last answer, the turn was
   * interrupted or is still going, or the conversation was compacted.
   * `unanswered`: it ends in something the model had to go on with, a prompt
   * or the results of its calls: the turn runs, or it was cut off.
   */
  | { kind: 'open'; at: number; unanswered?: true };

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

const msOf = (r: Json): number => {
  const t = typeof r?.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** What Claude Code writes as a user record for a command typed in the session (`/effort`, `!ls`) or its output. */
const LOCAL_COMMAND = /^\s*<(local-command-|command-name>|bash-)/;

/** The text outside `<system-reminder>…</system-reminder>`, in one pass over it. */
const withoutReminders = (text: string): string => {
  const close = '</system-reminder>';
  let out = '';
  let from = 0;
  for (;;) {
    const start = text.indexOf('<system-reminder>', from);
    const end = start < 0 ? -1 : text.indexOf(close, start);
    if (end < 0) return out + text.slice(from);
    out += text.slice(from, start);
    from = end + close.length;
  }
};

/**
 * A user record that starts a turn, or ends the wait in another way. A
 * command such as `/model` typed after a question does not answer it, and
 * neither does a reminder Claude Code adds by itself.
 */
const endsTheWait = (r: Json, parts: Json[]): boolean => {
  if (r.isCompactSummary || r.turnOrigin || r.promptSource) return true;
  if (r.isMeta) return false;
  const text =
    typeof r.message?.content === 'string'
      ? r.message.content
      : parts
          .map((x) => (typeof x?.text === 'string' ? x.text : ''))
          .join('\n');
  // Only a reminder, marked `isMeta` or not, answers nothing; typed text after one does.
  const own = withoutReminders(text);
  if (text.trim() && !own.trim()) return false;
  return !LOCAL_COMMAND.test(own);
};

const toolOf = (call: Json, r: Json): End => ({
  kind: 'tool',
  name: String(call.name ?? ''),
  input: call.input,
  at: msOf(r),
});

const recapIn = (line: string): string => {
  try {
    const p = piecesOfRecord(JSON.parse(line)).find((x) => x.type === 'recap');
    return p?.type === 'recap' ? p.text : '';
  } catch {
    return '';
  }
};

/**
 * The rule as a visitor for lines handed over from the LAST one back; `visit`
 * returns true once the answer is known. Pure.
 */
export const createTurnEndVisitor = () => {
  let answer: End | null = null;
  let entrypoint = '';
  /** The final message's text blocks, one record each, newest first. */
  const texts: string[] = [];
  let messageId: unknown;
  let at = 0;
  /**
   * The calls of the last message that have a result, when the transcript ends
   * in results: calls made at once finish one by one, and the one without a
   * result may be waiting at a prompt.
   */
  const finished = new Set<unknown>();
  let resultsAt = 0;
  let batchId: unknown;
  let recap = '';
  /** Read back, `turn_duration` comes before the records of the turn it ends. */
  let turnOver = false;

  const done = (end: End): true => {
    answer = end;
    return true;
  };

  const resultsOnly = (): End => ({ kind: 'open', at: resultsAt, ...(turnOver ? {} : { unanswered: true as const }) });

  const visit = (line: string): boolean => {
    // Read back, the newest comes first; the search ends before it gets to one of an earlier turn.
    if (!recap && line.includes('"away_summary"')) recap = recapIn(line);
    if (line.includes('"turn_duration"') && line.includes('"type":"system"')) turnOver = true;
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"'))
      return false;
    let r: Json;
    try {
      r = JSON.parse(line);
    } catch {
      return false;
    }
    if (!r || r.isSidechain || (r.type !== 'user' && r.type !== 'assistant'))
      return false;
    if (texts.length === 0)
      entrypoint = typeof r.entrypoint === 'string' ? r.entrypoint : '';
    const content = r.message?.content;
    const parts: Json[] = Array.isArray(content) ? content : [];
    // The final message is known; collect the rest of it.
    if (texts.length > 0) {
      if (r.type !== 'assistant' || r.message?.id !== messageId) return true;
      const more = parts.filter((x) => x?.type === 'text').map((x) => x.text);
      if (more.length) texts.push(more.join('\n'));
      return false;
    }
    const results = parts.filter((x) => x?.type === 'tool_result');
    if (r.type === 'user' && results.length > 0) {
      resultsAt ||= msOf(r);
      for (const x of results) finished.add(x.tool_use_id);
      return false;
    }
    if (finished.size > 0) {
      const id = r.type === 'assistant' ? r.message?.id : undefined;
      const calls = parts.filter((x) => x?.type === 'tool_use');
      if (id === undefined || (batchId !== undefined && id !== batchId))
        return done(resultsOnly());
      batchId = id;
      const pending = calls.find((x) => !finished.has(x.id));
      return pending ? done(toolOf(pending, r)) : false;
    }
    if (r.type === 'user') {
      if (!endsTheWait(r, parts)) return false;
      const asksForMore = !turnOver && piecesOfRecord(r).some((p) => p.type === 'said' || p.type === 'from');
      return done({ kind: 'open', at: msOf(r), ...(asksForMore ? { unanswered: true as const } : {}) });
    }
    const text = parts
      .filter((x) => x?.type === 'text' && typeof x.text === 'string')
      .map((x) => x.text)
      .join('\n');
    if (r.isApiErrorMessage) {
      return done({
        kind: 'error',
        text,
        at: msOf(r),
        limit: r.error === 'rate_limit',
      });
    }
    const tool = parts.find((x) => x?.type === 'tool_use');
    if (tool) {
      return done(toolOf(tool, r));
    }
    // Written by Claude Code, not said by the model ("No response requested.").
    if (r.message?.model === '<synthetic>') return false;
    if (!text.trim()) return false; // thinking
    messageId = r.message?.id;
    at = msOf(r);
    texts.push(text);
    return messageId === undefined;
  };

  return {
    visit,
    result: (): TurnEnd | null => {
      const end: End | null =
        answer ??
        (finished.size ? resultsOnly() : null) ??
        (texts.length
          ? { kind: 'text', text: [...texts].reverse().join('\n\n'), at }
          : null);
      return end && { entrypoint, ...(recap ? { recap } : {}), ...end };
    },
  };
};

/**
 * How the transcript ends, from at most its last `maxBytes`; null when that
 * part holds no turn or the file cannot be read.
 */
export const readTurnEnd = (
  file: string,
  maxBytes = 8 * 1024 * 1024,
  chunkBytes = 256 * 1024,
): TurnEnd | null => {
  const v = createTurnEndVisitor();
  try {
    scanLinesBackward(file, v.visit, chunkBytes, maxBytes);
  } catch {
    return null;
  }
  return v.result();
};

/**
 * What started a turn that nobody started: a background task's notification,
 * a scheduled wake-up, a plugin, Claude Code itself. A message from another
 * session is not one of them: it may be the answer.
 */
const AUTOMATIC = new Set(['task_notification', 'task-notification', 'scheduled', 'system', 'plugin', 'auto_continuation', 'auto-continuation']);

const originOf = (r: Json): string => (typeof r.origin === 'string' ? r.origin : r.origin?.kind);

/** Another session wrote it, however Claude Code files it (as meta, with a system prompt source). */
const fromPeer = (r: Json): boolean => originOf(r) === 'peer' || r.turnOrigin === 'peer';

const startedByItself = (r: Json): boolean => {
  const kind = originOf(r);
  if (fromPeer(r)) return false;
  if (kind === 'human' || r.turnOrigin === 'human' || r.isCompactSummary) return false;
  return AUTOMATIC.has(kind) || AUTOMATIC.has(r.turnOrigin) || r.commandMode === 'task-notification' || r.promptSource === 'system';
};

/** Tools a person answers: their result is something the person said. */
const ANSWERED_BY_HAND = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** How a turn before the last one ended. */
export interface EarlierText {
  text: string;
  at: number;
  /** Another session wrote after it (`sinceUser` only): that may have been the answer. */
  peerSince?: true;
}

/**
 * The closing texts of the turns before the last one, newest first, back to
 * the last thing a person (or another session) wrote: a question in one of
 * them was not answered, only covered by turns that started by themselves.
 * Lines are handed over from the last one back; `visit` returns true when
 * there is no more to find.
 *
 * `sinceUser`: the last turn's text too, and back to what the USER wrote; a
 * message from another session only marks what was said before it, and a
 * compaction is passed over: long automatic work is what gets compacted. Pure.
 */
export const createEarlierTextsVisitor = (sinceUser = false) => {
  const found: EarlierText[] = [];
  /** Ends seen so far; the first is the last turn's own. */
  let ends = 0;
  let open: { id: unknown; texts: string[]; at: number } | null = null;
  let peer = false;
  /** Calls that went through; read back, a result comes before its call. */
  const through = new Set<unknown>();
  const close = (): void => {
    if (!open) return;
    if (sinceUser || ends > 1) {
      found.push({ text: [...open.texts].reverse().join('\n\n'), at: open.at, ...(peer ? { peerSince: true } : {}) });
    }
    open = null;
  };
  const onlyMarks = (r: Json): boolean => {
    if (!sinceUser || !fromPeer(r)) return false;
    peer = true;
    return true;
  };
  const visit = (line: string): boolean => {
    const queued = line.includes('"queued_command"');
    if (!queued && !line.includes('"type":"user"') && !line.includes('"type":"assistant"')) return false;
    let r: Json;
    try {
      r = JSON.parse(line);
    } catch {
      return false;
    }
    if (!r || r.isSidechain) return false;
    if (r.type === 'attachment') {
      // Typed while a turn ran: the person has been there since.
      const a = r.attachment;
      if (a?.type !== 'queued_command' || startedByItself(a)) return false;
      close();
      return !onlyMarks(a);
    }
    const content = r.message?.content;
    const parts: Json[] = Array.isArray(content) ? content : [];
    if (r.type === 'user') {
      const results = parts.filter((x) => x?.type === 'tool_result');
      for (const x of results) if (!x.is_error) through.add(x.tool_use_id);
      if (results.length > 0 || !(fromPeer(r) || endsTheWait(r, parts))) return false;
      close();
      if (sinceUser && r.isCompactSummary) return false;
      return !startedByItself(r) && !onlyMarks(r);
    }
    if (r.type !== 'assistant') return false;
    if (parts.some((x) => x?.type === 'tool_use' && ANSWERED_BY_HAND.has(x.name) && through.has(x.id))) {
      close();
      return true;
    }
    const text = parts
      .filter((x) => x?.type === 'text' && typeof x.text === 'string')
      .map((x) => x.text)
      .join('\n');
    if (open && r.message?.id !== open.id) close();
    if (open) {
      if (text) open.texts.push(text);
      return false;
    }
    if (r.message?.stop_reason !== 'end_turn' || r.message?.model === '<synthetic>' || !text.trim()) return false;
    ends++;
    open = { id: r.message?.id, texts: [text], at: msOf(r) };
    return false;
  };
  return {
    visit,
    result: (): EarlierText[] => {
      close();
      return found;
    },
  };
};

/** `createEarlierTextsVisitor` over the end of a transcript; [] when it cannot be read. */
export const readEarlierTexts = (file: string, maxBytes = 8 * 1024 * 1024): EarlierText[] => {
  const v = createEarlierTextsVisitor();
  try {
    scanLinesBackward(file, v.visit, 256 * 1024, maxBytes);
  } catch {
    return [];
  }
  return v.result();
};
