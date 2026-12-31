/**
 * How large the letters are. The pane keeps the size it has in Rex, so the
 * whole of it is made to fit CodeV's window by its font, never the reverse.
 */
export const MAX_FONT = 14;
export const MAX_ZOOMED = 24;
export const MIN_FONT = 4;
export const ZOOMS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

export interface FitInput {
  /** The space there is, in pixels. */
  width: number;
  height: number;
  cols: number;
  rows: number;
  /** One cell, measured at `font`. */
  cellWidth: number;
  cellHeight: number;
  font: number;
  zoom: number;
}

/** What was chosen last, and for which space and pane. */
export interface Fitted {
  key: string;
  font: number;
  shrunk: boolean;
}

/**
 * The next size after `last`. xterm.js rounds its cells to whole pixels of the screen, so at some sizes a smaller font
 * says that the larger one fits, and the larger one that it does not, for ever. So once it became smaller, it does not
 * grow again until the space, the pane or the zoom is another.
 */
export const fitFont = (i: FitInput, last: Fitted | null): Fitted => {
  const key = [i.width, i.height, i.cols, i.rows, i.zoom].join();
  const same = last?.key === key ? last : null;
  const wanted = fontFor(i);
  const font = same?.shrunk ? Math.min(same.font, wanted) : wanted;
  return { key, font, shrunk: !!same && (same.shrunk || font < same.font) };
};

/** The font size, in half pixels: what xterm.js draws sharply enough. */
export const fontFor = (i: FitInput): number => {
  if (!(i.width > 0 && i.height > 0 && i.cellWidth > 0 && i.cellHeight > 0)) return i.font;
  const whole = Math.min((i.width / (i.cols * i.cellWidth)) * i.font, (i.height / (i.rows * i.cellHeight)) * i.font);
  const fits = Math.floor(whole * 2) / 2;
  return Math.min(Math.max(Math.floor(fits * i.zoom * 2) / 2, MIN_FONT), i.zoom > 1 ? MAX_ZOOMED : MAX_FONT);
};
