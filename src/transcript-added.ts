/**
 * What was added to a transcript since it was last read: the PR references the
 * assistant wrote, the last `pr-link` record and the last recap.
 *
 * The last two were two `grep`s over the WHOLE file, for every transcript that
 * had changed, each time the window opened. A running session changes all the
 * time, and transcripts grow to hundreds of MB: with twenty running sessions of
 * 4 GB together, one look at the list read 8 GB in up to forty programs, and
 * the PR badges came when the slowest was through. A transcript is only ever
 * added to, and the references were already read from where the last pass
 * stopped. So all three come from that one read now, in this process.
 *
 * No Electron imports, so this runs under vitest.
 */
import * as fs from 'fs';

import { withoutRecapHint } from './cli/transcript-record';
import { minePrRefs } from './enrichment-cache';

export interface Added {
  /** PR references not in `seen`, in the order they were written. */
  refs: string[];
  /** The last one in what was read; absent when there is none. */
  prLink?: { prNumber: number; prUrl: string };
  /** The last one in what was read; absent when there is none. */
  recap?: { text: string; at: string };
  /** The byte after the last whole line: the next pass starts here. */
  scannedTo: number;
}

const NEWLINE = 0x0a;
// Read in pieces with a turn of the event loop between them, so that the first
// pass over a large transcript never holds the main process for long.
const CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * The last line of `lines` (whole lines) that has `marker` and gives an answer.
 * The marker can also stand inside another record; `read` then says undefined,
 * and the search goes on in front of that line.
 */
const lastOf = <T>(
  lines: Buffer,
  marker: string,
  read: (record: any) => T | undefined,
): T | undefined => {
  let at = lines.lastIndexOf(marker);
  while (at >= 0) {
    const start = lines.lastIndexOf(NEWLINE, at) + 1;
    const end = lines.indexOf(NEWLINE, at);
    try {
      const got = read(
        JSON.parse(
          lines.toString('utf-8', start, end < 0 ? lines.length : end),
        ),
      );
      if (got !== undefined) return got;
    } catch {
      // not a record: look further up
    }
    at = start > 0 ? lines.lastIndexOf(marker, start - 1) : -1;
  }
  return undefined;
};

const prLinkOf = (r: any): Added['prLink'] =>
  r?.type === 'pr-link' && r.prNumber && r.prUrl
    ? { prNumber: r.prNumber, prUrl: r.prUrl }
    : undefined;

const recapOf = (r: any): Added['recap'] => {
  if (r?.type !== 'system' || r.subtype !== 'away_summary') return undefined;
  // The line ends with a UI hint that is not part of the summary.
  const text = withoutRecapHint(String(r.content || '')).trim();
  return text
    ? { text, at: typeof r.timestamp === 'string' ? r.timestamp : '' }
    : undefined;
};

/**
 * Reads `[from, size)`, whole lines only. `from` is a `scannedTo` of an earlier
 * pass, or 0. Null when the file cannot be read: nothing was learned, so the
 * caller keeps what it has and asks again.
 */
export const readAdded = async (
  file: string,
  from: number,
  size: number,
  seen: Set<string>,
  chunkBytes = CHUNK_BYTES,
): Promise<Added | null> => {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const added: Added = { refs: [], scannedTo: from };
    let pos = from;
    // Bytes, not text: a character that a piece cuts in two is put together again.
    let carry: Buffer = Buffer.alloc(0);
    while (pos < size) {
      const buf = Buffer.alloc(Math.min(chunkBytes, size - pos));
      // Casts here and below: this @types/node mistypes Buffer against Uint8Array.
      const { bytesRead } = await fh.read(
        buf as unknown as Uint8Array,
        0,
        buf.length,
        pos,
      );
      if (bytesRead === 0) break;
      pos += bytesRead;
      const chunk = Buffer.concat([
        carry,
        buf.subarray(0, bytesRead),
      ] as unknown as Uint8Array[]);
      const lastNewline = chunk.lastIndexOf(NEWLINE);
      if (lastNewline === -1) {
        carry = chunk;
        continue;
      }
      const lines = chunk.subarray(0, lastNewline + 1);
      added.refs.push(...minePrRefs(lines.toString('utf-8'), seen));
      added.prLink =
        lastOf(lines, '"type":"pr-link"', prLinkOf) ?? added.prLink;
      added.recap =
        lastOf(lines, '"subtype":"away_summary"', recapOf) ?? added.recap;
      carry = Buffer.from(
        chunk.subarray(lastNewline + 1) as unknown as Uint8Array,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    added.scannedTo = pos - carry.length;
    return added;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
};
