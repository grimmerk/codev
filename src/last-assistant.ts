/**
 * The last thing a session's assistant said, for the Sessions tab's
 * preview: the text of the last `"type":"assistant"` line among a
 * transcript's last 100 lines.
 *
 * This used to be `tail -n 100 <file> | grep '"type":"assistant"' | tail -1`
 * per session — four processes for each of the 100 rows, on every window
 * open (716 ms median for the batch alone at load 15, measured 2026-12-10).
 * Now the line is found in this process, reading backwards from the end and
 * stopping at the first match, and the answer is kept per file until its
 * size or modification time changes, so an unchanged transcript costs one
 * `stat`.
 *
 * The same answer as the pipeline, with one difference by design: an empty
 * line does not count toward the 100 (`tail` counts it; a transcript has
 * none). A search that would read more than `MAX_SCAN_BYTES` from the end
 * (a run of huge tool results) is handed to the pipeline, which reads it in
 * another process as before, so the main thread never reads more than that.
 *
 * No Electron imports, so this runs under vitest.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';

import { answerOf, patience } from './cli/patience';
import { SHELL, shellEnv } from './cli/shell-line';

export const ASSISTANT_MARKER = '"type":"assistant"';
/** How many lines from the end `tail -n` looked at. */
export const TAIL_LINES = 100;
/** Beyond this much read without a match, the pipeline does the search. */
export const MAX_SCAN_BYTES = 8 * 1024 * 1024;
/** Read size: a few lines' worth, since the match is nearly always near the end. */
const CHUNK_BYTES = 64 * 1024;

/** The last non-empty text block of an assistant record line, trimmed; '' when none. Pure. */
export const assistantTextOf = (line: string): string => {
  let obj: any;
  try {
    obj = JSON.parse(line.trim());
  } catch {
    return '';
  }
  const content = obj?.message?.content;
  if (!Array.isArray(content)) return '';
  for (let i = content.length - 1; i >= 0; i--) {
    if (content[i]?.type === 'text' && content[i]?.text) {
      const text = String(content[i].text).trim();
      if (text) return text;
    }
  }
  return '';
};

/**
 * The last line holding the marker among the file's last `TAIL_LINES`
 * lines: the line (null when there is none), or 'fallback' when finding it
 * would mean reading more than `maxScanBytes` from the end.
 */
export const findLastAssistantLine = (
  file: string,
  chunkBytes = CHUNK_BYTES,
  maxScanBytes = MAX_SCAN_BYTES,
): string | null | 'fallback' => {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    let lines = 0;
    /** A line, last first: the answer, or undefined to go on. */
    const visit = (line: Buffer): string | null | undefined => {
      if (line.length === 0) return undefined;
      const text = line.toString('utf-8');
      if (text.includes(ASSISTANT_MARKER)) return text;
      lines++;
      return lines >= TAIL_LINES ? null : undefined;
    };
    // The pieces of the line being put together, in file order.
    const parts: Buffer[] = [];
    let pos = size;
    while (pos > 0) {
      if (size - pos >= maxScanBytes) return 'fallback';
      const start = Math.max(0, pos - chunkBytes);
      const chunk = Buffer.alloc(pos - start);
      fs.readSync(fd, chunk as unknown as Uint8Array, 0, chunk.length, start);
      pos = start;
      let end = chunk.length;
      for (;;) {
        const nl = end > 0 ? chunk.lastIndexOf(10, end - 1) : -1;
        if (nl < 0) {
          parts.unshift(chunk.subarray(0, end));
          break;
        }
        parts.unshift(chunk.subarray(nl + 1, end));
        const got = visit(Buffer.concat(parts as unknown as Uint8Array[]));
        parts.length = 0;
        if (got !== undefined) return got;
        end = nl;
      }
    }
    const got = visit(Buffer.concat(parts as unknown as Uint8Array[]));
    return got === undefined ? null : got;
  } finally {
    fs.closeSync(fd);
  }
};

/** The old pipeline, for the cases `findLastAssistantLine` hands back. Null: no answer in time. */
const viaPipeline = (file: string): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(
      SHELL,
      ['-c', `tail -n ${TAIL_LINES} "$1" | grep '${ASSISTANT_MARKER}' | tail -1`, 'sh', file],
      { encoding: 'utf-8', timeout: patience(5000), maxBuffer: 10 * 1024 * 1024, env: shellEnv() },
      (err, stdout) => resolve(answerOf(err, stdout)),
    );
  });

interface Entry {
  size: number;
  mtimeMs: number;
  text: string;
}

/**
 * `lastAssistantText(file)` with the answer kept per file while its size
 * and modification time stay the same. '' when there is no answer (no
 * file, no assistant line, no text in it), as the pipeline gave.
 */
export const createLastAssistantReader = (
  deps: { pipeline?: (file: string) => Promise<string | null> } = {},
) => {
  const entries = new Map<string, Entry>();
  const pipeline = deps.pipeline ?? viaPipeline;
  return {
    async read(file: string): Promise<string> {
      let st: fs.Stats;
      try {
        st = fs.statSync(file);
      } catch {
        entries.delete(file);
        return '';
      }
      const kept = entries.get(file);
      if (kept && kept.size === st.size && kept.mtimeMs === st.mtimeMs) return kept.text;
      let line: string | null | 'fallback';
      try {
        line = findLastAssistantLine(file);
      } catch {
        return '';
      }
      if (line === 'fallback') {
        const found = await pipeline(file);
        // Not kept: '' would stand for this file until it changes again.
        if (found === null) return kept?.text ?? '';
        line = found.trim() || null;
      }
      const text = line ? assistantTextOf(line) : '';
      entries.set(file, { size: st.size, mtimeMs: st.mtimeMs, text });
      return text;
    },
    /** Forget every kept answer. */
    clear(): void {
      entries.clear();
    },
  };
};
