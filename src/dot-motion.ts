/**
 * The dots that move: a session at work pulses, one that waits for you
 * blinks.
 *
 * They were CSS animations. The browser draws such a page again at the full
 * rate of the screen for as long as the window can be seen, for a few pixels:
 * the Sessions list cost 8 to 10% of a core in front, and 0.6% with the dots
 * still (docs/ui-overhaul-2026-12.md, "Status dots"). `steps()` halves that at
 * most, since the clock of the animation runs on. So the dots are moved by
 * one slow timer, about three times a second, and only while somebody can
 * look at them.
 *
 * No Electron, no React: the notch pill's page uses it too.
 */

/** `asking`: the dot of the notch pill, always on screen, so quieter than the one in the list. */
export type DotMove = 'working' | 'waiting' | 'asking';

/** Eight ticks are one pulse of 2.5 seconds. */
export const DOT_TICK_MS = 312;

export interface DotFrame {
  opacity: number;
  scale: number;
}

const REST: DotFrame = { opacity: 1, scale: 1 };

/** How a dot looks at a tick. A pulse breathes in eight steps; a blink takes four, and goes further down; the pill's takes five (1.6 s). */
export const dotFrame = (move: DotMove, tick: number): DotFrame => {
  if (move === 'waiting') return { opacity: [1, 0.6, 0.2, 0.6][tick % 4], scale: 1 };
  if (move === 'asking') return { opacity: [1, 0.72, 0.35, 0.35, 0.72][tick % 5], scale: 1 };
  const up = Math.cos((tick % 8) * (Math.PI / 4));
  return { opacity: 0.7 + 0.3 * up, scale: 0.925 + 0.075 * up };
};

/** On an element that moves: `data-moves={…}` and this style, a layer of its own, so that nothing around it is drawn again. */
export const DOT_LAYER = { willChange: 'opacity, transform' } as const;

/**
 * Moves every `[data-moves]` of the page, also those that come later, until
 * the returned function is called. Still while the page is hidden, while the
 * system asks for less motion, and, with `onlyInFront`, while another window
 * has the focus: the colour and the size say the state without it.
 */
export const moveDots = (doc: Document, { onlyInFront }: { onlyInFront: boolean }): (() => void) => {
  const win = doc.defaultView as Window;
  const lessMotion = win.matchMedia('(prefers-reduced-motion: reduce)');
  let timer: ReturnType<typeof setInterval> | undefined;
  const paint = (frameOf: (move: DotMove) => DotFrame) => {
    doc.querySelectorAll<HTMLElement>('[data-moves]').forEach((el) => {
      const { opacity, scale } = frameOf(el.dataset.moves as DotMove);
      el.style.opacity = opacity.toFixed(2);
      el.style.transform = `scale(${scale.toFixed(3)})`;
    });
  };
  const update = () => {
    const seen = !doc.hidden && !lessMotion.matches && (!onlyInFront || doc.hasFocus());
    if (seen === !!timer) return;
    if (seen) {
      timer = setInterval(() => {
        const tick = Math.floor(Date.now() / DOT_TICK_MS);
        paint((move) => dotFrame(move, tick));
      }, DOT_TICK_MS);
    } else {
      clearInterval(timer);
      timer = undefined;
      paint(() => REST);
    }
  };
  win.addEventListener('focus', update);
  win.addEventListener('blur', update);
  doc.addEventListener('visibilitychange', update);
  lessMotion.addEventListener('change', update);
  update();
  return () => {
    clearInterval(timer);
    win.removeEventListener('focus', update);
    win.removeEventListener('blur', update);
    doc.removeEventListener('visibilitychange', update);
    lessMotion.removeEventListener('change', update);
  };
};
