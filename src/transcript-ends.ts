/**
 * The first and the last lines of a transcript, and how many of its lines hold
 * a word: what a row of the Sessions tab is made of.
 *
 * These were `head | head`, `tail | tail` and `grep -c`, each in a shell of its
 * own: up to eight processes per row and look. On a busy Mac a process that
 * needs 5 ms can take 5 to 10 s to start and end; then the limit ran out, and
 * the row had no text, or the text of before. A file that is read here needs
 * no process, so there is nothing to wait for. Reads go through Node's thread
 * pool, a piece at a time: the main thread never waits for the disk.
 *
 * The answers are those of the programs, up to the size limits. No Electron.
 */
import * as fs from 'fs';

import { patience } from './cli/patience';

const CHUNK_BYTES = 64 * 1024;
const NEWLINE = 10;
/** A record ends in a time or an id, so its last bytes tell it from another. */
const MARK_BYTES = 200;

/** `length` bytes from `position`; fewer only at the end of the file. */
const readAt = async (
  file: fs.promises.FileHandle,
  length: number,
  position: number,
): Promise<Buffer> => {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await file.read(
      buffer as unknown as Uint8Array,
      filled,
      length - filled,
      position + filled,
    );
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
};

/** A drive that is gone may never answer, and whoever waits for a look waits for this. */
const LIMIT_MS = 10_000;

const inTime = <T>(work: Promise<T>, path: string): Promise<T> =>
  new Promise((resolve, reject) => {
    const limit = setTimeout(
      () => reject(new Error(`no answer in time: ${path}`)),
      patience(LIMIT_MS),
    );
    work.then(resolve, reject).finally(() => clearTimeout(limit));
  });

const withFile = <T>(
  path: string,
  read: (file: fs.promises.FileHandle) => Promise<T>,
): Promise<T> =>
  inTime(
    (async () => {
      // To open a named pipe is to wait for somebody who writes into it.
      if (!(await fs.promises.stat(path)).isFile())
        throw new Error(`not a file: ${path}`);
      const file = await fs.promises.open(path, 'r');
      try {
        return await read(file);
      } finally {
        await file.close();
      }
    })(),
    path,
  );

const textOf = (parts: Buffer[]): string =>
  Buffer.concat(parts as unknown as Uint8Array[]).toString('utf-8');

/** `head -n <lines> | head -c <maxBytes>`. Rejects when the file cannot be read. */
export const firstLines = (
  path: string,
  lines: number,
  maxBytes: number,
): Promise<string> =>
  withFile(path, async (file) => {
    const parts: Buffer[] = [];
    let seen = 0;
    for (let at = 0; at < maxBytes && seen < lines; ) {
      const chunk = await readAt(
        file,
        Math.min(CHUNK_BYTES, maxBytes - at),
        at,
      );
      if (chunk.length === 0) break;
      at += chunk.length;
      let end = chunk.length;
      for (let i = chunk.indexOf(NEWLINE); i >= 0; ) {
        if (++seen === lines) {
          end = i + 1;
          break;
        }
        i = chunk.indexOf(NEWLINE, i + 1);
      }
      parts.push(chunk.subarray(0, end));
    }
    return textOf(parts);
  });

/** `tail -n <lines> | tail -c <maxBytes>`. Rejects when the file cannot be read. */
export const lastLines = (
  path: string,
  lines: number,
  maxBytes: number,
): Promise<string> =>
  withFile(path, async (file) => {
    // What is written while we read comes after this: not our concern.
    const { size } = await file.stat();
    const stop = Math.max(0, size - maxBytes);
    const parts: Buffer[] = [];
    let seen = 0;
    for (let end = size; end > stop && seen < lines; ) {
      const start = Math.max(stop, end - CHUNK_BYTES);
      const chunk = await readAt(file, end - start, start);
      // The newline that ends the file ends its last line; it does not begin one.
      let i = (end === size ? chunk.length - 1 : chunk.length) - 1;
      let from = 0;
      while (i >= 0 && (i = chunk.lastIndexOf(NEWLINE, i)) >= 0) {
        if (++seen === lines) {
          from = i + 1;
          break;
        }
        i--;
      }
      parts.unshift(chunk.subarray(from));
      end = start;
    }
    return textOf(parts);
  });

interface Count {
  dev: number;
  ino: number;
  /** Counted up to here. */
  at: number;
  lines: number;
  /** The line that is open at `at` was counted already. */
  counted: boolean;
  /** The end of what was read, which may hold the beginning of the word. */
  rest: Buffer;
  /** The last bytes before `at`: still there when the file was only added to. */
  mark: Buffer;
}

/**
 * `grep -c <word>`: how many lines hold the word. Transcripts only grow, so
 * the count of a file is kept and only what was added is read the next time;
 * a file that was replaced, got shorter, or no longer has its old end where
 * it was, is counted again.
 */
export const createLineCounter = (word: string) => {
  const needle = Buffer.from(word) as unknown as Uint8Array;
  const kept = new Map<string, Count>();
  return (path: string): Promise<number> =>
    withFile(path, async (file) => {
      const { dev, ino, size } = await file.stat();
      const before = kept.get(path);
      const goesOn =
        before &&
        before.dev === dev &&
        before.ino === ino &&
        before.at <= size &&
        before.mark.equals(
          (await readAt(
            file,
            before.mark.length,
            before.at - before.mark.length,
          )) as unknown as Uint8Array,
        );
      const count: Count = goesOn
        ? { ...before }
        : { dev, ino, at: 0, lines: 0, counted: false, rest: Buffer.alloc(0), mark: Buffer.alloc(0) };
      while (count.at < size) {
        const chunk = await readAt(
          file,
          Math.min(CHUNK_BYTES, size - count.at),
          count.at,
        );
        if (chunk.length === 0) break;
        count.at += chunk.length;
        const text = Buffer.concat([
          count.rest,
          chunk,
        ] as unknown as Uint8Array[]);
        let from = 0;
        for (;;) {
          if (count.counted) {
            const end = text.indexOf(NEWLINE, from);
            if (end < 0) break;
            from = end + 1;
            count.counted = false;
          }
          const found = text.indexOf(needle, from);
          if (found < 0) break;
          count.lines++;
          count.counted = true;
          from = found + needle.length;
        }
        // A copy: a piece of `text` would keep all of it in memory.
        count.rest = Buffer.from(
          (count.counted
            ? text.subarray(0, 0)
            : text.subarray(
                Math.max(from, text.length - needle.length + 1),
              )) as unknown as Uint8Array,
        );
      }
      const length = Math.min(MARK_BYTES, count.at);
      count.mark = await readAt(file, length, count.at - length);
      kept.set(path, count);
      return count.lines;
    });
};
