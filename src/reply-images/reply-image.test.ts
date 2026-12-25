import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pasteParts } from '../session-reply';
import { withFiles } from './name-files';
import { imageKind, MAX_IMAGE_BYTES, saveReplyImage } from './reply-image';

const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const PNG = bytes('\x89PNG\r\n\x1a\n and the rest');
const DAY = 24 * 3600 * 1000;

describe('saveReplyImage', () => {
  let root: string;
  let dir: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-image-'));
    dir = path.join(root, 'reply-images');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const now = new Date(2026, 11, 25, 9, 5, 3).getTime();
  const mode = (file: string) => fs.statSync(file).mode & 0o777;

  it('saves the picture for the owner only, and says where', () => {
    const saved = saveReplyImage(dir, PNG, now);
    expect(saved).toEqual({ ok: true, path: path.join(dir, '2026-12-25-090503.png') });
    expect(fs.readFileSync(path.join(dir, '2026-12-25-090503.png'))).toEqual(Buffer.from(PNG));
    expect([mode(dir), mode(path.join(dir, '2026-12-25-090503.png'))]).toEqual([0o700, 0o600]);
  });

  it('never writes over another picture', () => {
    const other = bytes('\xff\xd8\xff\xe0 a photo');
    const names = [PNG, PNG, other].map((b) => path.basename((saveReplyImage(dir, b, now) as { path: string }).path));
    expect(names).toEqual(['2026-12-25-090503.png', '2026-12-25-090503-2.png', '2026-12-25-090503.jpg']);
  });

  it('takes what Claude Code can look at, by its first bytes', () => {
    expect(['\x89PNG\r\n\x1a\n', '\xff\xd8\xff', 'GIF89a', 'GIF87a', 'RIFF1234WEBP', 'RIFF1234WAVE', 'II*\0', '<svg', ''].map((s) => imageKind(bytes(s)))).toEqual([
      'png', 'jpg', 'gif', 'gif', 'webp', null, null, null, null,
    ]);
  });

  it('refuses the rest with a sentence and leaves no file', () => {
    const refused = [bytes('II*\0 a TIFF'), new Uint8Array(0), 'text', null, new Uint8Array(MAX_IMAGE_BYTES + 1)].map((b) => saveReplyImage(dir, b, now));
    expect(refused.every((r) => r.ok === false && r.message.length > 10)).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('says why when the folder cannot be written', () => {
    fs.writeFileSync(dir, 'a file where the folder should be');
    expect(saveReplyImage(dir, PNG, now)).toEqual({ ok: false, message: expect.stringContaining('The picture was not saved:') });
  });

  it('removes its own pictures after 30 days, and nothing else', () => {
    fs.mkdirSync(dir);
    const put = (name: string, age: number) => {
      fs.writeFileSync(path.join(dir, name), 'x');
      fs.utimesSync(path.join(dir, name), new Date(now - age), new Date(now - age));
    };
    put('2026-11-20-101010.png', 31 * DAY);
    put('2026-11-20-101010-2.jpg', 31 * DAY);
    put('2026-11-28-101010.png', 27 * DAY);
    put('my picture.png', 90 * DAY);
    saveReplyImage(dir, PNG, now);
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-11-28-101010.png', '2026-12-25-090503.png', 'my picture.png']);
  });
});

describe('withFiles', () => {
  it('names the files where the cursor is, apart from the words around them', () => {
    expect(withFiles('', 0, 0, ['/a/b.png'])).toEqual({ text: 'Image: /a/b.png ', caret: 16 });
    expect(withFiles('see', 3, 3, ['/a/b.png']).text).toBe('see Image: /a/b.png ');
    expect(withFiles('see \nand', 4, 4, ['/a/b.JPG']).text).toBe('see Image: /a/b.JPG \nand');
    expect(withFiles('see this now', 4, 8, ['/a/b.png', '/a/run 1.log'])).toEqual({ text: 'see Image: /a/b.png File: /a/run 1.log now', caret: 39 });
  });

  it('never leaves a path alone in a paste: Claude Code would turn it into an attachment, and lose the Enter', () => {
    const list = '1. "the left button" yes\n2. "the colour" like this\n';
    const { text } = withFiles(list, list.length, list.length, ['/a/b.png']);
    expect(pasteParts(text, [])).toEqual([list, 'Image: /a/b.png ']);
  });
});
