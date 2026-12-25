/**
 * Shows a film (film.ts) on a canvas. The canvas has one pixel per art pixel
 * and the browser enlarges it, so a full picture is 100,000 pixels and a step
 * a few thousand. The clock of the film runs only while somebody can look at
 * it: the window is in front, and the system does not ask for less motion.
 * Otherwise the picture stands still, and is painted when something changes.
 */
import { RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Actor, createFilm, TICK_MS } from './film';
import type { RoomPlan } from './room-layout';
import { Ambience, paintScene, Scene } from './scene';

const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** `front`: the window has the focus. `seen`: it is on screen. */
export const useAttention = (): { front: boolean; seen: boolean } => {
  const read = () => ({ front: document.hasFocus() && !document.hidden, seen: !document.hidden });
  const [state, setState] = useState(read);
  useEffect(() => {
    const update = () => setState((s) => {
      const n = read();
      return n.front === s.front && n.seen === s.seen ? s : n;
    });
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return state;
};

/** The minute, for the clock on the wall and the words; stands still in a hidden window. */
export const useMinute = (seen: boolean): number => {
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    if (!seen) return undefined;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      setMinute(Math.floor(Date.now() / 60_000));
      timer = setTimeout(next, 60_000 - (Date.now() % 60_000) + 50);
    };
    next();
    return () => clearTimeout(timer);
  }, [seen]);
  return minute;
};

const tick = (): number => Math.floor(Date.now() / TICK_MS);

export const useRoomFilm = (
  canvasRef: RefObject<HTMLCanvasElement>,
  plan: RoomPlan,
  actors: readonly Actor[],
  ambience: Omit<Ambience, 'now'>,
  minute: number,
  /** `front`: it moves. `seen`: it is painted when something changes. */
  { front, seen }: { front: boolean; seen: boolean },
  /** The room, or the thin row. */
  paint: (plan: RoomPlan, a: Ambience) => Scene = paintScene,
): void => {
  const stepRef = useRef<() => void>(() => undefined);
  const sceneKey = JSON.stringify([plan, [...ambience.lampOn].sort(), ambience.days, ambience.hatchClosed, ambience.quiet, minute]);
  const sceneRef = useRef<{ key: string; scene: ReturnType<typeof paintScene> } | null>(null);
  const actorsKey = JSON.stringify(actors);
  // Layout: the picture is there before the browser paints the labels over it.
  useLayoutEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    // Not seen: painted once, as it is then, when it is seen again.
    if (!ctx || !seen) return;
    if (sceneRef.current?.key !== sceneKey) {
      sceneRef.current = { key: sceneKey, scene: paint(plan, { ...ambience, now: new Date(minute * 60_000) }) };
    }
    const film = createFilm(plan, sceneRef.current.scene, actors);
    const image = new ImageData(new Uint8ClampedArray(film.now.px.buffer as ArrayBuffer), plan.w, plan.h);
    film.step(tick());
    ctx.putImageData(image, 0, 0);
    stepRef.current = () => {
      for (const r of film.step(tick())) ctx.putImageData(image, 0, 0, r.x, r.y, r.w, r.h);
    };
  }, [sceneKey, actorsKey, seen]);
  useEffect(() => {
    if (!front || !actors.length || reducedMotion()) return undefined;
    const timer = setInterval(() => stepRef.current(), TICK_MS);
    return () => clearInterval(timer);
  }, [front, actors.length > 0]);
};
