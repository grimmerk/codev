/**
 * Which program a transcript came from (`cli`, `claude-vscode`, …): the first
 * `entrypoint` in it.
 *
 * It was read anew for every transcript each time the window opened: the first
 * 4 KB of all of them, one after the other in the main thread, and a `grep` in
 * a shell of its own for each that says it further on. Claude Code writes more
 * and more records in front of the first message, so those are no exception any
 * more (140 of 738 on the reference machine: 140 shells per open). Now each is
 * read until it is found, in this process, and again only when the file changed.
 *
 * Kept for the file as it was (inode, size and time), not for its path: another
 * file can stand there later. A file that did change is read from its start
 * again, a few KB: the running sessions, which change all the time, are not
 * asked here.
 *
 * No Electron imports, so this runs under vitest.
 */
import * as fs from 'fs';

import { factsOf, FileFacts, isUnchanged } from './transcript-mark';

const FIRST_BYTES = 4096;
const CHUNK_BYTES = 64 * 1024;
/** Longer than any `"entrypoint":"…"`: read again with the next piece, in case the end of one cut it. */
const OVERLAP = 256;

/** The first `entrypoint` value in a slice of transcript, if one is whole in it. */
export const entrypointIn = (text: string): string | undefined =>
  /"entrypoint":\s*"([^"]+)"/.exec(text)?.[1];

/** `entrypoint` undefined: it has none so far. */
interface Answer {
  entrypoint: string | undefined;
}

export const createEntrypointReader = () => {
  const kept = new Map<string, Answer & { file: FileFacts }>();
  return {
    /** The answer for the file as it is now, when it was read before; costs one `stat`. */
    known: (file: string): Answer | undefined => {
      const before = kept.get(file);
      if (!before) return undefined;
      try {
        return isUnchanged(before.file, fs.statSync(file)) ? before : undefined;
      } catch {
        return undefined; // `read` says why
      }
    },
    /** Rejects when the file cannot be read. */
    read: async (file: string): Promise<string | undefined> => {
      const fh = await fs.promises.open(file, 'r');
      try {
        // Before the first read: what is written meanwhile makes it another file.
        const stat = await fh.stat();
        let entrypoint: string | undefined;
        for (let at = 0; ; ) {
          const buffer = Buffer.alloc(at === 0 ? FIRST_BYTES : CHUNK_BYTES);
          // Cast: this @types/node mistypes Buffer against Uint8Array.
          const { bytesRead } = await fh.read(
            buffer as unknown as Uint8Array,
            0,
            buffer.length,
            at,
          );
          entrypoint = entrypointIn(buffer.toString('latin1', 0, bytesRead));
          // Found, or at the end: no more than the overlap was left.
          if (entrypoint || bytesRead <= OVERLAP) break;
          at += bytesRead - OVERLAP;
        }
        kept.set(file, { entrypoint, file: factsOf(stat) });
        return entrypoint;
      } finally {
        await fh.close();
      }
    },
  };
};
