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
 * What counts as a message is decided by `messageFromRecord` in
 * `cli/session-transcript.ts` (the rules `codev session view` uses, counted
 * on real transcripts): no sidechain, meta or harness-written records, and
 * no `<system-reminder>`s. This module adds what that one leaves out on
 * purpose — tool calls (shown collapsed) and their results — and hides
 * thinking.
 */
import * as fs from 'fs';
import * as path from 'path';

import { messageFromRecord } from './cli/session-transcript';

export type TranscriptItem =
  | {
      kind: 'user' | 'assistant';
      /** `<line offset>:<n>` — unique and stable across reads. */
      id: string;
      timestamp: string;
      text: string;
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
      /** A record the view does not render: compaction, an oversized line. */
      kind: 'note';
      id: string;
      timestamp: string;
      text: string;
    };

export interface ToolResultInfo {
  text: string;
  isError: boolean;
}

export interface TranscriptPage {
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
  /** The model of the newest reply read, when one was. */
  model?: string;
}

export interface TranscriptTail {
  items: TranscriptItem[];
  results: Record<string, ToolResultInfo>;
  /** The new `end`. */
  end: number;
  /** The file is now shorter than `after`: it was replaced; reload from the end. */
  reset: boolean;
  /** The model of the newest reply read, when one was. */
  model?: string;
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
interface LineItems {
  items: TranscriptItem[];
  results: Record<string, ToolResultInfo>;
  /** Set on a reply that names its model. */
  model?: string;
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
  const none = { items, results };
  if (!record || typeof record !== 'object') return none;
  const r = record as Record<string, any>;
  if (r.type !== 'user' && r.type !== 'assistant') return none;
  if (r.isSidechain) return none;
  const timestamp = typeof r.timestamp === 'string' ? r.timestamp : '';
  if (r.isCompactSummary) {
    items.push({
      kind: 'note',
      id: `${offset}:c`,
      timestamp,
      text: 'The conversation was compacted here (the summary is not shown).',
    });
    return none;
  }
  const content = r.message?.content;
  if (Array.isArray(content)) {
    content.forEach((b: any, i: number) => {
      if (!b || typeof b !== 'object') return;
      if (r.type === 'user' && b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        results[b.tool_use_id] = {
          text: cut(resultText(b.content)),
          isError: b.is_error === true,
        };
      } else if (r.type === 'assistant' && b.type === 'tool_use' && typeof b.name === 'string') {
        let input = '';
        try {
          input = JSON.stringify(b.input ?? {}, null, 2);
        } catch {
          input = '';
        }
        items.push({
          kind: 'tool',
          id: `${offset}:${i}`,
          timestamp,
          name: b.name,
          summary: toolSummary(b.name, b.input),
          input: cut(input),
          toolUseId: typeof b.id === 'string' ? b.id : '',
        });
      }
    });
  }
  // The spoken text, by the CLI's rules (meta and harness wrappers out).
  const m = messageFromRecord(record);
  if (m) {
    const textItem: TranscriptItem = { kind: m.role, id: `${offset}:t`, timestamp, text: m.text };
    // Real records hold one kind of block each, so the order between text
    // and tool calls inside one record does not arise; text goes first.
    items.unshift(textItem);
  }
  const model = r.type === 'assistant' ? r.message?.model : undefined;
  // `<synthetic>`: a message Claude Code wrote itself (an API error).
  return typeof model === 'string' && model && !model.startsWith('<')
    ? { items, results, model }
    : { items, results };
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
  // Cheap reject, as in session-transcript.ts: most lines are bookkeeping.
  if (!text.includes('"type":"user"') && !text.includes('"type":"assistant"')) {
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
    let model: string | undefined;
    const start = scanBackwardFrom(
      fd,
      end,
      (line, lineStart, length, clipped) => {
        oldest = lineStart;
        const got = itemsFromLine(line, lineStart, length, clipped);
        if (got.items.length) {
          groups.push(got.items);
          count += got.items.length;
          if (got.items.some((i) => i.kind === 'user')) sawPrompt = true;
        }
        if (!model) model = got.model;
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
    return model ? { ...page, model } : page;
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
): TranscriptTail => {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size < after) return { items: [], results: {}, end: after, reset: true };
    const items: TranscriptItem[] = [];
    const results: Record<string, ToolResultInfo> = {};
    let model: string | undefined;
    const end = scanForwardFrom(
      fd,
      after,
      size,
      (line, lineStart, length, clipped) => {
        const got = itemsFromLine(line, lineStart, length, clipped);
        items.push(...got.items);
        Object.assign(results, got.results);
        model = got.model ?? model;
      },
      chunkBytes,
    );
    return { items, results, end, reset: false, ...(model ? { model } : {}) };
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
