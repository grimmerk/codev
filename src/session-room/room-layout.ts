/**
 * Where everybody is. Pure: from who is running and how large the space is to
 * tables, chairs and standing places, in art pixels.
 *
 * Every session keeps its chair, also while it stands somewhere else: when one
 * raises its hand, nobody else moves. Tables follow the project's name and
 * chairs the order given, so a change of state never moves the furniture.
 */
import type { Rect } from './pixels';

export type Stand = 'seat' | 'front' | 'hatch';

export interface LayoutPerson {
  key: string;
  project: string;
  stand: Stand;
  /** At the desk and at the hatch the smallest stands on the left. Chairs are given in the order of the list. */
  rank?: number;
}

export interface Table {
  project: string;
  x: number;
  /** The back edge of its top. */
  y: number;
  w: number;
  /** The people who sit there, left to right, whether they are at the table now or not. */
  keys: string[];
}

export interface Place {
  /** The middle of the animal. */
  x: number;
  /** For a chair: the back edge of the table top. For a standing place: where the feet are. */
  y: number;
}

export interface RoomPlan {
  w: number;
  h: number;
  /** CSS pixels for one art pixel. */
  scale: number;
  tables: Table[];
  /** The serving hatch in the back wall: where those stopped by a usage limit stand. */
  hatch: Rect;
  /** The user's own desk, at the front. */
  desk: Rect;
  /** Room for the words of those who stand at the desk: from this line down to their heads. */
  frontY: number;
  /** By key: the chair everybody has. */
  chairs: Record<string, Place>;
  /** By key: where they are now. */
  places: Record<string, Place>;
  /** CSS width each one at the desk has for its words. */
  frontSlot: number;
  /** The thin row above the list (row-scene.ts): who stands, stands behind the shelf. */
  row?: boolean;
}

export const WALL_H = 54;
/** Width of one chair at a table, and the table's ends. */
export const SEAT_W = 32;
const TABLE_END = 3;
const TABLE_GAP = 8;
/** From the back edge of one row of tables to the next: head, table top, front. */
export const ROW_H = 40;
/** The first table's back edge: heads in front of the panelling. */
const FIRST_ROW = WALL_H + 11;
const HATCH_W = 34;
const DESK_H = 17;
/** Of an animal at the desk, what shows above its top. */
export const FRONT_BODY = 27;
/** CSS height of the words above a head. */
export const BUBBLE_CSS = 44;
const SIDE = 6;

export const SCALES = [5, 4.5, 4, 3.5, 3, 2.5, 2, 1.5] as const;

interface Row {
  tables: { project: string; keys: string[] }[];
  w: number;
}

const tableW = (seats: number): number => seats * SEAT_W + 2 * TABLE_END;

/**
 * The tables in rows. `whole`: a project's table is cut only when no row could
 * hold it. Otherwise it goes on in the next row whenever a row is full, which
 * needs fewer rows.
 */
const rowsOf = (people: readonly LayoutPerson[], width: number, firstWidth: number, whole: boolean): Row[] => {
  const byProject = new Map<string, string[]>();
  for (const p of people) byProject.set(p.project, [...(byProject.get(p.project) ?? []), p.key]);
  const seatsIn = (w: number) => Math.max(0, Math.floor((w - 2 * TABLE_END) / SEAT_W));
  const rows: Row[] = [{ tables: [], w: 0 }];
  for (const [project, keys] of [...byProject].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    let rest = keys;
    while (rest.length) {
      const row = rows[rows.length - 1];
      const gap = row.tables.length ? TABLE_GAP : 0;
      const free = seatsIn((rows.length === 1 ? firstWidth : width) - row.w - gap);
      const most = Math.max(1, seatsIn(width));
      // An empty row takes what it can, so that this ends also in a very narrow room.
      const emptyRow = row.tables.length === 0 && rows.length > 1;
      const enough = whole ? free >= Math.min(rest.length, most) : free >= Math.min(rest.length, 2);
      if (!enough && !emptyRow) {
        rows.push({ tables: [], w: 0 });
        continue;
      }
      const take = rest.slice(0, Math.max(1, Math.min(free, most)));
      rest = rest.slice(take.length);
      row.w += gap + tableW(take.length);
      row.tables.push({ project, keys: take });
    }
  }
  return rows.filter((r, i) => r.tables.length || i === 0);
};

const planAt = (people: readonly LayoutPerson[], cssW: number, cssH: number, scale: number, whole: boolean): RoomPlan => {
  const w = Math.max(120, Math.floor(cssW / scale));
  const inner = w - 2 * SIDE;
  const standing = (at: Stand) => people.filter((p) => p.stand === at).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  const atHatch = standing('hatch');
  const atFront = standing('front');
  // The same width whether anybody stands there or not, or the tables would
  // move whenever one is stopped. Many stand closer together.
  const hatchW = Math.max(HATCH_W + 10, Math.min(96, Math.floor(inner * 0.2)));
  const rows = rowsOf(people, inner, inner - hatchW - 6, whole);
  const bubble = Math.ceil(BUBBLE_CSS / scale);
  const frontH = bubble + FRONT_BODY + DESK_H;
  const lastRow = FIRST_ROW + (rows.length - 1) * ROW_H;
  const need = lastRow + 20 + frontH;
  const h = Math.max(need, Math.floor(cssH / scale));
  // Space that is left goes between the rows, up to a point; the rest is floor before the desk.
  const spare = Math.min(24, Math.floor((h - need) / (rows.length + 1)));

  const tables: Table[] = [];
  const chairs: Record<string, Place> = {};
  rows.forEach((row, i) => {
    const y = FIRST_ROW + Math.min(8, spare) + i * (ROW_H + spare);
    const free = (i === 0 ? inner - hatchW - 6 : inner) - row.w;
    let x = SIDE + Math.floor(free / 2);
    for (const t of row.tables) {
      const table: Table = { project: t.project, x, y, w: tableW(t.keys.length), keys: t.keys };
      tables.push(table);
      t.keys.forEach((k, n) => {
        chairs[k] = { x: x + TABLE_END + n * SEAT_W + SEAT_W / 2, y };
      });
      x += table.w + TABLE_GAP;
    }
  });

  const hatch: Rect = { x: w - SIDE - Math.floor((hatchW + HATCH_W) / 2), y: 13, w: HATCH_W, h: 26 };
  const places: Record<string, Place> = { ...chairs };
  const line = (n: number, from: number, to: number, max: number) => {
    const step = Math.min(max, n > 1 ? (to - from) / (n - 1) : 0);
    const start = (from + to) / 2 - (step * (n - 1)) / 2;
    return (i: number) => Math.round(start + i * step);
  };
  const hatchX = line(atHatch.length, w - SIDE - hatchW + 10, w - SIDE - 10, 17);
  // Up to three ranks: in one line of heads the second of three is hidden.
  const ranks = atHatch.length > 6 ? 3 : 2;
  atHatch.forEach((p, i) => {
    places[p.key] = { x: hatchX(i), y: WALL_H + 9 + (i % ranks) * 5 };
  });
  const slot = inner / Math.max(1, atFront.length);
  const frontX = line(atFront.length, SIDE + slot / 2, w - SIDE - slot / 2, 84);
  atFront.forEach((p, i) => {
    places[p.key] = { x: frontX(i), y: h - DESK_H + 5 };
  });
  const deskW = Math.min(inner, Math.max(130, Math.round(inner * 0.62), atFront.length > 1 ? frontX(atFront.length - 1) - frontX(0) + 44 : 0));
  return {
    w,
    h,
    scale,
    tables,
    hatch,
    desk: { x: Math.floor((w - deskW) / 2), y: h - DESK_H, w: deskW, h: DESK_H },
    frontY: h - frontH,
    chairs,
    places,
    frontSlot: Math.min(slot, 84) * scale,
  };
};

/** The largest scale at which everybody fits; at the smallest one the room grows and scrolls. */
export const layoutRoom = (people: readonly LayoutPerson[], cssW: number, cssH: number, scales: readonly number[] = SCALES): RoomPlan => {
  for (const scale of scales) {
    for (const whole of [true, false]) {
      const plan = planAt(people, cssW, cssH, scale, whole);
      if (plan.h * scale <= cssH) return plan;
    }
  }
  return planAt(people, cssW, cssH, scales[scales.length - 1], false);
};
