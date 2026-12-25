import { describe, expect, it } from 'vitest';

import { COATS, headOf, SPECIES } from './animals';
import { Actor, boundsOf, createFilm, drawActor, frameOf } from './film';
import { animalOf, readLooks, withLooks } from './looks';
import { Pose } from './people';
import { copyRect, hash, hex, Rect, surface } from './pixels';
import { layoutRoom } from './room-layout';
import { paintRow, planRow, ROW_ART_H } from './row-scene';
import { daylight, festive, moonPhase, paintScene } from './scene';
import { standOf } from './room-facts';

const POSES: Pose[] = ['typing', 'hand-up', 'asleep', 'done', 'stopped', 'reading'];
const cast = (n: number): Actor[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `s${i}`,
    pose: POSES[i % POSES.length],
    look: { ...animalOf(i % 24), cloth: hex('#3f8f9b'), dungarees: i % 4 === 0 },
    ghost: i === 5,
  }));
const stage = (actors: Actor[], w = 800, h = 480) => {
  const plan = layoutRoom(actors.map((a) => ({ key: a.key, project: `p${a.key.length}`, stand: standOf(a.pose) })), w, h);
  const scene = paintScene(plan, {
    now: new Date(2026, 11, 25, 22, 10),
    lampOn: new Set(actors.filter((a) => a.pose === 'typing').map((a) => a.key)),
    days: { s0: 9 },
    hatchClosed: true,
    quiet: false,
  });
  return { plan, scene, film: createFilm(plan, scene, actors) };
};

describe('createFilm', () => {
  it('painting only what changed gives the same picture as painting everything', () => {
    const actors = cast(18);
    const { plan, scene, film } = stage(actors);
    for (let t = 0; t < 60; t++) {
      film.step(t);
      if (t % 7 === 0) {
        const whole = createFilm(plan, scene, actors);
        whole.step(t);
        expect(film.now.px.every((c, i) => c === whole.now.px[i])).toBe(true);
      }
    }
  });

  it('names every changed pixel: nothing outside the returned parts is touched', () => {
    const { film } = stage(cast(12));
    film.step(0);
    const before = surface(film.now.w, film.now.h);
    for (let t = 1; t < 30; t++) {
      copyRect(film.now, before, { x: 0, y: 0, w: before.w, h: before.h });
      const parts = film.step(t);
      const inside = (x: number, y: number) => parts.some((r: Rect) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
      for (let i = 0; i < before.px.length; i++) {
        if (before.px[i] !== film.now.px[i]) expect(inside(i % before.w, Math.floor(i / before.w))).toBe(true);
      }
    }
  });

  it('most ticks leave most animals alone, and the same tick twice paints nothing', () => {
    const { film } = stage(cast(30));
    film.step(0);
    let painted = 0;
    for (let t = 1; t <= 60; t++) painted += film.step(t).length;
    expect(painted / 60).toBeLessThan(15);
    expect(film.step(60)).toEqual([]);
  });

  it('no ear, paw or z is cut off: every animal fits its part in every frame', () => {
    const { plan, scene } = stage(cast(6));
    const blank = { ...scene, lightAt: () => [1, 1, 1] as const };
    // Room for an animal and a good piece around it: more only costs time.
    const all = { x: 0, y: 0, w: 80, h: 90 };
    for (const pose of POSES) {
      const place = { x: 40, y: 55 };
      const own = { ...plan, places: { a: place }, desk: { ...plan.desk, y: all.h } };
      const frames = new Map(Array.from({ length: 60 }, (_, t) => frameOf(pose, 5, t)).map((f) => [JSON.stringify(f), f]));
      for (const species of SPECIES) {
        const actor: Actor = { key: 'a', pose, look: { species, coat: 0, cloth: hex('#3f8f9b'), dungarees: false } };
        const box = boundsOf(actor, own);
        for (const frame of frames.values()) {
          const s = surface(all.w, all.h);
          drawActor(s, actor, own, blank, frame, all);
          s.px.forEach((c, i) => {
            if (!c) return;
            const x = i % s.w;
            const y = Math.floor(i / s.w);
            if (x < box.x || x >= box.x + box.w || y < box.y || y >= box.y + box.h) {
              throw new Error(`${species} ${pose} paints ${x - place.x},${y - place.y} outside its part`);
            }
          });
        }
      }
    }
  });

  it('moves at all: each pose has more than one frame', () => {
    for (const pose of POSES) {
      const frames = new Set(Array.from({ length: 60 }, (_, t) => JSON.stringify(frameOf(pose, 5, t))));
      expect(frames.size).toBeGreaterThan(1);
    }
  });

  it('does not all blink together', () => {
    const closed = (seed: number) => Array.from({ length: 40 }, (_, t) => frameOf('typing', seed, t).eyes).join();
    expect(closed(hash('a'))).not.toBe(closed(hash('b')));
  });
});

describe('the thin row', () => {
  const row = (n: number, width = 800, pose: (i: number) => Pose = (i) => POSES[i % POSES.length]) => {
    const actors = cast(n).map((a, i) => ({ ...a, pose: pose(i) }));
    const plan = planRow(actors.map((a) => a.key), width, 1.5);
    const scene = paintRow(plan, { now: new Date(2026, 5, 25, 14), lampOn: new Set(), days: {}, hatchClosed: false, quiet: false });
    return { plan, scene, actors, film: createFilm(plan, scene, actors) };
  };

  it('everybody is in it, in the order given, however many they are', () => {
    for (const width of [420, 800, 1600]) {
      for (const n of [0, 1, 2, 11, 30, 60]) {
        const { plan, actors } = row(n, width);
        const xs = actors.map((a) => plan.places[a.key].x);
        expect(xs).toEqual([...xs].sort((a, b) => a - b));
        for (const x of xs) expect(x > 8 && x < plan.w - 8).toBe(true);
      }
    }
  });

  it('nobody moves when a paw goes up, and no ear, paw or z leaves the row', () => {
    expect(row(9, 800, () => 'asleep').plan).toEqual(row(9, 800, () => 'hand-up').plan);
    for (const pose of POSES) {
      // The tallest: ears, antlers, a round head.
      for (const species of ['hare', 'deer', 'bear'] as const) {
        const { plan, scene } = row(1);
        const actor: Actor = { key: 's0', pose, look: { species, coat: 0, cloth: hex('#3f8f9b'), dungarees: false } };
        const { x, y } = plan.places.s0;
        // Painted on a surface with room above it: nothing may land there.
        const tall = { ...plan, h: ROW_ART_H + 20, places: { s0: { x, y: y + 20 } }, desk: { ...plan.desk, y: plan.desk.y + 20 } };
        const frames = new Map(Array.from({ length: 60 }, (_, t) => frameOf(pose, 5, t)).map((f) => [JSON.stringify(f), f]));
        for (const frame of frames.values()) {
          const s = surface(tall.w, tall.h);
          drawActor(s, actor, tall, { ...scene, lightAt: () => [1, 1, 1] }, frame, { x: 0, y: 0, w: tall.w, h: tall.h });
          expect(s.px.subarray(0, 20 * tall.w).some((c) => c !== 0)).toBe(false);
        }
      }
    }
  });

  it('painting only what changed gives the same picture as painting everything', () => {
    const { plan, scene, actors, film } = row(30);
    for (let t = 0; t < 40; t++) film.step(t);
    const whole = createFilm(plan, scene, actors);
    whole.step(39);
    expect(film.now.px.every((c, i) => c === whole.now.px[i])).toBe(true);
  });
});

describe('the animals', () => {
  it('are drawn in a square of letters the palette knows, with two eyes', () => {
    for (const s of SPECIES) {
      const { sprite, eyes } = headOf(s);
      expect(new Set(sprite.map((r) => r.length))).toEqual(new Set([16]));
      expect(sprite.join('').replace(/[.oblBLdDwWpenag]/g, '')).toBe('');
      expect(eyes.length).toBeGreaterThanOrEqual(2);
      expect(COATS[s]).toHaveLength(2);
    }
  });
});

describe('looks', () => {
  const ids = Array.from({ length: 24 }, (_, i) => `session-${i}`);

  it('no two running sessions look alike while there are animals left', () => {
    const s = withLooks({ sessions: {}, accounts: {} }, ids, []);
    expect(new Set(ids.map((i) => s.sessions[i])).size).toBe(24);
    const twelve = withLooks({ sessions: {}, accounts: {} }, ids.slice(0, 12), []);
    expect(new Set(ids.slice(0, 12).map((i) => animalOf(twelve.sessions[i]).species)).size).toBe(12);
  });

  it('a session keeps its animal and an account its colour, whoever comes or goes', () => {
    const one = withLooks({ sessions: {}, accounts: {} }, ids.slice(0, 5), ['main', 'work']);
    const two = withLooks(readLooks(JSON.stringify(one)), ids.slice(3, 20), ['alpha', 'work']);
    for (const i of ids.slice(0, 5)) expect(two.sessions[i]).toBe(one.sessions[i]);
    expect(two.accounts).toMatchObject(one.accounts);
    expect(new Set(Object.values(two.accounts)).size).toBe(3);
  });

  it('gives the same store back when nobody is new, and forgets the oldest, never a running one', () => {
    const one = withLooks({ sessions: {}, accounts: {} }, ids, ['main']);
    expect(withLooks(one, ids, ['main'])).toBe(one);
    // A store with nearly as many as it keeps.
    let s = { ...one, sessions: { ...one.sessions, ...Object.fromEntries(Array.from({ length: 370 }, (_, i) => [`earlier-${i}`, i % 24])) } };
    for (let i = 0; i < 20; i++) s = withLooks(s, [ids[0], `later-${i}`], []);
    expect(Object.keys(s.sessions)).toHaveLength(400);
    expect(s.sessions).toHaveProperty('later-19');
    expect(s.sessions).not.toHaveProperty(ids[1]);
    expect(s.sessions[ids[0]]).toBe(one.sessions[ids[0]]);
  });

  it('a damaged store is an empty one', () => {
    expect(readLooks('{"sessions":{"a":99,"b":"x","c":3},"accounts":[]}')).toEqual({ sessions: { c: 3 }, accounts: {} });
    expect(readLooks('nonsense')).toEqual({ sessions: {}, accounts: {} });
  });
});

describe('the window shows the real time', () => {
  it('dark at night, light at noon, later in June than in December', () => {
    expect(daylight(new Date(2026, 11, 25, 23))).toBe(0);
    expect(daylight(new Date(2026, 11, 25, 12))).toBe(1);
    expect(daylight(new Date(2026, 5, 21, 18, 30))).toBeGreaterThan(daylight(new Date(2026, 11, 21, 18, 30)));
  });

  it('the moon of known days', () => {
    // Full on 24 December 2026, new on 9 December 2026.
    expect(Math.abs(moonPhase(new Date('2026-12-24T01:00:00Z')) - 0.5)).toBeLessThan(0.03);
    const fresh = moonPhase(new Date('2026-12-09T01:00:00Z'));
    expect(Math.min(fresh, 1 - fresh)).toBeLessThan(0.03);
  });

  it('the string of lights is there at Christmas only', () => {
    expect([festive(new Date(2026, 11, 25)), festive(new Date(2027, 0, 6)), festive(new Date(2027, 0, 7)), festive(new Date(2026, 5, 25))]).toEqual([true, true, false, false]);
  });
});
