/**
 * How far a file was read, and whether a later read may go on from there.
 *
 * The rule: **an offset is valid only for the text that was read.** A transcript
 * is only added to, in practice; but it can be put back from a copy, cut and
 * written on, or stand under the same session id in another account. An offset
 * that is trusted then skips what is new and keeps what is gone, and nothing
 * says so. So a mark also knows the file, and the text before the offset.
 *
 * The full-text index has the same rule in Rust (`tail_matches` and `Kind` in
 * native/codev-index/src/index.rs; docs/transcript-search-design.md §6): when
 * one changes, change the other. No Electron imports: this runs under vitest.
 */
import { createHash } from 'crypto';
import type { promises, Stats } from 'fs';

export interface ReadMark {
  /** Everything before this byte was read. */
  at: number;
  /** The file as it was then; `ino` 0: not noted. */
  ino: number;
  size: number;
  mtimeMs: number;
  /** A hash of the last bytes before `at`; '' when they were not noted: never go on from there. */
  tail: string;
}

/** What tells one state of a file from another without reading it. */
export type FileFacts = Pick<Stats, 'ino' | 'size' | 'mtimeMs'>;

export const factsOf = ({ ino, size, mtimeMs }: FileFacts): FileFacts => ({
  ino,
  size,
  mtimeMs,
});

/**
 * Enough for the uuid and the time of a record, which make its end unlike any
 * other: all records end in the same few keys, so 64 bytes were too few.
 */
const TAIL_BYTES = 4096;
const NOTHING: Buffer = Buffer.alloc(0);

const hashOf = (bytes: Buffer): string =>
  // Cast here and below: this @types/node mistypes Buffer against Uint8Array.
  createHash('sha1')
    .update(bytes as unknown as Uint8Array)
    .digest('hex')
    .slice(0, 16);

/** The last bytes of what was read so far, after `more` was read too. A copy: it does not keep `more` in memory. */
export const tailAfter = (tail: Buffer, more: Buffer): Buffer =>
  Buffer.from(
    Buffer.concat([
      tail,
      more.subarray(Math.max(0, more.length - TAIL_BYTES)),
    ] as unknown as Uint8Array[]).subarray(
      -TAIL_BYTES,
    ) as unknown as Uint8Array,
  );

/** `tail` is what `tailAfter` gave for the text before `at`, as it was read: not read again, it could be another by now. */
export const markOf = (
  file: FileFacts,
  at: number,
  tail: Buffer,
): ReadMark => ({
  at,
  ...factsOf(file),
  tail: hashOf(tail),
});

/** Of an earlier version, which noted the offset alone: right for a file that did not change, and for nothing else. */
export const markWithoutTail = (
  at: number,
  size: number,
  mtimeMs: number,
): ReadMark => ({ at, ino: 0, size, mtimeMs, tail: '' });

/** Is this the very file that was read, as it was then? */
export const isUnchanged = (then: FileFacts, now: FileFacts): boolean =>
  (then.ino === 0 || then.ino === now.ino) &&
  then.size === now.size &&
  then.mtimeMs === now.mtimeMs;

/**
 * Where to go on reading, with the text before it (for `tailAfter`); byte 0 when
 * the file is new, is another one, got shorter, was changed in place (the same
 * size, and another time), or no longer has the text before the offset. Whoever
 * gets 0 also forgets what it had learned from the text before.
 */
export const goOnFrom = async (
  handle: promises.FileHandle,
  file: FileFacts,
  mark: ReadMark | undefined,
): Promise<{ at: number; tail: Buffer }> => {
  const start = { at: 0, tail: NOTHING };
  if (!mark || mark.at === 0 || mark.tail === '') return start;
  if (mark.ino !== file.ino || file.size < mark.at) return start;
  if (mark.size === file.size && mark.mtimeMs !== file.mtimeMs) return start;
  const tail = Buffer.alloc(Math.min(TAIL_BYTES, mark.at));
  const { bytesRead } = await handle.read(
    tail as unknown as Uint8Array,
    0,
    tail.length,
    mark.at - tail.length,
  );
  return bytesRead === tail.length && hashOf(tail) === mark.tail
    ? { at: mark.at, tail }
    : start;
};
