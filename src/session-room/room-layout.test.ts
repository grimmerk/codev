import { describe, expect, it } from 'vitest';

import { FRONT_BODY, layoutRoom, LayoutPerson, SCALES, SEAT_W, Stand, WALL_H } from './room-layout';

const people = (n: number, projects = 4, stand: (i: number) => Stand = () => 'seat'): LayoutPerson[] =>
  Array.from({ length: n }, (_, i) => ({ key: `s${i}`, project: `project ${i % projects}`, stand: stand(i) }));
const SIZES = [[640, 380], [800, 480], [1100, 700], [420, 500], [1600, 900], [200, 200]] as const;
const COUNTS = [0, 1, 2, 7, 10, 30, 60];

describe('layoutRoom', () => {
  it('everybody has a place inside the room, whatever the size and the number', () => {
    for (const [w, h] of SIZES) {
      for (const n of COUNTS) {
        const who = people(n, 5, (i) => (i % 5 === 0 ? 'front' : i % 7 === 0 ? 'hatch' : 'seat'));
        const plan = layoutRoom(who, w, h);
        expect(Object.keys(plan.places)).toHaveLength(n);
        for (const p of Object.values(plan.places)) {
          expect(p.x).toBeGreaterThanOrEqual(8);
          expect(p.x).toBeLessThanOrEqual(plan.w - 8);
          expect(p.y).toBeLessThanOrEqual(plan.h);
        }
      }
    }
  });

  it('chairs of one row do not overlap, and tables stay out of each other', () => {
    for (const [w, h] of SIZES) {
      const plan = layoutRoom(people(30), w, h);
      const chairs = Object.values(plan.chairs);
      for (const a of chairs) for (const b of chairs) if (a !== b && a.y === b.y) expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(SEAT_W);
      for (const a of plan.tables) for (const b of plan.tables) if (a !== b && a.y === b.y) expect(a.x + a.w <= b.x || b.x + b.w <= a.x).toBe(true);
    }
  });

  it('nobody else moves when one raises its hand or is stopped', () => {
    const seated = layoutRoom(people(12), 900, 560);
    for (const n of [0, 1, 2, 4, 6, 9, 12]) {
      const some = layoutRoom(people(12, 4, (i) => (i < n ? 'hatch' : i === 11 ? 'front' : 'seat')), 900, 560);
      expect(some.chairs).toEqual(seated.chairs);
      expect(some.scale).toBe(seated.scale);
    }
    const up = layoutRoom(people(12, 4, (i) => (i === 3 ? 'front' : 'seat')), 900, 560);
    expect(up.chairs).toEqual(seated.chairs);
    expect(up.places.s3).not.toEqual(up.chairs.s3);
    const { s3: _a, ...rest } = up.places;
    const { s3: _b, ...before } = seated.places;
    expect(rest).toEqual(before);
  });

  it('those with a raised hand stand at the desk, below every table, with room for their words', () => {
    const plan = layoutRoom(people(20, 4, (i) => (i < 4 ? 'front' : 'seat')), 800, 480);
    const lowest = Math.max(...plan.tables.map((t) => t.y));
    for (const k of ['s0', 's1', 's2', 's3']) expect(plan.places[k].y - FRONT_BODY).toBeGreaterThan(lowest);
    const xs = ['s0', 's1', 's2', 's3'].map((k) => plan.places[k].x);
    expect(new Set(xs).size).toBe(4);
    expect(plan.frontSlot).toBeGreaterThan(120);
  });

  it('those at the hatch stand before the back wall, right of the first row', () => {
    const plan = layoutRoom(people(12, 4, (i) => (i < 5 ? 'hatch' : 'seat')), 800, 480);
    const first = Math.min(...plan.tables.map((t) => t.y));
    const rowEnd = Math.max(...plan.tables.filter((t) => t.y === first).map((t) => t.x + t.w));
    for (let i = 0; i < 5; i++) {
      expect(plan.places[`s${i}`].x).toBeGreaterThan(rowEnd);
      expect(plan.places[`s${i}`].y).toBeGreaterThan(WALL_H);
    }
  });

  it('one table per project while there is room, and every chair at a table of its project', () => {
    const who = people(9, 3);
    const plan = layoutRoom(who, 1100, 700);
    expect(plan.tables.map((t) => t.project)).toEqual(['project 0', 'project 1', 'project 2']);
    for (const t of plan.tables) for (const k of t.keys) expect(who.find((p) => p.key === k)?.project).toBe(t.project);
  });

  it('is drawn as large as everybody fits, and grows only when nothing else helps', () => {
    const few = layoutRoom(people(3), 800, 480);
    const crowd = layoutRoom(people(30), 800, 480);
    expect(crowd.scale).toBeLessThan(few.scale);
    expect(few.scale).toBeLessThan(layoutRoom(people(3), 1600, 960).scale);
    for (const p of [few, crowd]) expect(p.h * p.scale).toBeLessThanOrEqual(480);
    // One step larger would not fit.
    const larger = SCALES[SCALES.indexOf(crowd.scale as (typeof SCALES)[number]) - 1];
    const forced = layoutRoom(people(30), 800, 480, [larger]);
    expect(forced.h * forced.scale).toBeGreaterThan(480);
    const tooMany = layoutRoom(people(60), 420, 300);
    expect(tooMany.scale).toBe(SCALES[SCALES.length - 1]);
    expect(tooMany.h * tooMany.scale).toBeGreaterThan(300);
  });
});
