/**
 * The same animals in one thin row above the list: a shelf along a wall.
 * Pure. The plan has the shape of a room's, so that the film (film.ts) and the
 * animals need to know nothing of it.
 */
import { copyRect, fill, hash, hex, Light, mix, parts, rgb, surface } from './pixels';
import type { RoomPlan } from './room-layout';
import { Ambience, daylight, Scene } from './scene';

/** Heads with their ears, a raised arm, and the shelf. */
export const ROW_ART_H = 32;
/** The back edge of the shelf. */
const SHELF_Y = 23;
const WIDEST = 30;

/**
 * Everybody keeps the place of the order given; a raised paw goes up where the
 * animal sits, so nobody moves. Closer together when they are many.
 */
export const planRow = (keys: readonly string[], cssW: number, scale: number): RoomPlan => {
  const w = Math.max(60, Math.floor(cssW / scale));
  const step = Math.min(WIDEST, (w - 30) / Math.max(1, keys.length - 1 || 1));
  const places = Object.fromEntries(keys.map((k, i) => [k, { x: Math.round(17 + i * step), y: SHELF_Y }]));
  return {
    w,
    h: ROW_ART_H,
    scale,
    tables: [],
    hatch: { x: 0, y: 0, w: 0, h: 0 },
    desk: { x: 0, y: SHELF_Y, w, h: ROW_ART_H - SHELF_Y },
    frontY: 0,
    chairs: places,
    places,
    frontSlot: step * scale,
    row: true,
  };
};

const WALL = hex('#2f3b40');
const WALL_DOT = hex('#38464b');
const SHELF = hex('#a9794f');
const SHELF_LIGHT = hex('#c2915f');
const SHELF_DARK = hex('#6b4730');

export const paintRow = (plan: RoomPlan, a: Ambience): Scene => {
  const s = surface(plan.w, plan.h);
  fill(s, 0, 0, plan.w, plan.h, WALL);
  for (let y = 2; y < SHELF_Y; y += 4) for (let x = (y % 8) + 1; x < plan.w; x += 8) fill(s, x, y, 1, 1, WALL_DOT);
  fill(s, 0, SHELF_Y, plan.w, plan.h - SHELF_Y, SHELF);
  for (let j = 1; j < 7; j++) {
    const v = hash(`row grain ${j}`);
    for (let x = -(v % 50); x < plan.w; x += 70 + (v % 40)) fill(s, x, SHELF_Y + j, 26 + ((v >> 6) % 24), 1, mix(SHELF, j % 2 ? SHELF_LIGHT : SHELF_DARK, 0.2));
  }
  fill(s, 0, plan.h - 2, plan.w, 1, SHELF_LIGHT);
  fill(s, 0, plan.h - 1, plan.w, 1, SHELF_DARK);

  const day = daylight(a.now);
  const ambient: Light = [0.62 + 0.2 * day, 0.58 + 0.22 * day, 0.7 + 0.1 * day];
  const lamps = [...a.lampOn].flatMap((k) => (plan.places[k] ? [plan.places[k]] : []));
  const lightAt = (x: number, y: number): Light => {
    let [r, g, b] = ambient;
    for (const l of lamps) {
      const d = ((x - l.x) / 17) ** 2 + ((y - l.y) / 13) ** 2;
      if (d >= 1) continue;
      const k = (1 - d) * (1 - d);
      r += 0.62 * k;
      g += 0.42 * k;
      b += 0.16 * k;
    }
    return [r, g, b];
  };
  const base = surface(plan.w, plan.h);
  copyRect(s, base, { x: 0, y: 0, w: plan.w, h: plan.h });
  for (let y = 0; y < plan.h; y++) {
    for (let x = 0; x < plan.w; x++) {
      const i = y * plan.w + x;
      const l = lightAt(x, y);
      const [r, g, b] = parts(s.px[i]);
      base.px[i] = rgb(r * l[0], g * l[1], b * l[2]);
    }
  }
  return { base, lightAt };
};
