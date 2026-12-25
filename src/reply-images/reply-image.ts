/**
 * A picture in a reply (docs/quote-reply-design.md, "A picture"). A terminal
 * takes text only, so the reply names the file and Claude opens it. A picture
 * that is only on the clipboard is saved first, in `reply-images/` of this
 * instance's store directory, for the owner only. No Electron import.
 */
import * as fs from 'fs';
import * as path from 'path';

export const REPLY_IMAGES_DIRNAME = 'reply-images';

/** Bigger than any screenshot; Claude Code scales a large one down itself. */
export const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

/** As long as Claude Code keeps a transcript by default: a session resumed until then finds its pictures. */
const KEEP_MS = 30 * 24 * 3600 * 1000;

const NAME = /^\d{4}-\d\d-\d\d-\d{6}(?:-\d+)?\.(?:png|jpg|gif|webp)$/;

/** The kinds Claude Code can look at, told by the first bytes: the clipboard's own word is not enough. */
export const imageKind = (bytes: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | null => {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (head.startsWith('\xff\xd8\xff')) return 'jpg';
  if (/^GIF8[79]a/.test(head)) return 'gif';
  return head.startsWith('RIFF') && head.slice(8) === 'WEBP' ? 'webp' : null;
};

/** `2026-12-25-114503`: the time where the person is. */
const stamp = (ms: number): string => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
};

/** Pictures of earlier replies, by their name and their age; anything else in the folder stays. */
const removeOld = (dir: string, now: number): void => {
  for (const name of fs.readdirSync(dir)) {
    if (!NAME.test(name)) continue;
    const file = path.join(dir, name);
    try {
      if (now - fs.lstatSync(file).mtimeMs > KEEP_MS) fs.unlinkSync(file);
    } catch {
      // Gone already, or not ours to remove.
    }
  }
};

export type SavedImage = { ok: true; path: string } | { ok: false; message: string };

/** Save a picture from the clipboard and say where it is. Never throws. */
export const saveReplyImage = (dir: string, bytes: unknown, now = Date.now()): SavedImage => {
  if (!(bytes instanceof Uint8Array) || !bytes.length) return { ok: false, message: 'No picture came with the paste.' };
  if (bytes.length > MAX_IMAGE_BYTES) {
    return { ok: false, message: `The picture is too large (${Math.round(bytes.length / 1024 / 1024)} MB; the limit is ${MAX_IMAGE_BYTES / 1024 / 1024} MB).` };
  }
  const kind = imageKind(bytes);
  if (!kind) return { ok: false, message: 'Not a PNG, JPEG, GIF or WebP picture: nothing was added.' };
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    removeOld(dir, now);
    for (let n = 1; ; n++) {
      const file = path.join(dir, `${stamp(now)}${n > 1 ? `-${n}` : ''}.${kind}`);
      try {
        // `wx`: a second picture of the same second gets a name of its own.
        fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
        return { ok: true, path: file };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || n > 99) throw error;
      }
    }
  } catch (error) {
    return { ok: false, message: `The picture was not saved: ${(error as Error).message}` };
  }
};
