/**
 * The animals in motion. Time comes in ticks, three a second; most ticks
 * change a few animals only, and just their part of the picture is painted
 * again. Pure: `step` paints into the film's own surface and says where.
 */
import type { Species } from './animals';
import { copyRect, dot, fill, hash, hex, intersects, lit, mix, Rect, surface, Surface } from './pixels';
import { drawSeated, drawStanding, Frame, Look, Pose } from './people';
import type { Place, RoomPlan } from './room-layout';
import type { Scene } from './scene';

export const TICK_MS = 333;

export interface Actor {
  key: string;
  pose: Pose;
  look: Look;
  /** Its terminal is closed: nobody can type to it any more. Drawn half there. */
  ghost?: boolean;
  /** A search leaves it out: it stays where it is, in the dark. */
  dim?: boolean;
}

/**
 * What an animal looks like at a tick. Each one has a rhythm of its own (from
 * its key): a room where all blink together is a machine.
 */
export const frameOf = (pose: Pose, seed: number, tick: number): Frame => {
  const t = tick + (seed % 97);
  // A blink of one tick, every four to seven seconds.
  const blink = t % (13 + (seed % 9)) === 0;
  const eyes = blink ? 'closed' : 'open';
  switch (pose) {
    case 'typing': {
      // A burst, then a look at the screen.
      const beat = t % (19 + (seed % 7));
      const pause = beat > 13;
      return { bob: pause ? 0 : ((beat >> 2) & 1) as 0 | 1, eyes, step: pause ? 0 : 1 + (beat & 1) };
    }
    case 'hand-up': {
      // Mostly still, now and then a wave: it asks, it does not nag.
      const beat = t % (17 + (seed % 5));
      const step = beat < 6 ? [1, 2, 1, 2, 1, 0][beat] : 0;
      return { bob: step === 2 ? 1 : 0, eyes, step };
    }
    case 'asleep':
      // Breath: four seconds. The z goes with every other one.
      return { bob: (t % 12 < 6 ? 0 : 1) as 0 | 1, eyes: 'closed', step: Math.floor((t % 24) / 3) };
    case 'done':
      // A sip now and then.
      return t % 29 < 5 ? { bob: 0, eyes: 'closed', step: 1 } : { bob: 0, eyes, step: 0 };
    case 'stopped':
      // A sigh.
      return { bob: t % 23 < 3 ? 1 : 0, eyes: blink ? 'closed' : 'half', step: 0 };
    default:
      return { bob: 0, eyes, step: t % 27 === 0 ? 1 : 0 };
  }
};

/** In the thin row, those that stand do so a little lower: the shelf hides their legs. */
const standingPlace = (a: Actor, plan: RoomPlan): Place => {
  const p = plan.places[a.key];
  return plan.row && (a.pose === 'hand-up' || a.pose === 'stopped') ? { x: p.x, y: p.y + 6 } : p;
};

/** Everything that can be painted for one animal. Tall enough for ears, a raised arm and a z. */
export const boundsOf = (a: Actor, plan: RoomPlan): Rect => {
  const p = standingPlace(a, plan);
  return a.pose === 'hand-up' || a.pose === 'stopped'
    ? { x: p.x - 12, y: p.y - 34, w: 28, h: 35 }
    : { x: p.x - 16, y: p.y - 27, w: 33, h: 36 };
};

export const drawActor = (s: Surface, a: Actor, plan: RoomPlan, scene: Scene, frame: Frame, clip: Rect): void => {
  const { x, y } = standingPlace(a, plan);
  // Their own light: the lamp beside, a little from the screen.
  const at = scene.lightAt(x, y - 6);
  const lift = a.pose === 'typing' ? 0.12 : 0.06;
  const k = a.dim ? 0.38 : 1;
  const light = [Math.min(1.12, at[0] + lift) * k, Math.min(1.08, at[1] + lift) * k, Math.min(1.02, at[2] + lift) * k] as const;
  if (a.pose === 'hand-up' || a.pose === 'stopped') {
    // Those at the user's desk stand behind it.
    const below = a.pose === 'hand-up' || plan.row ? Math.min(clip.y + clip.h, plan.desk.y) : clip.y + clip.h;
    drawStanding(s, a.look, a.pose, x, y, frame, light, { ...clip, h: below - clip.y });
    return;
  }
  drawSeated(s, a.look, a.pose, x, y, frame, light, clip, plan.row);
  const put = (dx: number, dy: number, w: number) => {
    const c = lit(mix(hex('#efe6d3'), hex('#8fa0b4'), 0.25), light);
    for (let i = 0; i < w; i++) {
      const xx = x + dx + i;
      if (xx >= clip.x && xx < clip.x + clip.w && y + dy >= clip.y && y + dy < clip.y + clip.h) dot(s, xx, y + dy, c);
    }
  };
  if (a.pose === 'asleep' && frame.step >= 2 && frame.step < 7) {
    // A z that rises and grows.
    const n = frame.step - 2;
    const zx = 9 + (n >> 1);
    const zy = -9 - n * 2;
    const size = n < 2 ? 3 : 4;
    put(zx, zy, size);
    for (let j = 1; j < size - 1; j++) put(zx + size - 1 - j, zy + j, 1);
    put(zx, zy + size - 1, size);
  }
};

export interface Film {
  now: Surface;
  /** Paints what changed since the last step; the parts of `now` that are new. */
  step: (tick: number) => Rect[];
}

/** Half of the pixels, in a checkerboard: what is behind shows through. */
const veil = (now: Surface, base: Surface, r: Rect): void => {
  for (let y = Math.max(0, r.y); y < Math.min(now.h, r.y + r.h); y++) {
    for (let x = Math.max(0, r.x); x < Math.min(now.w, r.x + r.w); x++) {
      const i = y * now.w + x;
      if ((x + y) % 2 === 0) now.px[i] = base.px[i];
    }
  }
};

export const createFilm = (plan: RoomPlan, scene: Scene, actors: readonly Actor[]): Film => {
  const now = surface(plan.w, plan.h);
  copyRect(scene.base, now, { x: 0, y: 0, w: plan.w, h: plan.h });
  // From the back to the front.
  const order = actors
    .filter((a) => plan.places[a.key])
    .map((a) => ({ a, seed: hash(a.key), box: boundsOf(a, plan), frame: null as Frame | null, shown: '' }))
    .sort((p, q) => plan.places[p.a.key].y - plan.places[q.a.key].y);
  const step = (tick: number): Rect[] => {
    const dirty: Rect[] = [];
    for (const o of order) {
      const frame = frameOf(o.a.pose, o.seed, tick);
      const shown = `${frame.bob}${frame.eyes}${frame.step}`;
      if (shown === o.shown) continue;
      o.frame = frame;
      o.shown = shown;
      dirty.push(o.box);
    }
    for (const r of dirty) {
      copyRect(scene.base, now, r);
      for (const o of order) {
        if (!intersects(r, o.box)) continue;
        drawActor(now, o.a, plan, scene, o.frame as Frame, r);
        if (o.a.ghost) {
          const x = Math.max(r.x, o.box.x);
          const y = Math.max(r.y, o.box.y);
          veil(now, scene.base, { x, y, w: Math.min(r.x + r.w, o.box.x + o.box.w) - x, h: Math.min(r.y + r.h, o.box.y + o.box.h) - y });
        }
      }
    }
    return dirty;
  };
  return { now, step };
};

export type { Species };
