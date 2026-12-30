/**
 * Files named in a reply: `Image: /path/to/it.png `. A terminal takes text
 * only, and Claude opens a file that the text names. The space behind the path
 * keeps the next word out of it, in Chinese too. Pure.
 */
const PICTURE = /\.(?:png|jpe?g|gif|webp)$/i;

export const isPicture = (file: string): boolean => PICTURE.test(file);

/** macOS clears this folder: the thumbnail of a new screenshot is dragged from there, before it is a file of its own. */
export const isPassing = (file: string): boolean => /^(?:\/private)?\/var\/folders\//.test(file);

/** A line break or another control character: the rest of such a name would be a line, or a key, of its own. */
// eslint-disable-next-line no-control-regex
export const canBeNamed = (file: string): boolean => !/[\u0000-\u001f\u007f-\u009f]/.test(file);

/** The words that name `files` between `before` and `after`; one space on either side, and none twice. */
export const nameFiles = (files: readonly string[], before: string, after: string): string => {
  const names = files.map((file) => `${isPicture(file) ? 'Image' : 'File'}: ${file}`).join(' ');
  return (before && !/\s$/.test(before) ? ' ' : '') + names + (after.startsWith(' ') ? '' : ' ');
};
