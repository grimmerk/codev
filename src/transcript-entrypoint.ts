/**
 * Which program a transcript came from (`cli`, `claude-vscode`, …): the first
 * `entrypoint` in it. It never changes, because a transcript is only added to.
 *
 * It was read anew for every transcript each time the window opened: the first
 * 4 KB of all of them, one after the other in the main thread, and a `grep` in
 * a shell of its own for each that says it further on. Claude Code writes more
 * and more records in front of the first message, so those are no exception any
 * more (140 of 738 on the reference machine: 140 shells per open). Now each is
 * read until it is found, in this process, and then never again.
 *
 * No Electron imports, so this runs under vitest.
 */
import * as fs from 'fs';

const FIRST_BYTES = 4096;
const CHUNK_BYTES = 64 * 1024;
/** Longer than any `"entrypoint":"…"`: read again with the next piece, in case the end of one cut it. */
const OVERLAP = 256;

/** The first `entrypoint` value in a slice of transcript, if one is whole in it. */
export const entrypointIn = (text: string): string | undefined =>
  /"entrypoint":\s*"([^"]+)"/.exec(text)?.[1];

export const createEntrypointReader = () => {
  const found = new Map<string, string>();
  /** Not in the bytes before this: a transcript that has only just begun. */
  const lookedTo = new Map<string, number>();
  return {
    /** What is known already; costs nothing. */
    known: (file: string): string | undefined => found.get(file),
    /** Undefined: it has none so far. Rejects when the file cannot be read. */
    read: async (file: string): Promise<string | undefined> => {
      const before = found.get(file);
      if (before) return before;
      const fh = await fs.promises.open(file, 'r');
      try {
        let at = lookedTo.get(file) ?? 0;
        for (;;) {
          const buffer = Buffer.alloc(at === 0 ? FIRST_BYTES : CHUNK_BYTES);
          // Cast: this @types/node mistypes Buffer against Uint8Array.
          const { bytesRead } = await fh.read(
            buffer as unknown as Uint8Array,
            0,
            buffer.length,
            at,
          );
          const entrypoint = entrypointIn(
            buffer.toString('latin1', 0, bytesRead),
          );
          if (entrypoint) {
            found.set(file, entrypoint);
            lookedTo.delete(file);
            return entrypoint;
          }
          // At the end, or no more than the overlap was left.
          if (bytesRead <= OVERLAP) return undefined;
          at += bytesRead - OVERLAP;
          lookedTo.set(file, at);
        }
      } finally {
        await fh.close();
      }
    },
  };
};
