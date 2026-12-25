/**
 * Files named in a reply: `Image: /path/to/it.png `. Pure.
 *
 * The word in front is there for a reason. Claude Code takes a pasted path
 * that stands alone for a dropped picture and turns it into `[Image #1]` a
 * moment later, and an Enter that comes first is lost: the reply stays in the
 * terminal's box (measured with 2.1.358, 2026-12-25). With a word before it
 * the path is text, Enter sends it, and Claude opens the file. The space
 * behind it keeps the next word out of the path, in Chinese too.
 */
const PICTURE = /\.(?:png|jpe?g|gif|webp)$/i;

export const isPicture = (file: string): boolean => PICTURE.test(file);

const named = (files: readonly string[]): string => files.map((file) => `${isPicture(file) ? 'Image' : 'File'}: ${file} `).join('');

/** The draft with the files named in place of `from`–`to`, and where the cursor goes. Pure. */
export const withFiles = (draft: string, from: number, to: number, files: readonly string[]): { text: string; caret: number } => {
  const before = draft.slice(0, from);
  const after = draft.slice(to);
  const added = (before && !/\s$/.test(before) ? ' ' : '') + named(files);
  return { text: before + added + after.replace(/^ /, ''), caret: before.length + added.length };
};
