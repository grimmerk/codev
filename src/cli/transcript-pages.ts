/**
 * A session's transcript as pages of conversation, for the Sessions tab's
 * conversation view (⌘O). Main process only: the renderer never sees the
 * JSONL, it gets these pages over IPC.
 *
 * Three rules shape everything here:
 *
 * 1. **Read from the end, a page at a time.** Transcripts reach 100 MB; the
 *    view wants the last screenful first. `readTranscriptPage` scans
 *    backwards from a byte offset and stops after enough items (or enough
 *    bytes), and returns the offset where it stopped — the next "load
 *    earlier" ends there. Nothing ever reads the whole file.
 * 2. **Only complete lines.** A live session's last line can be half
 *    written. Every read stops at the last newline; the tail poll
 *    (`readTranscriptTail`) picks the line up once it is finished.
 * 3. **A huge line is never parsed.** One record can be tens of MB (a large
 *    tool result, an image). A line longer than `MAX_PARSE_BYTES` is not
 *    held in memory whole: the scanners keep its first `HEAD_BYTES` and its
 *    length, and the view shows a placeholder.
 *
 * What a record means is decided by `piecesOfRecord` in
 * `cli/transcript-record.ts`, the one classifier every reader uses; this
 * module only turns its pieces into items and cuts what is long.
 */
import * as fs from 'fs';
import * as path from 'path';

import { asksModel, compactedTo, EngineNews, engineOf } from './reply-engine';
import { AskedQuestion, FileChange, mayHavePieces, piecesOfRecord, timeOfRecord } from './transcript-record';

export type TranscriptItem =
  | {
      kind: 'user' | 'assistant';
      /** `<line offset>:<n>` — unique and stable across reads. */
      id: string;
      timestamp: string;
      text: string;
      /** The user typed it while a turn was running. */
      midTurn?: true;
      /** A progress message between tool calls, not the reply. */
      interim?: true;
    }
  | {
      kind: 'tool';
      id: string;
      timestamp: string;
      name: string;
      /** One line: the command, the file path, the pattern… */
      summary: string;
      /** The input as pretty JSON, cut at `MAX_DETAIL_CHARS`. */
      input: string;
      toolUseId: string;
    }
  | {
      /** AskUserQuestion. Its answer, when there is one, is in its result. */
      kind: 'question';
      id: string;
      timestamp: string;
      questions: AskedQuestion[];
      toolUseId: string;
    }
  | {
      /** A slash command, or its output. */
      kind: 'command' | 'command-output';
      id: string;
      timestamp: string;
      text: string;
    }
  | {
      /** A turn finished; `timestamp` is when. */
      kind: 'turn';
      id: string;
      timestamp: string;
      durationMs: number;
    }
  | {
      /** One grey line: a compaction, an oversized record, a message that is not the user's. */
      kind: 'note';
      id: string;
      timestamp: string;
      text: string;
      /** Who sent it, or what it is ("Recap"). */
      label?: string;
      /** The whole message, when `text` is only its first line. */
      detail?: string;
    };

export interface ToolResultInfo {
  text: string;
  isError: boolean;
  /** AskUserQuestion: the answer by question text. */
  answers?: Record<string, string>;
  /** AskUserQuestion: what the user added to an answer, by question text. */
  notes?: Record<string, string>;
  /** Edit / Write: the change, its patch cut like `text`. */
  change?: FileChange;
}

export interface TranscriptPage extends EngineNews {
  /** Oldest first. */
  items: TranscriptItem[];
  /** Tool results by `tool_use_id`. A result can arrive in a later read than its call. */
  results: Record<string, ToolResultInfo>;
  /** Byte offset of the oldest line read; the next earlier page ends here. */
  start: number;
  /** Byte offset just past the last complete line read; the tail poll starts here. */
  end: number;
  /** Nothing earlier is left. */
  atStart: boolean;
}

export interface TranscriptTail extends EngineNews {
  items: TranscriptItem[];
  results: Record<string, ToolResultInfo>;
  /** The new `end`. */
  end: number;
  /** The file is now shorter than `after`: it was replaced; reload from the end. */
  reset: boolean;
  /** More than `maxGap` was appended: nothing was read; ask for the last page. */
  gap?: true;
}

/** Longer lines are not parsed (see rule 3). */
export const MAX_PARSE_BYTES = 4 * 1024 * 1024;
/** How much of an oversized line is kept, to tell what it was. */
export const HEAD_BYTES = 64 * 1024;
/** Tool inputs and results are cut here before they cross IPC. */
export const MAX_DETAIL_CHARS = 4000;
const CHUNK = 1024 * 1024;

const cut = (s: string, max = MAX_DETAIL_CHARS): string =>
  s.length > max ? `${s.slice(0, max)}\n… (${s.length - max} more characters)` : s;

/** Keys are cut like the questions they belong to, so that they still meet. */
const cutAll = (byQuestion: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(byQuestion).map(([q, a]) => [cut(q), cut(a)]));

const cutQuestion = (q: AskedQuestion): AskedQuestion => ({
  ...q,
  header: cut(q.header),
  question: cut(q.question),
  options: q.options.map((o) => ({ label: cut(o.label), description: cut(o.description) })),
});

const firstLine = (s: string, max = 160): string => {
  const line = s.split('\n').find((l) => l.trim()) ?? '';
  const t = line.trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * One line saying what a tool call did — the field a person would look for
 * first. Pure.
 */
export const toolSummary = (name: string, input: unknown): string => {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const str = (k: string): string => (typeof o[k] === 'string' ? (o[k] as string) : '');
  switch (name) {
    case 'Bash':
      return firstLine(str('command'));
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return str('file_path');
    case 'NotebookEdit':
      return str('notebook_path');
    case 'Grep':
      return [str('pattern'), str('path')].filter(Boolean).join('  in ');
    case 'Glob':
      return str('pattern');
    case 'WebFetch':
      return str('url');
    case 'WebSearch':
      return str('query');
    case 'Agent':
    case 'Task':
      return firstLine(str('description') || str('prompt'));
    case 'Skill':
      return str('skill');
    case 'TodoWrite':
      return Array.isArray(o.todos) ? `${o.todos.length} todos` : '';
    default: {
      // Anything else (MCP tools, new tools): its first short string field.
      for (const v of Object.values(o)) {
        if (typeof v === 'string' && v.trim()) return firstLine(v);
      }
      return '';
    }
  }
};

/** The text of a tool_result block's `content` (a string or text blocks). */
const resultText = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) =>
      b && typeof b === 'object' && (b as any).type === 'text' && typeof (b as any).text === 'string'
        ? (b as any).text
        : b && typeof b === 'object' && (b as any).type === 'image'
          ? '[image]'
          : '',
    )
    .filter(Boolean)
    .join('\n');
};

/** What one line gives a page. */
interface LineItems extends EngineNews {
  items: TranscriptItem[];
  results: Record<string, ToolResultInfo>;
}

/**
 * Everything one parsed record contributes: items in order, and tool
 * results keyed by the call they answer. Pure. `offset` makes the ids.
 */
export const itemsFromRecord = (
  record: unknown,
  offset: number,
): LineItems => {
  const items: TranscriptItem[] = [];
  const results: Record<string, ToolResultInfo> = {};
  if (!record || typeof record !== 'object') return { items, results };
  const r = record as Record<string, any>;
  const timestamp = timeOfRecord(record);
  piecesOfRecord(record).forEach((p, i) => {
    const at = { id: `${offset}:${i}`, timestamp };
    switch (p.type) {
      case 'said':
        items.push({
          kind: p.role,
          ...at,
          text: p.text,
          ...(p.midTurn ? { midTurn: true } : {}),
          ...(p.interim ? { interim: true } : {}),
        });
        break;
      case 'command':
        items.push({ kind: 'command', ...at, text: p.text });
        break;
      case 'command-output':
        items.push({ kind: 'command-output', ...at, text: cut(p.text) });
        break;
      case 'from':
        items.push({ kind: 'note', ...at, label: p.sender, text: p.text, detail: cut(p.detail) });
        break;
      case 'recap':
        items.push({ kind: 'note', ...at, label: 'Recap', text: p.text });
        break;
      case 'turn-end':
        items.push({ kind: 'turn', ...at, durationMs: p.durationMs });
        break;
      case 'interrupted':
        items.push({ kind: 'note', ...at, text: 'Interrupted by you.' });
        break;
      case 'compacted':
        items.push({
          kind: 'note',
          ...at,
          text: 'The conversation was compacted here (the summary is not shown).',
        });
        break;
      case 'tool':
        if (p.questions) {
          items.push({ kind: 'question', ...at, questions: p.questions.map(cutQuestion), toolUseId: p.id });
          break;
        }
        items.push({
          kind: 'tool',
          ...at,
          name: p.name,
          summary: toolSummary(p.name, p.input),
          input: cut(JSON.stringify(p.input ?? {}, null, 2)),
          toolUseId: p.id,
        });
        break;
      case 'tool-result':
        results[p.toolUseId] = {
          text: cut(resultText(p.content)),
          isError: p.isError,
          ...(p.answers ? { answers: cutAll(p.answers) } : {}),
          ...(p.notes ? { notes: cutAll(p.notes) } : {}),
          ...(p.change ? { change: { ...p.change, patch: cut(p.change.patch) } } : {}),
        };
        break;
    }
  });
  const engine = engineOf(r);
  const compacted = compactedTo(r);
  return { items, results, ...(engine ? { engine } : {}), ...(compacted === undefined ? {} : { compactedTo: compacted }), ...(asksModel(r) ? { modelAsked: true as const } : {}) };
};

/**
 * What an oversized line was, from its first bytes. Real records put
 * `message` before the top-level `type`, so the role inside `message` is what
 * shows up early.
 */
export const itemsFromOversizedHead = (
  head: string,
  bytes: number,
  offset: number,
): { items: TranscriptItem[]; results: Record<string, ToolResultInfo> } => {
  const items: TranscriptItem[] = [];
  const results: Record<string, ToolResultInfo> = {};
  if (/"isSidechain":true/.test(head)) return { items, results };
  const mb = (bytes / (1024 * 1024)).toFixed(1);
  const toolUse = /"tool_use_id":"([^"]+)"/.exec(head);
  if (toolUse) {
    results[toolUse[1]] = { text: `(a ${mb} MB result, not shown)`, isError: false };
    return { items, results };
  }
  const role = /"role":"(user|assistant)"/.exec(head);
  if (role) {
    const ts = /"timestamp":"([^"]+)"/.exec(head);
    items.push({
      kind: 'note',
      id: `${offset}:o`,
      timestamp: ts ? ts[1] : '',
      text: `A ${mb} MB ${role[1]} record is not shown here.`,
    });
  }
  return { items, results };
};

/** One line (or the head of an oversized one) → its items. */
const itemsFromLine = (
  line: Buffer,
  offset: number,
  length: number,
  clipped: boolean,
): LineItems => {
  if (clipped) return itemsFromOversizedHead(line.toString('utf-8'), length, offset);
  const text = line.toString('utf-8');
  // The record of a compaction has nothing to show, but says how large the context is now.
  if (!mayHavePieces(text) && !text.includes('"compact_boundary"') && !text.includes('<command-name>/model<')) {
    return { items: [], results: {} };
  }
  try {
    return itemsFromRecord(JSON.parse(text), offset);
  } catch {
    return { items: [], results: {} };
  }
};

type LineVisitor = (line: Buffer, start: number, length: number, clipped: boolean) => boolean;

/** A line's pieces, keeping only its first `HEAD_BYTES` once it is too long. */
class LineBuffer {
  private parts: Buffer[] = [];
  private kept = 0;
  length = 0;
  clipped = false;
  /** Add a piece that comes BEFORE everything held (backward reading). */
  prepend(piece: Buffer): void {
    this.length += piece.length;
    this.parts.unshift(piece);
    this.kept += piece.length;
    if (this.length > MAX_PARSE_BYTES) this.clipped = true;
    // Once clipped, only the head matters: drop pieces from the END while
    // what is left still covers HEAD_BYTES.
    while (this.clipped && this.parts.length > 1 && this.kept - this.parts[this.parts.length - 1].length >= HEAD_BYTES) {
      this.kept -= this.parts.pop()!.length;
    }
  }
  /** Add a piece that comes AFTER everything held (forward reading). */
  append(piece: Buffer): void {
    this.length += piece.length;
    if (this.length > MAX_PARSE_BYTES) this.clipped = true;
    if (this.clipped && this.kept >= HEAD_BYTES) return;
    this.parts.push(piece);
    this.kept += piece.length;
  }
  take(): Buffer {
    const whole = Buffer.concat(this.parts as unknown as Uint8Array[]);
    const out = this.clipped ? whole.subarray(0, HEAD_BYTES) : whole;
    this.parts = [];
    this.kept = 0;
    this.length = 0;
    this.clipped = false;
    return out;
  }
}

/**
 * The offset just past the file's last newline at or before `size` — the end
 * of its last COMPLETE line. 0 when there is none.
 */
export const completeEnd = (fd: number, size: number, chunkBytes = CHUNK): number => {
  let end = size;
  while (end > 0) {
    const start = Math.max(0, end - chunkBytes);
    const chunk = Buffer.alloc(end - start);
    fs.readSync(fd, chunk as unknown as Uint8Array, 0, chunk.length, start);
    const nl = chunk.lastIndexOf(10);
    if (nl >= 0) return start + nl + 1;
    end = start;
  }
  return 0;
};

/**
 * Hand the lines that END at or before `end` to `visit`, last first, until it
 * returns true. `end` must be a line boundary (0, or just past a newline).
 * Returns the start offset of the last line visited (or 0 when the file's
 * start was reached).
 */
export const scanBackwardFrom = (
  fd: number,
  end: number,
  visit: LineVisitor,
  chunkBytes = CHUNK,
): number => {
  let pos = end;
  const line = new LineBuffer();
  while (pos > 0) {
    const start = Math.max(0, pos - chunkBytes);
    const chunk = Buffer.alloc(pos - start);
    fs.readSync(fd, chunk as unknown as Uint8Array, 0, chunk.length, start);
    pos = start;
    // Bytes [0, cursor) of this chunk are not yet assigned to a line.
    let cursor = chunk.length;
    for (;;) {
      const nl = cursor > 0 ? chunk.lastIndexOf(10, cursor - 1) : -1;
      if (nl < 0) {
        line.prepend(chunk.subarray(0, cursor));
        if (start === 0 && line.length > 0) {
          const { length, clipped } = line;
          if (visit(line.take(), 0, length, clipped)) return 0;
        }
        break;
      }
      line.prepend(chunk.subarray(nl + 1, cursor));
      const lineStart = start + nl + 1;
      if (line.length > 0) {
        const { length, clipped } = line;
        if (visit(line.take(), lineStart, length, clipped)) return lineStart;
      } else {
        line.take();
      }
      cursor = nl;
    }
  }
  return 0;
};

/**
 * Hand the complete lines in [from, `limit`) to `visit`, first first. Returns
 * the offset just past the last complete line (a trailing partial line is
 * left for the next read).
 */
export const scanForwardFrom = (
  fd: number,
  from: number,
  limit: number,
  visit: (line: Buffer, start: number, length: number, clipped: boolean) => void,
  chunkBytes = CHUNK,
): number => {
  let pos = from;
  let lineStart = from;
  let end = from;
  const line = new LineBuffer();
  while (pos < limit) {
    const n = Math.min(chunkBytes, limit - pos);
    const chunk = Buffer.alloc(n);
    const read = fs.readSync(fd, chunk as unknown as Uint8Array, 0, n, pos);
    if (read <= 0) break;
    let cursor = 0;
    for (;;) {
      const nl = chunk.indexOf(10, cursor);
      if (nl < 0 || nl >= read) {
        line.append(chunk.subarray(cursor, read));
        break;
      }
      line.append(chunk.subarray(cursor, nl));
      const { length, clipped } = line;
      const body = line.take();
      if (length > 0) visit(body, lineStart, length, clipped);
      lineStart = pos + nl + 1;
      end = lineStart;
      cursor = nl + 1;
    }
    pos += read;
  }
  return end;
};

export interface PageOptions {
  /** Read lines that end at or before this offset; omit for the end of the file. */
  before?: number;
  /** Stop once this many items are collected… */
  maxItems?: number;
  /** …or this many bytes were scanned, whichever comes first. */
  maxBytes?: number;
  /**
   * Stop as soon as one of the person's prompts is in the page and it has
   * this many items; `maxItems` and `maxBytes` still end it. A turn can hold
   * hundreds of tool calls, so a fixed count often misses its prompt.
   */
  untilPrompt?: number;
  chunkBytes?: number;
}

/**
 * The first page of the side panel (src/session-panel): the last turn from
 * its prompt on, within a budget that keeps a step down the list quick on
 * transcripts of hundreds of MB.
 */
export const PANEL_PAGE: PageOptions = {
  untilPrompt: 20,
  maxItems: 200,
  maxBytes: 4 * 1024 * 1024,
};

/** One page of the conversation, read backwards (see the module comment). */
export const readTranscriptPage = (file: string, opts: PageOptions = {}): TranscriptPage => {
  const maxItems = opts.maxItems ?? 60;
  const maxBytes = opts.maxBytes ?? 16 * 1024 * 1024;
  const chunkBytes = opts.chunkBytes ?? CHUNK;
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const end =
      opts.before === undefined
        ? completeEnd(fd, size, chunkBytes)
        : Math.max(0, Math.min(opts.before, size));
    const groups: TranscriptItem[][] = [];
    const results: Record<string, ToolResultInfo> = {};
    let count = 0;
    let oldest = end;
    let sawPrompt = false;
    const news: EngineNews = {};
    const start = scanBackwardFrom(
      fd,
      end,
      (line, lineStart, length, clipped) => {
        oldest = lineStart;
        const got = itemsFromLine(line, lineStart, length, clipped);
        if (got.items.length) {
          groups.push(got.items);
          count += got.items.length;
          // A message sent while the turn ran is inside it, not its start.
          if (got.items.some((i) => i.kind === 'user' && !i.midTurn)) sawPrompt = true;
        }
        // Backwards: a compaction met before the newest reply came after it.
        if (!news.engine && news.compactedTo === undefined && got.compactedTo !== undefined) news.compactedTo = got.compactedTo;
        if (!news.engine && got.modelAsked) news.modelAsked = true;
        if (!news.engine && got.engine) news.engine = got.engine;
        // Read backwards, so a later read of the same call never overwrites.
        for (const [id, res] of Object.entries(got.results)) {
          if (!(id in results)) results[id] = res;
        }
        if (opts.untilPrompt !== undefined && sawPrompt && count >= opts.untilPrompt) return true;
        return count >= maxItems || end - lineStart >= maxBytes;
      },
      chunkBytes,
    );
    const items = groups.reverse().flat();
    const from = Math.min(start, oldest);
    const page: TranscriptPage = { items, results, start: from, end, atStart: from === 0 };
    return { ...page, ...news };
  } finally {
    fs.closeSync(fd);
  }
};

/**
 * What was appended since `after` (complete lines only), for a live session.
 * Reads to the current end of the file: an oversized line costs its bytes
 * once but never more than `MAX_PARSE_BYTES` of memory (`LineBuffer`).
 */
export const readTranscriptTail = (
  file: string,
  after: number,
  chunkBytes = CHUNK,
  maxGap = Infinity,
): TranscriptTail => {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size < after) return { items: [], results: {}, end: after, reset: true };
    if (size - after > maxGap) return { items: [], results: {}, end: after, reset: true, gap: true };
    const items: TranscriptItem[] = [];
    const results: Record<string, ToolResultInfo> = {};
    const news: EngineNews = {};
    const end = scanForwardFrom(
      fd,
      after,
      size,
      (line, lineStart, length, clipped) => {
        const got = itemsFromLine(line, lineStart, length, clipped);
        items.push(...got.items);
        Object.assign(results, got.results);
        if (got.engine) {
          news.engine = got.engine;
          delete news.compactedTo;
          delete news.modelAsked;
        }
        if (got.modelAsked) news.modelAsked = true;
        if (got.compactedTo !== undefined) news.compactedTo = got.compactedTo;
      },
      chunkBytes,
    );
    return { items, results, end, reset: false, ...news };
  } finally {
    fs.closeSync(fd);
  }
};

/**
 * Whether the renderer may have `file` read: an absolute, normalised
 * `.jsonl` path inside some account's `projects/` directory, or directly in
 * one of `viewDirs` (the transcript archive's view cache, which holds
 * decompressed copies of archived transcripts). The view passes back the
 * path main gave it; this keeps the IPC from being a read-any-file call. Pure.
 */
export const isReadableTranscriptPath = (
  file: unknown,
  accountDirs: string[],
  viewDirs: string[] = [],
): file is string => {
  if (typeof file !== 'string' || !file.endsWith('.jsonl') || !path.isAbsolute(file)) return false;
  if (path.normalize(file) !== file) return false;
  return (
    accountDirs.some((dir) => file.startsWith(path.join(dir, 'projects') + path.sep)) ||
    viewDirs.some((dir) => path.dirname(file) === path.normalize(dir))
  );
};

const realOrNull = (p: string, realpath: (p: string) => string): string | null => {
  try {
    return realpath(p);
  } catch {
    return null;
  }
};

/**
 * `isReadableTranscriptPath`, and the same rule again on the file's real
 * path (symlinks resolved, in the file and in the directories): a symlink
 * under `projects/` named `x.jsonl` that points at another file must not
 * turn the transcript IPC into a way to read that file. A file that does
 * not exist is refused. Reads the file system (realpath only).
 */
export const isReadableTranscriptFile = (
  file: unknown,
  accountDirs: string[],
  viewDirs: string[] = [],
  realpath: (p: string) => string = fs.realpathSync.native,
): file is string => {
  if (!isReadableTranscriptPath(file, accountDirs, viewDirs)) return false;
  const real = realOrNull(file, realpath);
  if (!real) return false;
  // Resolve each allowed directory the same way, so an account directory
  // that is itself a symlink still matches its own files.
  const realAccounts = accountDirs
    .map((d) => realOrNull(path.join(d, 'projects'), realpath))
    .filter((d): d is string => !!d)
    .map((d) => path.dirname(d));
  const realViews = viewDirs.map((d) => realOrNull(d, realpath)).filter((d): d is string => !!d);
  return isReadableTranscriptPath(real, realAccounts, realViews);
};
