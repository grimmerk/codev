/**
 * A tiny pixel canvas: 32-bit pixels in the order an ImageData has them, so
 * that a painted room can be handed to `putImageData` as it is. Pure, no DOM:
 * the pictures are made and tested in Node as well.
 */

/** 0xAABBGGRR, the byte order of ImageData on a little-endian machine. 0 is transparent. */
export type Pixel = number;

export interface Surface {
  w: number;
  h: number;
  px: Uint32Array;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const surface = (w: number, h: number): Surface => ({ w, h, px: new Uint32Array(w * h) });

export const hex = (c: string): Pixel => {
  const n = parseInt(c.slice(1), 16);
  return (0xff000000 | ((n & 0xff) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
};

const channel = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
export const rgb = (r: number, g: number, b: number): Pixel =>
  (0xff000000 | (channel(b) << 16) | (channel(g) << 8) | channel(r)) >>> 0;
export const parts = (p: Pixel): [number, number, number] => [p & 0xff, (p >> 8) & 0xff, (p >> 16) & 0xff];

export const mix = (a: Pixel, b: Pixel, t: number): Pixel => {
  const [ar, ag, ab] = parts(a);
  const [br, bg, bb] = parts(b);
  return rgb(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
};

/** Light on a colour, one factor per channel. */
export type Light = readonly [number, number, number];
export const lit = (p: Pixel, l: Light): Pixel => {
  const [r, g, b] = parts(p);
  return rgb(r * l[0], g * l[1], b * l[2]);
};

export const dot = (s: Surface, x: number, y: number, c: Pixel): void => {
  if (c && x >= 0 && y >= 0 && x < s.w && y < s.h) s.px[y * s.w + x] = c;
};

export const fill = (s: Surface, x: number, y: number, w: number, h: number, c: Pixel): void => {
  const x1 = Math.min(s.w, x + w);
  const y1 = Math.min(s.h, y + h);
  for (let j = Math.max(0, y); j < y1; j++) for (let i = Math.max(0, x); i < x1; i++) s.px[j * s.w + i] = c;
};

/** A picture as rows of letters; the palette says what a letter is. `.` and unknown letters are transparent. */
export type Sprite = readonly string[];
export type Palette = Readonly<Record<string, Pixel>>;

/** The left half drawn, the right half its mirror. */
export const mirrored = (half: Sprite): Sprite => half.map((row) => row + [...row].reverse().join(''));

export const blit = (s: Surface, sprite: Sprite, x: number, y: number, pal: Palette, clip?: Rect): void => {
  for (let j = 0; j < sprite.length; j++) {
    const yy = y + j;
    if (clip && (yy < clip.y || yy >= clip.y + clip.h)) continue;
    const row = sprite[j];
    for (let i = 0; i < row.length; i++) {
      const c = pal[row[i]];
      if (!c) continue;
      const xx = x + i;
      if (clip && (xx < clip.x || xx >= clip.x + clip.w)) continue;
      dot(s, xx, yy, c);
    }
  }
};

export const copyRect = (from: Surface, to: Surface, r: Rect): void => {
  const x0 = Math.max(0, r.x);
  const x1 = Math.min(from.w, r.x + r.w);
  for (let y = Math.max(0, r.y); y < Math.min(from.h, r.y + r.h); y++) {
    to.px.set(from.px.subarray(y * from.w + x0, y * from.w + x1), y * to.w + x0);
  }
};

export const intersects = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The same numbers for the same words, on every start: which plank is darker, when an animal blinks. */
export const hash = (text: string): number => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  // 31 bits, so that `>>` and `%` on it never give a negative number.
  return (h ^ (h >>> 13)) >>> 1;
};
