/**
 * Reading the conversation out of a transcript: the last N things the user
 * and the assistant actually SAID, for `codev session view`.
 *
 * Record shapes, counted over 150 real transcripts on 2026-11-20:
 *
 * - `type: "user"`, `message.content` is a string (876) or an array of blocks
 *   — `tool_result` (4,439), `text` (90), `image` + `text` (4). A tool result
 *   is the harness answering the model, not the user speaking.
 * - `type: "assistant"`, `message.content` is always an array holding ONE
 *   kind of block: `tool_use` (4,439), `thinking` (3,035) or `text` (1,385).
 * - flags on user records: `isMeta` (270), `isCompactSummary` (11); and
 *   `isSidechain` on both for sub-agent traffic.
 * - a user string may be something the harness wrote on the user's behalf:
 *   `<local-command-stdout>`, `<local-command-caveat>`, `<bash-stdout>`,
 *   `<task-notification>`, or a whole `<system-reminder>`.
 *
 * What each record means is decided in `transcript-record.ts`, shared with the
 * conversation view and the phone page. "Text only" here keeps what the user
 * said (also while a turn ran), slash commands as one line, and the replies;
 * not progress messages, other senders, tool traffic, thinking or images.
 */
import * as fs from 'fs';

import { mayHavePieces, piecesOfRecord, timeOfRecord } from './transcript-record';

export interface TranscriptMessage {
  role: 'user' | 'assistant';
  /** ISO time from the record, '' when it has none. */
  timestamp: string;
  text: string;
  /** On the last message of a finished turn: how long it took, and when it was done. */
  turnEnd?: { durationMs: number; at: string };
}

/** The spoken text of one parsed record, or null when it carries none. Pure. */
export const messageFromRecord = (record: unknown): TranscriptMessage | null => {
  for (const p of piecesOfRecord(record)) {
    if (p.type !== 'command' && (p.type !== 'said' || p.interim)) continue;
    return {
      role: p.type === 'said' ? p.role : 'user',
      timestamp: timeOfRecord(record),
      text: p.text,
    };
  }
  return null;
};

/** One transcript line → a message, or null (malformed lines included). */
export const messageFromLine = (line: string): TranscriptMessage | null => {
  if (!mayHavePieces(line)) return null;
  try {
    return messageFromRecord(JSON.parse(line));
  } catch {
    return null;
  }
};

/**
 * Collects messages from the LAST line back. A turn's end comes first then,
 * and belongs to the reply before it: the newest one, when a turn ended twice
 * with nothing said between, and none when the turn said nothing.
 */
const collector = () => {
  const messages: TranscriptMessage[] = [];
  let ended: TranscriptMessage['turnEnd'];
  const take = (line: string): void => {
    if (!mayHavePieces(line)) return;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    const pieces = piecesOfRecord(record);
    const end = pieces.find((p) => p.type === 'turn-end');
    if (end?.type === 'turn-end') {
      ended ??= { durationMs: end.durationMs, at: timeOfRecord(record) };
      return;
    }
    const m = messageFromRecord(record);
    if (!m) {
      // Work without words: the turn that ended there is not the reply's.
      if (pieces.length) ended = undefined;
      return;
    }
    messages.unshift(ended && m.role === 'assistant' ? { ...m, turnEnd: ended } : m);
    ended = undefined;
  };
  return { messages, take };
};

/** The last `n` messages among `lines`, oldest first. Pure. */
export const lastMessages = (lines: string[], n: number): TranscriptMessage[] => {
  const { messages, take } = collector();
  for (let i = lines.length - 1; i >= 0 && messages.length < n; i--) take(lines[i]);
  return messages;
};

const TAIL_CHUNK = 1024 * 1024;

/**
 * Hand a file's lines to `visit` from the LAST one back, reading the file
 * backwards in chunks, until `visit` returns true or the file is done. A
 * transcript can be hundreds of MB and what is wanted is almost always in
 * its last chunk. Lines are cut on the newline byte, so a multi-byte
 * character split by a chunk boundary is never decoded in halves.
 *
 * `maxBytes` (0: no limit) stops the scan once that many bytes have been
 * read, for callers that run often (a phone polling every few seconds)
 * and must not walk a whole tool-heavy transcript to find a few messages.
 * Returns how it ended: `visit` said stop, the start was reached, or the
 * byte limit was.
 */
export const scanLinesBackward = (
  file: string,
  visit: (line: string) => boolean,
  chunkBytes = TAIL_CHUNK,
  maxBytes = 0,
): 'stopped' | 'start' | 'limit' => {
  const fd = fs.openSync(file, 'r');
  try {
    let end = fs.fstatSync(fd).size;
    let scanned = 0;
    // The tail of a line whose beginning lies before what has been read, as
    // the chunks it spans (in file order). They are joined ONCE, when the
    // line's start is finally found: joining on every chunk would copy a
    // 200 MB line two hundred times.
    let pending: Buffer[] = [];
    const cast = (parts: Buffer[]) => parts as unknown as Uint8Array[];
    while (end > 0) {
      // Never read past the budget: a limit below one chunk still holds.
      const want = maxBytes > 0 ? Math.min(chunkBytes, maxBytes - scanned) : chunkBytes;
      const start = Math.max(0, end - want);
      const chunk = Buffer.alloc(end - start);
      // Casts: this repo's @types/node and TS lib disagree on Buffer vs Uint8Array.
      fs.readSync(fd, chunk as unknown as Uint8Array, 0, chunk.length, start);
      end = start;
      scanned += chunk.length;
      // `pending` never contains a newline, so the first one — if any — is in
      // this chunk. Before it: the rest of a line that began even earlier.
      const nl = start > 0 ? chunk.indexOf(10) : -1;
      if (start > 0 && nl < 0) {
        if (maxBytes > 0 && scanned >= maxBytes) return 'limit';
        pending.unshift(chunk); // still the same line
        continue;
      }
      const whole = Buffer.concat(cast([chunk.subarray(nl + 1), ...pending]));
      pending = start > 0 ? [chunk.subarray(0, nl)] : [];
      const lines = whole.toString('utf-8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        if (visit(lines[i])) return 'stopped';
      }
      if (maxBytes > 0 && scanned >= maxBytes && end > 0) return 'limit';
    }
    return 'start';
  } finally {
    fs.closeSync(fd);
  }
};

/**
 * The last `n` messages of a transcript, oldest first. With `maxBytes`, only
 * that much of the file's end is read (see `scanLinesBackward`).
 */
export const readLastMessages = (
  file: string,
  n: number,
  chunkBytes = TAIL_CHUNK,
  maxBytes = 0,
): TranscriptMessage[] => {
  const { messages, take } = collector();
  if (n <= 0) return messages;
  scanLinesBackward(
    file,
    (line) => {
      take(line);
      return messages.length >= n;
    },
    chunkBytes,
    maxBytes,
  );
  return messages;
};

/** `key` of a transcript's first record that has it; '' when none does in the first `maxBytes`. */
const readFirst = (file: string, key: 'cwd' | 'entrypoint', maxBytes = 1024 * 1024): string => {
  let head: string;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(maxBytes);
      const n = fs.readSync(fd, buf as unknown as Uint8Array, 0, maxBytes, 0);
      head = buf.toString('utf-8', 0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
  for (const line of head.split('\n')) {
    if (!line.includes(`"${key}"`)) continue;
    try {
      const value = JSON.parse(line)?.[key];
      if (typeof value === 'string' && value) return value;
    } catch {
      // the line the read ended in
    }
  }
  return '';
};

/** The folder a transcript's session started in, for a session history does not have. */
export const readStartCwd = (file: string): string => readFirst(file, 'cwd');

/** What started a transcript's session: `cli` (a terminal), `sdk-cli` (`claude -p`), …; '' when it does not say. */
export const readStartEntrypoint = (file: string): string => readFirst(file, 'entrypoint');

/** A line's own top-level `timestamp` in epoch ms, or 0. Pure. */
export const timestampOfLine = (line: string): number => {
  // Cheap reject first: lines without the key are most bookkeeping records.
  if (!line.includes('"timestamp"')) return 0;
  try {
    const r = JSON.parse(line);
    // Top level only: a tool result can quote another record's timestamp.
    const t =
      r && typeof r === 'object' && typeof r.timestamp === 'string'
        ? Date.parse(r.timestamp)
        : NaN;
    return Number.isFinite(t) ? t : 0;
  } catch {
    return 0;
  }
};

/**
 * When the session last DID something: the timestamp of the transcript's last
 * record that carries one, in epoch ms; 0 when none does or the file cannot
 * be read.
 *
 * Not the last line: a transcript usually ends in bookkeeping records with no
 * timestamp — the last line of 21 of 40 real transcripts on 2026-11-21 was a
 * `cost-state`, `bridge-session` or `artifact-comment-monitor` record, and
 * `custom-title` / `agent-name` records sit there too. Every user,
 * assistant and system record has one, so the scan stops within a few lines.
 */
export const readLastActivity = (
  file: string,
  chunkBytes = TAIL_CHUNK,
): number => {
  let found = 0;
  try {
    scanLinesBackward(
      file,
      (line) => {
        found = timestampOfLine(line);
        return found > 0;
      },
      chunkBytes,
    );
  } catch {
    return 0;
  }
  return found;
};

/**
 * What the end of a transcript says about the last turn, for reply delivery
 * (session-reply.ts `isIdleBacked`): the `stop_reason` of the last assistant
 * record and the time of the last user or assistant record. Null when no
 * assistant record is found in the last `maxBytes`, or the file cannot be
 * read — the caller then treats an `idle` status as unconfirmed.
 */
export const readTurnEvidence = (
  file: string,
  maxBytes = 4 * 1024 * 1024,
  chunkBytes = TAIL_CHUNK,
): { lastAssistantStop: string | null; lastConversationMs: number } | null => {
  let lastConversationMs = 0;
  let lastAssistantStop: string | null | undefined;
  try {
    scanLinesBackward(
      file,
      (line) => {
        if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) return false;
        let r: any;
        try {
          r = JSON.parse(line);
        } catch {
          return false;
        }
        if (!r || (r.type !== 'assistant' && r.type !== 'user')) return false;
        if (!lastConversationMs) {
          const t = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
          if (Number.isFinite(t)) lastConversationMs = t;
        }
        if (r.type !== 'assistant') return false;
        const stop = r.message?.stop_reason;
        lastAssistantStop = typeof stop === 'string' ? stop : null;
        return true;
      },
      chunkBytes,
      maxBytes,
    );
  } catch {
    return null;
  }
  if (lastAssistantStop === undefined) return null;
  return { lastAssistantStop, lastConversationMs };
};
