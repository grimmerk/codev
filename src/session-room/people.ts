/** One animal in one pose, in one frame. Pure: letters and palettes to pixels. */
import { COATS, headOf, Species } from './animals';
import { blit, dot, fill, hex, Light, lit, mirrored, mix, Palette, Pixel, Rect, Sprite, Surface } from './pixels';

/**
 * What a session does, as a pose. `reading` makes no claim: its state is not
 * known.
 */
export type Pose = 'typing' | 'hand-up' | 'asleep' | 'done' | 'stopped' | 'reading';

export interface Look {
  species: Species;
  coat: 0 | 1;
  /** The account's colour. */
  cloth: Pixel;
  /** A Codex thread wears dungarees, a Claude Code session a jumper. */
  dungarees: boolean;
}

/** What moves. Everything a picture of an animal depends on besides its look and light. */
export interface Frame {
  /** Head lower by this many pixels. */
  bob: 0 | 1;
  eyes: 'open' | 'closed' | 'half' | 'down';
  /** Which paw is down (typing), where the raised arm is (hand-up), a sip (done), how far the z has risen (asleep), a page (reading). */
  step: number;
}

const INK = hex('#1d1a20');
const SHIRT = hex('#d9cfbd');

/** Straight up, and two steps of a wave. Longer than the head is high: seen in a crowd. */
const ARM_UP: Sprite[] = [
  ['..ooo.', '.obLbo', '.obbbo', '..obBo', '..ojJo', '..ojJo', '..ojJo', '..ojJo', '..ojJo', '..ojJo', '..ojJo', '..ojJo', '.ojjJo', 'ojjJo.', 'ojJo..', 'ojo...'],
  ['...ooo.', '..obLbo', '..obbbo', '...obBo', '...ojJo', '...ojJo', '..ojjJo', '..ojJo.', '..ojJo.', '..ojJo.', '.ojjJo.', '.ojJo..', '.ojJo..', 'ojjJo..', 'ojJo...', 'ojo....'],
  ['.....ooo.', '....obLbo', '....obbbo', '....obBo.', '....ojJo.', '...ojjJo.', '...ojJo..', '...ojJo..', '..ojjJo..', '..ojJo...', '..ojJo...', '.ojjJo...', '.ojJo....', 'ojjJo....', 'ojJo.....', 'ojo......'],
];

const TORSO = mirrored(['..ojjjj', '.ojjjjj', '.ojJjjj', '.ojJjjj', '.ojJjjj', '.ojJjjj', '.obojjj', '..oJJJJ']);
const TORSO_BIB = mirrored(['..osssj', '.osssjj', '.osSsjj', '.osSjjj', '.osSjjj', '.osSjjj', '.obojjj', '..oJJJJ']);
const LEGS = mirrored(['..okkkk', '..okkoo', '..okko.', '..obbo.', '..oooo.']);
const SHOULDERS = mirrored(['...ojjjj', '..ojjjjj', '.ojjjjjj', '.ojjjjjj', '.ojJjjjj', '.ojJjjjj', '.ojJjjjj', '.ojJJJJJ']);
const SHOULDERS_BIB = mirrored(['...osssj', '..ossssj', '.ossssjj', '.ossssjj', '.osSsjjj', '.osSsjjj', '.osSsjjj', '.osSJJJJ']);

export const paletteOf = (look: Look, light: Light): Palette => {
  const f = COATS[look.species][look.coat];
  const outline = mix(f.d, INK, 0.62);
  const raw: Record<string, Pixel> = {
    o: outline,
    b: f.b,
    B: mix(f.b, f.d, 0.42),
    L: mix(f.b, hex('#fff3dc'), 0.2),
    d: f.d,
    D: mix(f.d, INK, 0.3),
    w: f.w,
    W: mix(f.w, f.b, 0.35),
    p: f.p,
    e: INK,
    n: mix(f.d, INK, 0.75),
    a: hex('#b99a72'),
    g: mix(f.d, f.w, 0.42),
    j: look.cloth,
    J: mix(look.cloth, INK, 0.32),
    s: SHIRT,
    S: mix(SHIRT, INK, 0.25),
    k: mix(look.cloth, hex('#3a3540'), 0.72),
  };
  return Object.fromEntries(Object.entries(raw).map(([k, c]) => [k, lit(c, light)]));
};

/** The dark line around a thing held before the chest. */
const pal0 = (look: Look): Pixel => mix(COATS[look.species][look.coat].d, INK, 0.62);

const head = (s: Surface, look: Look, cx: number, chinY: number, frame: Frame, pal: Palette, clip?: Rect): void => {
  const h = headOf(look.species);
  const x = cx - 8;
  const y = chinY - h.h + 1 + frame.bob;
  blit(s, h.sprite, x, y, pal, clip);
  const put = (dx: number, dy: number, c: Pixel) => {
    const xx = x + dx;
    const yy = y + dy;
    if (!clip || (xx >= clip.x && xx < clip.x + clip.w && yy >= clip.y && yy < clip.y + clip.h)) dot(s, xx, yy, c);
  };
  if (frame.eyes === 'open') {
    // One light pixel makes a black dot an eye.
    for (const e of h.eyes) if (!h.eyes.some((o) => o.x === e.x && o.y === e.y - 1)) put(e.x, e.y, mix(pal.e, pal.w, 0.18));
    return;
  }
  for (const e of h.eyes) {
    const top = !h.eyes.some((o) => o.x === e.x && o.y === e.y - 1);
    const around = h.sprite[e.y][e.x + (e.x < 8 ? -1 : 1)];
    const skin = pal[around] && around !== 'e' ? pal[around] : pal.b;
    if (top) put(e.x, e.y, skin);
    else if (frame.eyes === 'closed') {
      put(e.x, e.y, pal.o);
      put(e.x + (e.x < 8 ? -1 : 1), e.y, pal.o);
    }
  }
};

/** Behind a table, `y` its back edge. What lies on the table is drawn after the table top, here too; `crowded`: not what lies beside, where the next one sits. */
export const drawSeated = (s: Surface, look: Look, pose: Pose, x: number, y: number, frame: Frame, light: Light, clip?: Rect, crowded = false): void => {
  const pal = paletteOf(look, light);
  const shoulders = look.dungarees ? SHOULDERS_BIB : SHOULDERS;
  const f = (dx: number, dy: number, w: number, h: number, c: Pixel) => {
    let r = { x: x + dx, y: y + dy, w, h };
    if (clip) {
      const x0 = Math.max(r.x, clip.x);
      const y0 = Math.max(r.y, clip.y);
      r = { x: x0, y: y0, w: Math.min(r.x + r.w, clip.x + clip.w) - x0, h: Math.min(r.y + r.h, clip.y + clip.h) - y0 };
    }
    if (r.w > 0 && r.h > 0) fill(s, r.x, r.y, r.w, r.h, lit(c, light));
  };
  const paw = (dx: number, dy: number) => blit(s, ['.oo.', 'obbo', 'obBo'], x + dx, y + dy, pal, clip);
  if (pose === 'asleep') {
    blit(s, shoulders.slice(0, 6), x - 8, y - 4, pal, clip);
    head(s, look, x, y + 4, { ...frame, eyes: 'closed' }, pal, clip);
    // Arms folded under the chin.
    blit(s, mirrored(['..oooooooo', '.ojjjjjjjj', 'ojjjjjjjjj', '.ooooooooo']).map((r) => (look.dungarees ? r.replace(/j/g, 's') : r)), x - 10, y + 3, pal, clip);
    // A closed laptop beside.
    if (!crowded) f(-15, 1, 4, 4, hex('#4a4d55'));
    return;
  }
  blit(s, shoulders, x - 8, y - 8, pal, clip);
  head(s, look, x, y - 5, frame, pal, clip);
  if (pose === 'typing') {
    f(-7, -4, 14, 8, hex('#3b3e47'));
    f(-7, -4, 14, 1, hex('#8d95a3'));
    f(-7, -3, 1, 7, hex('#565b66'));
    f(-1, -1, 2, 2, hex('#aeb7c4'));
    f(-9, 4, 18, 1, hex('#23242a'));
    paw(-11, frame.step === 1 ? 0 : 1);
    paw(7, frame.step === 2 ? 0 : 1);
  } else if (pose === 'done') {
    // A mug held in both paws, and the finished sheet.
    const up = frame.step === 1 ? -3 : 0;
    f(-4, -5 + up, 8, 7, pal0(look));
    f(-3, -4 + up, 6, 5, hex('#c79a4b'));
    f(-3, -4 + up, 1, 5, hex('#e6c27c'));
    f(-3, -2 + up, 6, 1, hex('#efe6d3'));
    f(-3, -4 + up, 6, 1, hex('#5a3626'));
    paw(-7, -3 + up);
    paw(3, -3 + up);
    if (crowded) return;
    f(-16, 1, 8, 5, hex('#efe6d3'));
    f(-16, 6, 8, 1, hex('#8d7a5e'));
    f(-14, 3, 1, 1, hex('#3f7f4b'));
    f(-13, 4, 1, 1, hex('#3f7f4b'));
    f(-12, 3, 1, 1, hex('#3f7f4b'));
    f(-11, 2, 1, 1, hex('#3f7f4b'));
  } else {
    // An open book: reading, no claim about its work.
    f(-7, -3, 14, 7, hex('#7c4238'));
    f(-6, -4, 6, 1, hex('#e9dec7'));
    f(0, -4, 6, 1, hex('#e9dec7'));
    f(-1, -3, 1, 7, hex('#5c2f28'));
    if (frame.step === 1) f(0, -5, 3, 1, hex('#f5ecd8'));
    paw(-9, 0);
    paw(5, 0);
  }
};

/** Standing, `y` where the feet are. */
export const drawStanding = (s: Surface, look: Look, pose: Pose, x: number, y: number, frame: Frame, light: Light, clip?: Rect): void => {
  const pal = paletteOf(look, light);
  const top = y - 13;
  blit(s, LEGS, x - 7, y - 5, pal, clip);
  blit(s, look.dungarees ? TORSO_BIB : TORSO, x - 7, top, pal, clip);
  head(s, look, x, top + 2, frame, pal, clip);
  if (pose === 'hand-up') {
    const arm = ARM_UP[frame.step] ?? ARM_UP[0];
    blit(s, look.dungarees ? arm.map((r) => r.replace(/j/g, 's').replace(/J/g, 'S')) : arm, x + 5, top - 13, pal, clip);
  }
};
