/**
 * Which session a `/branch` copy was made from (issue #142, step C1).
 *
 * `/branch` copies the transcript to a new session id, and Claude Code marks
 * every copied line with
 *
 *   "forkedFrom": { "sessionId": "<parent>", "messageUuid": "<branch point>" }
 *
 * A root transcript has no such line. The copied lines come first, so the
 * mark is in the HEAD of a child transcript — measured 2026-12-10 over the
 * 440 transcripts of both accounts on the reference machine: 96 carry it, and
 * its first occurrence was at most 4.6 KB into the file (median 1.9 KB). So
 * the head is read, never the whole file (a child of a long session is often
 * tens of MB).
 *
 * The FIRST mark is the direct parent. A child of a child carries its own
 * parent's id at the head, not the root's (37 such grandchildren measured);
 * a different id can occur further down (2 of 96), so only the head counts.
 * See docs/session-finding-plan.md §4.7.
 */

import * as fs from 'fs';

/** How much of the head is read. 14x the largest offset measured. */
export const FORKED_FROM_HEAD_BYTES = 64 * 1024;

// The quotes are unescaped, so this cannot match the text of a message that
// merely quotes such a line: inside a JSON string every `"` is `\"`.
const FORKED_FROM_RE =
  /"forkedFrom":\{"sessionId":"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i;

/**
 * The parent id in a transcript's head: the id, '' when the head proves
 * there is none (it holds at least one whole line, and no mark), or null when
 * it cannot tell yet (empty, or one line longer than the head) — a caller
 * that caches the answer must not cache null.
 */
export const parseForkedFromHead = (head: string): string | null => {
  const m = FORKED_FROM_RE.exec(head);
  if (m) return m[1].toLowerCase();
  return head.includes('\n') ? '' : null;
};

/** `parseForkedFromHead` over the file's first bytes; null when unreadable. */
export const readForkedFrom = (
  file: string,
  headBytes = FORKED_FROM_HEAD_BYTES,
): string | null => {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(headBytes);
    // Cast: this repo's @types/node and TS lib disagree on Buffer vs Uint8Array.
    const n = fs.readSync(fd, buf as unknown as Uint8Array, 0, headBytes, 0);
    return parseForkedFromHead(buf.toString('utf-8', 0, n));
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
};

/** The same, with an async read, for CodeV's main process. */
export const readForkedFromAsync = async (
  file: string,
  headBytes = FORKED_FROM_HEAD_BYTES,
): Promise<string | null> => {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const buf = Buffer.alloc(headBytes);
    const { bytesRead } = await fh.read(buf as unknown as Uint8Array, 0, headBytes, 0);
    return parseForkedFromHead(buf.toString('utf-8', 0, bytesRead));
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
};
