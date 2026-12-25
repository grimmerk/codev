/**
 * The animals, drawn for CodeV: twelve heads, one body, two kinds of clothes.
 * A head is the left half of the face; the right half is its mirror, and the
 * shading (light from the upper left) is worked out from the outline.
 *
 * Letters: o outline · b fur · d dark marking · w light fur · p inner ear ·
 * e eye · n nose · a antler · g the light tip of a spine.
 */
import { hex, mirrored, Pixel, Sprite } from './pixels';

export type Species =
  | 'fox' | 'badger' | 'hare' | 'bear' | 'cat' | 'owl'
  | 'hedgehog' | 'otter' | 'mouse' | 'frog' | 'raccoon' | 'deer';

const HALF: Record<Species, Sprite> = {
  fox: [
    '.o......',
    '.oo.....',
    '.obo....',
    '.opbo...',
    '.opbbooo',
    '.obbbbbb',
    'obbbbbbb',
    'obbbbbbb',
    'obbebbbb',
    'owwebbbb',
    'owwwwbbb',
    '.owwwwwn',
    '..oowwww',
    '....oooo',
  ],
  badger: [
    '..oo....',
    '.oddoooo',
    '.oddwwww',
    '..owddww',
    '.owwddww',
    '.owwddww',
    'owwdddww',
    'owwdedww',
    'owwdedww',
    '.owwddww',
    '.owwwwwn',
    '..owwwwn',
    '...oowww',
    '.....ooo',
  ],
  hare: [
    '..oo....',
    '.obbo...',
    '.obpo...',
    '.obpo...',
    '.obpo...',
    '.obpbo..',
    '..obbooo',
    '..obbbbb',
    '.obbbbbb',
    '.obbbbbb',
    '.obebbbb',
    '.obebbbb',
    '.obbbwwn',
    '..obwwww',
    '...oowww',
    '.....ooo',
  ],
  bear: [
    '..ooo...',
    '.obbbo..',
    '.obpbooo',
    '..obbbbb',
    '.obbbbbb',
    'obbbbbbb',
    'obbbbbbb',
    'obbebbbb',
    'obbebbww',
    'obbbbwwn',
    '.obbbwww',
    '..obbbww',
    '...ooooo',
  ],
  cat: [
    '.o......',
    '.oo.....',
    '.obo....',
    '.opboooo',
    '.opbbdbd',
    '.obbbdbd',
    'obbbbbbb',
    'obbebbbb',
    'obbebbbb',
    'odbbbwwn',
    '.obbwwww',
    '..obbwww',
    '...ooooo',
  ],
  owl: [
    '.o......',
    '.obooooo',
    '.obbbbbb',
    '.obdbbbb',
    '.obwwwbb',
    'obwwwwwb',
    'obwweewb',
    'obwweewn',
    'obwwwwwn',
    'obbwwwbb',
    '.obbbbdb',
    '..obdbbb',
    '...ooooo',
  ],
  hedgehog: [
    '.....g..',
    '..g.dg.d',
    '...gdddg',
    'g.dddgdd',
    '.dgddddd',
    'ddddgddg',
    'g.dddddw',
    'ddgdwwww',
    '.ddwewww',
    'gddwewww',
    'dd.owwwn',
    '.d..owww',
    '.....ooo',
  ],
  otter: [
    '....oooo',
    '..oobbbb',
    '..obbbbb',
    '.obbbbbb',
    'odbbbbbb',
    'odbbbbbb',
    '.obbebbb',
    '.obbebbb',
    '.obwwwnn',
    'oowwwwwn',
    '.owwwwww',
    'o.owwwww',
    '...ooooo',
  ],
  mouse: [
    '.ooo....',
    'obbbo...',
    'obppbo..',
    'obppbooo',
    '.obbbbbb',
    '..oobbbb',
    '..obbbbb',
    '..obebbb',
    '..obebbb',
    '..obbwwn',
    '...obwww',
    '....oooo',
  ],
  frog: [
    '..ooo...',
    '.obwwo..',
    '.obweooo',
    '.obbbbbb',
    'obbbbbbb',
    'obbbbbbn',
    'obbbbbbb',
    'owoooooo',
    '.owwwwww',
    '..owwwww',
    '...ooooo',
  ],
  raccoon: [
    '.oo.....',
    '.obbo...',
    '.obdbooo',
    '..obbbbb',
    '.obbbbbd',
    '.owwwwbd',
    'owddddww',
    'odddeddw',
    'owddeddw',
    '.owwddwn',
    '..owwwww',
    '...ooooo',
  ],
  deer: [
    '.a..a...',
    '.a..a...',
    '..aaa...',
    '....aooo',
    'oo..obbb',
    'obooobbb',
    '.obpobbb',
    '..oobbbb',
    '...obebb',
    '...obebb',
    '...obbbb',
    '...obwwn',
    '....owww',
    '.....ooo',
  ],
};

export const SPECIES = Object.keys(HALF) as Species[];

export interface Fur {
  b: Pixel;
  d: Pixel;
  w: Pixel;
  p: Pixel;
}

const fur = (b: string, d: string, w: string, p = '#c98a80'): Fur => ({ b: hex(b), d: hex(d), w: hex(w), p: hex(p) });

/** Two coats for each, so that twenty-four sessions can all look different. */
export const COATS: Record<Species, readonly [Fur, Fur]> = {
  fox: [fur('#c8713a', '#7a3f24', '#f0e2cc', '#5e3427'), fur('#9aa0a6', '#5a6068', '#eceae4', '#4c4a50')],
  badger: [fur('#8c8a86', '#33343a', '#ebe5d8'), fur('#a58a6c', '#5a3f2e', '#efe3cd')],
  hare: [fur('#b0916d', '#7b6047', '#ede0ca'), fur('#d9d4ca', '#a39c92', '#f7f3ea')],
  bear: [fur('#80583c', '#573a28', '#c9a67c'), fur('#4b4144', '#322b2f', '#a58c74')],
  cat: [fur('#8f8a84', '#55524f', '#e6dfd2'), fur('#d49a55', '#a36a33', '#f2e4c9')],
  owl: [fur('#8b6f51', '#5d4833', '#e8d9bb'), fur('#c9bda8', '#8f826e', '#f5eedd')],
  hedgehog: [fur('#d8b98f', '#5f4a3b', '#e6cda6'), fur('#d8b98f', '#8a6c4c', '#f0dcb9')],
  otter: [fur('#6f5341', '#4b372b', '#d3b892'), fur('#8a7462', '#5f4f42', '#e4d2b4')],
  mouse: [fur('#a39a94', '#726a66', '#e7dfd6'), fur('#b9875c', '#80593a', '#f0dfc6')],
  frog: [fur('#7f9a58', '#56703c', '#dfe0b0'), fur('#5f8f86', '#3e6a64', '#cfe0cc')],
  raccoon: [fur('#8b8c90', '#35363c', '#e4e1da'), fur('#a08468', '#46372f', '#ecdcc2')],
  deer: [fur('#a9774c', '#744d31', '#ecd9ba'), fur('#8a6a50', '#5b4534', '#e6d5b8')],
};

export interface Head {
  sprite: Sprite;
  /** Rows of the eyes, to close them. */
  eyes: { x: number; y: number }[];
  h: number;
}

/** Light from the upper left: L where fur meets the outline there, B on the other side. */
const shaded = (sprite: Sprite): Sprite =>
  sprite.map((row, y) =>
    [...row]
      .map((c, x) => {
        if (c !== 'b' && c !== 'w' && c !== 'd') return c;
        const at = (dx: number, dy: number) => sprite[y + dy]?.[x + dx] ?? '.';
        const edge = (k: string) => k === 'o' || k === '.';
        if (edge(at(1, 0)) || edge(at(0, 1)) || (edge(at(2, 0)) && x > 8)) return c === 'b' ? 'B' : c === 'w' ? 'W' : 'D';
        if (edge(at(0, -1)) && x < 9) return c === 'b' ? 'L' : c;
        return c;
      })
      .join(''),
  );

const made = new Map<Species, Head>();
export const headOf = (species: Species): Head => {
  const known = made.get(species);
  if (known) return known;
  const plain = mirrored(HALF[species]);
  const eyes: Head['eyes'] = [];
  plain.forEach((row, y) => [...row].forEach((c, x) => c === 'e' && eyes.push({ x, y })));
  const head = { sprite: shaded(plain), eyes, h: plain.length };
  made.set(species, head);
  return head;
};
