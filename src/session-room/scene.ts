/**
 * The room without its animals: wall, windows, tables, the user's desk, and
 * the light. Pure. It is painted again only when something in it changes: a
 * lamp, a table, the minute on the clock.
 */
import { blit, copyRect, dot, fill, hash, hex, Light, mix, parts, Pixel, Rect, rgb, surface, Surface } from './pixels';
import { RoomPlan, WALL_H } from './room-layout';

/** What the scene shows besides the furniture; all of it from the clock and from facts about the sessions. */
export interface Ambience {
  now: Date;
  /** Chairs whose lamp is on: the session works. */
  lampOn: ReadonlySet<string>;
  /** Chairs with a plant, by how many days the session has run. */
  days: Readonly<Record<string, number>>;
  /** Somebody stands at the hatch. */
  hatchClosed: boolean;
  /** Nobody needs the user. */
  quiet: boolean;
}

const C = {
  wallTop: hex('#3c4a50'),
  wallLow: hex('#46565b'),
  panel: hex('#6a4a37'),
  panelLight: hex('#80593f'),
  panelDark: hex('#4d3529'),
  floor: hex('#7d5b43'),
  floorDark: hex('#75543e'),
  floorLight: hex('#84614a'),
  floorSeam: hex('#644735'),
  table: hex('#a9794f'),
  tableLight: hex('#c2915f'),
  tableDark: hex('#7c5538'),
  tableFront: hex('#6b4730'),
  tableSeam: hex('#543624'),
  desk: hex('#7a4b35'),
  deskLight: hex('#9a6444'),
  deskDark: hex('#4f2f24'),
  frame: hex('#d8c6a4'),
  frameDark: hex('#a48f6d'),
  brass: hex('#c79a4b'),
  ink: hex('#1d1a20'),
  paper: hex('#efe6d3'),
  rug: hex('#7a3b38'),
  rugLight: hex('#93523f'),
  rugCream: hex('#bfa67f'),
  leaf: hex('#5e8a4e'),
  leafDark: hex('#3f6540'),
  pot: hex('#b5673f'),
  chair: hex('#5b3d2d'),
};

/** How light it is outside: 0 at night, 1 by day, with an hour of dusk on each side. */
export const daylight = (now: Date): number => {
  const h = now.getHours() + now.getMinutes() / 60;
  // The sun of a temperate year: up from 5:00 to 19:00 in June, 7:00 to 17:00 in December.
  const month = now.getMonth() + now.getDate() / 31;
  const half = 6 + Math.cos(((month - 5.7) / 12) * 2 * Math.PI);
  const d = half - Math.abs(h - 12);
  return Math.max(0, Math.min(1, d / 1.5 + 0.5));
};

const SKY: [number, Pixel, Pixel][] = [
  [0, hex('#141a33'), hex('#27325a')],
  [0.35, hex('#3a3b66'), hex('#c4705a')],
  [0.6, hex('#6f7fae'), hex('#f0b27a')],
  [1, hex('#7fb0cf'), hex('#cfe3e4')],
];
const skyAt = (light: number): [Pixel, Pixel] => {
  const i = Math.max(1, SKY.findIndex(([t]) => t >= light));
  const [t0, a0, b0] = SKY[i - 1];
  const [t1, a1, b1] = SKY[i];
  const t = (light - t0) / (t1 - t0);
  return [mix(a0, a1, t), mix(b0, b1, t)];
};

/** 0 new, 0.5 full. */
export const moonPhase = (now: Date): number => {
  const days = (now.getTime() - Date.UTC(2000, 0, 6, 18, 14)) / 86_400_000;
  return (((days / 29.530588853) % 1) + 1) % 1;
};

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

const drawWindow = (s: Surface, x: number, y: number, w: number, h: number, now: Date, index: number, of: number): void => {
  const light = daylight(now);
  const [top, low] = skyAt(light);
  fill(s, x - 2, y - 2, w + 4, h + 4, C.frame);
  fill(s, x - 2, y + h + 2, w + 4, 1, C.frameDark);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const t = (j + (BAYER[(j & 3) * 4 + (i & 3)] / 16 - 0.5) * 3) / h;
      const step = Math.round(Math.max(0, Math.min(1, t)) * 6) / 6;
      dot(s, x + i, y + j, mix(top, low, step));
    }
  }
  if (light < 0.4) {
    for (let n = 0; n < 7; n++) {
      const v = hash(`star ${index} ${n}`);
      dot(s, x + (v % w), y + ((v >> 8) % Math.floor(h * 0.6)), mix(top, hex('#fff6dc'), 0.45 + (n % 3) * 0.2));
    }
  }
  // The sun or the moon in the window it has reached: it goes from left to right.
  const hour = now.getHours() + now.getMinutes() / 60;
  const across = light > 0.5 ? (hour - 6) / 12 : ((hour + 6) % 24) / 12;
  const pane = across * of - index;
  if (pane > 0 && pane < 1) {
    const cx = x + Math.round(pane * w);
    const cy = y + Math.round(h * (0.62 - Math.sin(Math.max(0, Math.min(1, across)) * Math.PI) * 0.4));
    const phase = moonPhase(now);
    for (let j = -3; j <= 3; j++) {
      for (let i = -3; i <= 3; i++) {
        if (i * i + j * j > 11 || cx + i < x || cx + i >= x + w || cy + j < y || cy + j >= y + h) continue;
        if (light > 0.5) dot(s, cx + i, cy + j, hex('#fff1c2'));
        else {
          // The lit side of the real moon of that day.
          const edge = Math.cos(phase * 2 * Math.PI) * Math.sqrt(Math.max(0, 11 - j * j));
          const on = phase < 0.5 ? i > edge : i < -edge;
          dot(s, cx + i, cy + j, on ? hex('#f3ead0') : mix(top, hex('#f3ead0'), 0.12));
        }
      }
    }
  }
  // Roofs and a tree, and what the season does to them.
  const month = now.getMonth();
  const far = mix(low, hex('#0d1120'), 0.5 + 0.2 * (1 - light));
  const near = mix(low, hex('#0b0e19'), 0.75);
  for (let i = 0; i < w; i++) {
    const v = hash(`roof ${index} ${Math.floor((i + index * 5) / 7)}`);
    const ridge = 4 + (v % 5) + (3 - Math.abs(((i + index * 5) % 7) - 3)) * (v & 8 ? 1 : 0);
    fill(s, x + i, y + h - ridge, 1, ridge, far);
    if (month === 11 || month < 2) dot(s, x + i, y + h - ridge, mix(far, hex('#cfdae6'), 0.3 + 0.3 * light));
  }
  if (light < 0.55) {
    for (let n = 0; n < 5; n++) {
      const v = hash(`light ${index} ${n}`);
      if (v % 24 > (hour > 17 ? 23 - (hour - 17) : hour < 5 ? 5 : 16)) continue;
      dot(s, x + 1 + (v % (w - 2)), y + h - 2 - ((v >> 7) % 3), hex('#ffcf7a'));
    }
  }
  if (index % 2 === 0) {
    const tx = x + w - 6;
    fill(s, tx, y + h - 9, 1, 9, near);
    if (month === 11 || month < 2) blit(s, BARE_TREE, tx - 4, y + h - 15, { n: near }, { x, y, w, h });
    const crown = month === 11 || month < 2 ? null : month < 4 ? hex('#e0a9b4') : month < 8 ? hex('#5e8a4e') : hex('#c07a3c');
    for (let j = -4; crown && j <= 3; j++) {
      for (let i = -5; i <= 5; i++) {
        const r = i * i * 0.8 + j * j * 1.5;
        if (tx + i < x || tx + i >= x + w || r >= 17 + (hash(`leaf ${i} ${j}`) % 6)) continue;
        dot(s, tx + i, y + h - 11 + j, mix(crown, near, 0.25 + 0.5 * (1 - light) + (i > 1 ? 0.15 : 0)));
      }
    }
  }
  // Bars, a sill, a hint of glass.
  fill(s, x + Math.floor(w / 2), y, 1, h, C.frame);
  fill(s, x, y + Math.floor(h * 0.42), w, 1, C.frame);
  fill(s, x - 4, y + h + 3, w + 8, 2, C.frame);
  fill(s, x - 4, y + h + 5, w + 8, 1, C.frameDark);
};

const BOOKS = ['#8d3f38', '#c79a4b', '#4d6a6d', '#d9c39a', '#5b6b45', '#9a6444', '#3f4a63'].map(hex);

const drawShelf = (s: Surface, x: number, y: number, w: number): void => {
  for (const row of [0, 14]) {
    let i = 1;
    while (i < w - 3) {
      const v = hash(`book ${x} ${row} ${i}`);
      const bw = 2 + (v % 2);
      const bh = 7 + ((v >> 4) % 4);
      if (v % 9 === 0) i += 2;
      else {
        const c = BOOKS[(v >> 8) % BOOKS.length];
        fill(s, x + i, y + 11 + row - bh, bw, bh, c);
        fill(s, x + i, y + 11 + row - bh, 1, bh, mix(c, hex('#fff3dc'), 0.18));
        if (bw > 2) fill(s, x + i, y + 13 + row - bh, bw, 1, mix(c, hex('#fff3dc'), 0.4));
      }
      i += bw;
    }
    fill(s, x, y + 11 + row, w, 2, C.panelLight);
    fill(s, x, y + 13 + row, w, 1, C.panelDark);
  }
};

const drawClock = (s: Surface, cx: number, cy: number, now: Date): void => {
  for (let j = -6; j <= 6; j++) {
    for (let i = -6; i <= 6; i++) {
      const r = i * i + j * j;
      if (r <= 41) dot(s, cx + i, cy + j, r > 27 ? (i + j < 0 ? C.brass : mix(C.brass, C.ink, 0.35)) : C.paper);
    }
  }
  const hand = (turn: number, length: number, c: Pixel) => {
    for (let r = 0; r <= length; r++) dot(s, cx + Math.round(Math.sin(turn * 2 * Math.PI) * r), cy - Math.round(Math.cos(turn * 2 * Math.PI) * r), c);
  };
  hand(now.getMinutes() / 60, 4, mix(C.ink, C.paper, 0.35));
  hand(((now.getHours() % 12) + now.getMinutes() / 60) / 12, 3, C.ink);
};

const drawHatch = (s: Surface, r: Rect, closed: boolean): void => {
  fill(s, r.x - 3, r.y - 3, r.w + 6, r.h + 6, C.panelDark);
  fill(s, r.x - 2, r.y - 2, r.w + 4, r.h + 4, C.panelLight);
  if (closed) {
    for (let j = 0; j < r.h; j++) fill(s, r.x, r.y + j, r.w, 1, j % 3 === 2 ? hex('#4c5a55') : j % 3 === 0 ? hex('#7f918a') : hex('#6c7f78'));
    fill(s, r.x + r.w / 2 - 2, r.y + r.h - 3, 4, 1, C.brass);
  } else {
    fill(s, r.x, r.y, r.w, r.h, hex('#3a2a24'));
    fill(s, r.x, r.y + 9, r.w, 1, C.panelLight);
    // A tea urn, cups, and jars.
    fill(s, r.x + 4, r.y + 12, 7, 11, C.brass);
    fill(s, r.x + 4, r.y + 12, 2, 11, mix(C.brass, C.paper, 0.4));
    fill(s, r.x + 6, r.y + 10, 3, 2, C.brass);
    fill(s, r.x + 11, r.y + 19, 2, 1, C.brass);
    for (let i = 0; i < 3; i++) fill(s, r.x + 16 + i * 6, r.y + 20, 4, 3, i === 1 ? hex('#4d6a6d') : C.paper);
    for (let i = 0; i < 4; i++) fill(s, r.x + 4 + i * 7, r.y + 4, 5, 5, BOOKS[(i * 3 + 1) % BOOKS.length]);
  }
  fill(s, r.x - 4, r.y + r.h, r.w + 8, 3, C.tableLight);
  fill(s, r.x - 4, r.y + r.h + 3, r.w + 8, 1, C.tableDark);
};

/** Lights on a string, from the week before Christmas to Twelfth Night. */
export const festive = (now: Date): boolean =>
  (now.getMonth() === 11 && now.getDate() >= 18) || (now.getMonth() === 0 && now.getDate() <= 6);

const LAMP_ON = hex('#ffd58a');

/** The lamp at a chair: its shade is lit or not, so it reads also without colour. */
const drawLamp = (s: Surface, x: number, y: number, on: boolean): void => {
  fill(s, x, y - 1, 1, 6, C.brass);
  fill(s, x - 1, y + 4, 3, 1, mix(C.brass, C.ink, 0.35));
  const shade = on ? LAMP_ON : hex('#5a6b60');
  fill(s, x - 1, y - 6, 3, 1, shade);
  fill(s, x - 2, y - 5, 5, 2, on ? mix(LAMP_ON, hex('#fff6dc'), 0.5) : shade);
  fill(s, x - 3, y - 3, 7, 2, on ? hex('#f0b45c') : mix(shade, C.ink, 0.25));
};

const drawPlant = (s: Surface, x: number, y: number, days: number): void => {
  fill(s, x - 2, y + 1, 5, 3, C.pot);
  fill(s, x - 2, y + 1, 5, 1, mix(C.pot, C.paper, 0.25));
  const grown = days >= 7 ? 3 : days >= 3 ? 2 : 1;
  for (let n = 0; n < grown; n++) {
    fill(s, x, y - 1 - n * 2, 1, 2, C.leafDark);
    dot(s, x - 1, y - 1 - n * 2, C.leaf);
    dot(s, x - 2, y - 2 - n * 2, C.leaf);
    dot(s, x + 1, y - 2 - n * 2, C.leaf);
    dot(s, x + 2, y - 3 - n * 2, C.leaf);
  }
  if (days >= 7) {
    fill(s, x - 1, y - 8, 3, 1, hex('#e8a24a'));
    dot(s, x, y - 9, hex('#e8a24a'));
    dot(s, x, y - 8, hex('#fff1c2'));
  }
};

export const TABLE_TOP = 8;
export const TABLE_FRONT = 9;
const lampX = (chairX: number): number => chairX + 13;

/** A cat, curled up on the user's desk while nobody needs anything. */
const CAT = [
  '..o...o...........',
  '.oco.oco..ooooo...',
  '.occooccooccdccoo.',
  '.occcccccocdccdcco',
  'occoocooccodccdcco',
  'ocwwcnwwccocccccco',
  '.owwwwwwoccccccwwo',
  '..ooooooooooooooo.',
];

/** A tree in winter, on the roofs outside. */
const BARE_TREE = ['n...n...n', '.n.n.n.n.', '..nn.nn..', 'n..nnn..n', '.nn.n.nn.', '...nnn...', '....n....', '....n....', '....n....'];

export interface Scene {
  /** Everything behind and under the animals, lit. */
  base: Surface;
  /** The light at one place, for the animal that is there. */
  lightAt: (x: number, y: number) => Light;
}

interface Glow {
  x: number;
  y: number;
  rx: number;
  ry: number;
  c: Light;
}

const paintFlat = (plan: RoomPlan, a: Ambience): Surface => {
  const s = surface(plan.w, plan.h);
  // Wall, picture rail, panelling.
  fill(s, 0, 0, plan.w, WALL_H, C.wallTop);
  for (let y = 0; y < 38; y++) for (let x = (y % 8 < 4 ? 2 : 6); x < plan.w; x += 8) if (y % 4 === 0) dot(s, x, y, C.wallLow);
  fill(s, 0, 40, plan.w, WALL_H - 40, C.panel);
  fill(s, 0, 40, plan.w, 1, C.panelLight);
  fill(s, 0, 41, plan.w, 1, C.panelDark);
  for (let x = 4; x < plan.w; x += 14) {
    fill(s, x, 44, 10, 7, C.panelDark);
    fill(s, x + 1, 45, 9, 6, mix(C.panel, C.panelLight, 0.35));
  }
  fill(s, 0, WALL_H - 1, plan.w, 1, C.panelDark);

  // Along the wall, as many as fit left of the hatch: window, shelf, window, clock …
  const wallEnd = plan.hatch.x - 8;
  const windows: number[] = [];
  const shelves: number[] = [];
  const winW = 26;
  const unit = winW + 40;
  const n = Math.max(1, Math.floor((wallEnd - 4) / unit));
  const pad = Math.max(6, Math.floor((wallEnd - n * unit) / 2) + 4);
  for (let i = 0; i < n; i++) {
    windows.push(pad + i * unit);
    if (pad + i * unit + winW + 34 < wallEnd) shelves.push(pad + i * unit + winW + 7);
  }
  windows.forEach((x, i) => drawWindow(s, x, 6, winW, 25, a.now, i, windows.length));
  shelves.forEach((x, i) => {
    if (i === Math.floor(shelves.length / 2)) {
      drawClock(s, x + 13, 13, a.now);
      // A framed drawing under the clock.
      fill(s, x + 5, 24, 16, 12, C.frameDark);
      fill(s, x + 6, 25, 14, 10, C.paper);
      fill(s, x + 7, 31, 12, 3, C.leaf);
      fill(s, x + 9, 28, 4, 3, C.rugLight);
    } else drawShelf(s, x, 8, 26);
  });
  if (festive(a.now)) {
    for (let x = 0; x < wallEnd; x++) {
      const y = 2 + Math.round(Math.sin(((x % 33) / 33) * Math.PI) * 3);
      dot(s, x, y, hex('#2c3a34'));
      if (x % 6 === 3) dot(s, x, y + 1, [hex('#ffcf7a'), hex('#e0705a'), hex('#8fc08a'), hex('#8ec4d8')][(x / 6 | 0) % 4]);
    }
  }
  drawHatch(s, plan.hatch, a.hatchClosed);

  // Floor: planks, each a little different.
  for (let y = WALL_H; y < plan.h; y += 6) {
    const row = (y - WALL_H) / 6;
    for (let x = -(hash(`row ${row}`) % 40); x < plan.w; ) {
      const v = hash(`plank ${row} ${x}`);
      const len = 34 + (v % 26);
      const c = [C.floor, C.floorDark, C.floorLight, C.floor][(v >> 6) % 4];
      fill(s, x, y, len, 6, c);
      fill(s, x + 4 + ((v >> 9) % 10), y + 2 + ((v >> 12) % 2), 6 + ((v >> 14) % 9), 1, mix(c, C.floorSeam, 0.28));
      fill(s, x + len - 1, y, 1, 6, C.floorSeam);
      x += len;
    }
    fill(s, 0, y + 5, plan.w, 1, mix(C.floorSeam, C.floorDark, 0.45));
  }
  // The wall's shadow on the floor.
  for (let y = 0; y < 5; y++) for (let x = 0; x < plan.w; x++) {
    const i = (WALL_H + y) * plan.w + x;
    s.px[i] = mix(s.px[i], C.ink, 0.42 - y * 0.08);
  }

  // The rug before the user's desk.
  const rug: Rect = { x: plan.desk.x + 14, y: plan.desk.y - 15, w: plan.desk.w - 28, h: 18 };
  for (let j = 0; j < rug.h; j++) {
    for (let i = 0; i < rug.w; i++) {
      const edge = Math.min(i, rug.w - 1 - i, j);
      const lattice = (i + j) % 10 === 0 || (i - j + 1000) % 10 === 0;
      const c = edge === 0 ? C.rugCream : edge < 3 ? C.rug : edge === 3 ? C.rugCream : lattice ? C.rugLight : (i % 10 === 5 && j % 10 === 5) ? C.rugCream : C.rug;
      dot(s, rug.x + i, rug.y + j, mix(c, C.floorDark, (i * 7 + j * 3) % 5 === 0 ? 0.2 : 0.08));
    }
  }
  return s;
};

/** What stands in front of the seated animals' laps: drawn into the base, the animals above it. */
const paintTables = (s: Surface, plan: RoomPlan, a: Ambience): void => {
  for (const t of plan.tables) {
    // Chair backs, behind everybody.
    for (const k of t.keys) {
      const c = plan.chairs[k];
      fill(s, c.x - 8, c.y - 9, 16, 10, C.chair);
      fill(s, c.x - 7, c.y - 8, 14, 1, mix(C.chair, C.tableLight, 0.45));
      fill(s, c.x - 4, c.y - 6, 8, 5, mix(C.chair, C.ink, 0.4));
    }
    const front = t.y + TABLE_TOP;
    // Shadow, legs, front board, top.
    for (let j = 0; j < 4; j++) for (let i = -1; i < t.w + 3; i++) {
      const p = (front + TABLE_FRONT + j) * s.w + t.x + i;
      if (p < s.px.length) s.px[p] = mix(s.px[p], C.ink, 0.4 - j * 0.09);
    }
    fill(s, t.x + 1, front, t.w - 2, TABLE_FRONT, C.tableFront);
    fill(s, t.x + 1, front, t.w - 2, 1, C.tableSeam);
    fill(s, t.x + 1, front + TABLE_FRONT - 1, t.w - 2, 1, C.tableSeam);
    fill(s, t.x + 1, front, 2, TABLE_FRONT + 2, C.tableDark);
    fill(s, t.x + t.w - 3, front, 2, TABLE_FRONT + 2, C.tableDark);
    fill(s, t.x, t.y, t.w, TABLE_TOP, C.table);
    fill(s, t.x, t.y, t.w, 1, C.tableDark);
    for (let j = 1; j < TABLE_TOP - 1; j++) {
      const v = hash(`grain ${t.project} ${j}`);
      fill(s, t.x + 3 + (v % 9), t.y + j, Math.floor(t.w * 0.3) + ((v >> 5) % 20), 1, mix(C.table, j % 2 ? C.tableLight : C.tableDark, 0.22));
    }
    fill(s, t.x, t.y + TABLE_TOP - 1, t.w, 1, C.tableLight);
    for (const k of t.keys) {
      const c = plan.chairs[k];
      drawLamp(s, lampX(c.x), t.y + 1, a.lampOn.has(k));
      if ((a.days[k] ?? 0) >= 1) drawPlant(s, c.x - 13, t.y + 1, a.days[k]);
    }
  }
};

const paintDesk = (s: Surface, plan: RoomPlan, a: Ambience): void => {
  const d = plan.desk;
  fill(s, d.x, d.y, d.w, d.h, C.desk);
  fill(s, d.x, d.y, d.w, 1, C.deskLight);
  fill(s, d.x + 1, d.y + 1, d.w - 2, 1, mix(C.desk, C.deskLight, 0.5));
  for (let j = 3; j < d.h; j++) {
    const v = hash(`desk ${j}`);
    if (j % 2) fill(s, d.x + (v % 30), d.y + j, Math.floor(d.w * 0.4) + (v >> 6) % 40, 1, mix(C.desk, j % 4 === 1 ? C.deskLight : C.deskDark, 0.22));
  }
  fill(s, d.x, d.y, 1, d.h, C.deskDark);
  fill(s, d.x + d.w - 1, d.y, 1, d.h, C.deskDark);
  // A blotter with a sheet, a pen, a cup.
  const mid = d.x + Math.floor(d.w / 2);
  fill(s, mid - 20, d.y + 5, 40, 11, hex('#3f5a4c'));
  fill(s, mid - 20, d.y + 5, 40, 1, hex('#56735f'));
  fill(s, mid - 9, d.y + 7, 17, 8, C.paper);
  for (let j = 0; j < 3; j++) fill(s, mid - 7, d.y + 9 + j * 2, 9 + ((j * 5) % 5), 1, hex('#9a9282'));
  fill(s, mid + 11, d.y + 7, 1, 7, C.brass);
  fill(s, d.x + 14, d.y + 6, 7, 6, hex('#4d6a6d'));
  fill(s, d.x + 14, d.y + 6, 7, 2, hex('#6d4630'));
  fill(s, d.x + 21, d.y + 8, 2, 3, hex('#4d6a6d'));
  // The banker's lamp, always lit.
  const lx = d.x + d.w - 24;
  fill(s, lx + 6, d.y - 2, 2, 10, C.brass);
  fill(s, lx + 3, d.y + 8, 8, 2, mix(C.brass, C.ink, 0.25));
  fill(s, lx, d.y - 6, 14, 4, hex('#3f8a63'));
  fill(s, lx + 1, d.y - 7, 12, 1, hex('#64b088'));
  fill(s, lx, d.y - 3, 14, 1, hex('#ffe3a0'));
  if (a.quiet) blit(s, CAT, d.x + 32, d.y - 2, { o: hex('#3a231a'), c: hex('#c8803f'), d: hex('#9a5a2b'), w: hex('#f0dcb9'), n: hex('#b5655a') });
};

export const paintScene = (plan: RoomPlan, a: Ambience): Scene => {
  const flat = paintFlat(plan, a);
  paintTables(flat, plan, a);
  paintDesk(flat, plan, a);

  const day = daylight(a.now);
  const at = (night: number, noon: number) => night + (noon - night) * day;
  const ambient: Light = [at(0.58, 0.84), at(0.54, 0.82), at(0.68, 0.82)];
  const glows: Glow[] = [];
  for (const t of plan.tables) {
    for (const k of t.keys) if (a.lampOn.has(k)) glows.push({ x: lampX(plan.chairs[k].x) - 6, y: t.y + 1, rx: 27, ry: 19, c: [0.72, 0.5, 0.2] });
  }
  const lx = plan.desk.x + plan.desk.w - 17;
  glows.push({ x: lx, y: plan.desk.y, rx: 60, ry: 30, c: [0.55, 0.4, 0.17] });
  glows.push({ x: plan.desk.x + plan.desk.w / 2, y: plan.desk.y - 6, rx: plan.desk.w * 0.62, ry: 34, c: [0.42, 0.32, 0.16] });
  if (!a.hatchClosed) glows.push({ x: plan.hatch.x + plan.hatch.w / 2, y: plan.hatch.y + 14, rx: 34, ry: 26, c: [0.5, 0.34, 0.14] });

  const at1 = (x: number, y: number): [number, number, number] => {
    let [r, g, b] = ambient;
    for (const l of glows) {
      const dx = (x - l.x) / l.rx;
      const dy = (y - l.y) / l.ry;
      const d = dx * dx + dy * dy;
      if (d >= 1) continue;
      const k = (1 - d) * (1 - d);
      r += l.c[0] * k;
      g += l.c[1] * k;
      b += l.c[2] * k;
    }
    // Daylight falls from the windows across the floor.
    if (day > 0.3 && y > WALL_H - 4) {
      const beam = ((x - (y - WALL_H) * 0.7) % 66 + 66) % 66;
      const fade = Math.max(0, 1 - (y - WALL_H) / 90);
      if (beam > 12 && beam < 38) {
        r += 0.2 * day * fade;
        g += 0.17 * day * fade;
        b += 0.1 * day * fade;
      }
    }
    return [r, g, b];
  };

  const base = surface(plan.w, plan.h);
  copyRect(flat, base, { x: 0, y: 0, w: plan.w, h: plan.h });
  // The sky is its own light; so is a lit shade.
  for (let y = 0; y < plan.h; y++) {
    for (let x = 0; x < plan.w; x++) {
      const i = y * plan.w + x;
      const l = at1(x, y);
      // Light in steps with an ordered dither: bands a hand could have drawn.
      const d = (BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * 0.07;
      // Counted from the ambient light, so that where no lamp reaches there is no pattern.
      const q = (v: number, a0: number) => a0 + Math.max(0, Math.round((v - a0 + (v - a0 < 0.01 ? 0 : d)) / 0.07)) * 0.07;
      const [r, g, b] = parts(flat.px[i]);
      base.px[i] = rgb(r * q(l[0], ambient[0]), g * q(l[1], ambient[1]), b * q(l[2], ambient[2]));
    }
  }
  return { base, lightAt: (x, y) => at1(x, y) };
};
