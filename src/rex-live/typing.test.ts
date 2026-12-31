import { describe, expect, it } from 'vitest';

import { fitFont, Fitted, fontFor, MAX_FONT } from './fit';
import { KeyPress, planKey } from './keys';
import { createTypingGuard, GuardKey, SETTLE_MS, watchKey } from './typing-guard';

const press = (key: string, over: Partial<GuardKey> = {}): GuardKey => ({
  key,
  code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
  repeat: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

describe('when keys may go into the pane', () => {
  const setup = () => {
    let t = 10_000;
    return { guard: createTypingGuard(() => t), wait: (ms: number) => (t += ms) };
  };

  it('nothing is sent while watching, and no key of a shell begins typing', () => {
    const { guard } = setup();
    for (const e of [press('y'), press('Enter'), press('1'), press('Escape'), press('Enter', { shiftKey: true }), press('c', { ctrlKey: true })]) {
      expect(guard.allows(e)).toBe(false);
      expect(watchKey(e)).toBe('stray');
    }
  });

  it('⌘↩ begins it, one that is still held from elsewhere does not', () => {
    expect(watchKey(press('Enter', { metaKey: true }))).toBe('start');
    expect(watchKey(press('Enter', { metaKey: true, repeat: true }))).toBe('stray');
    expect(watchKey(press('Enter', { metaKey: true, shiftKey: true }))).toBe('pass');
  });

  it("CodeV's own keys pass while watching", () => {
    for (const e of [press('2', { metaKey: true }), press('Tab', { ctrlKey: true }), press('Shift')]) expect(watchKey(e)).toBe('pass');
  });

  it('a ↩ that comes along with the beginning is dropped; a later one goes', () => {
    const { guard, wait } = setup();
    guard.start();
    wait(SETTLE_MS - 1);
    expect(guard.allows(press('Enter'))).toBe(false);
    wait(1);
    expect(guard.allows(press('Enter'))).toBe(true);
  });

  it('a key that was already down when typing began does not run on into the pane', () => {
    const { guard, wait } = setup();
    guard.start();
    // The ⌘ is let go first, and ↩ goes on repeating without it.
    wait(SETTLE_MS * 3);
    expect(guard.allows(press('Enter', { repeat: true }))).toBe(false);
    expect(guard.allows(press('y', { repeat: true }))).toBe(false);
    expect(guard.allows(press('y'))).toBe(true);
    expect(guard.allows(press('y', { repeat: true }))).toBe(true);
    guard.stop();
    guard.start();
    expect(guard.allows(press('y', { repeat: true }))).toBe(false);
  });

  it('after a stop nothing goes', () => {
    const { guard, wait } = setup();
    guard.start();
    wait(1000);
    guard.stop();
    expect(guard.allows(press('y'))).toBe(false);
  });
});

describe('what a key becomes', () => {
  const plan = (key: string, over: Partial<KeyPress> = {}) => planKey({ ...press(key), ...over });
  const sent = (key: string, mods = '', codepoint?: number) => ({ kind: 'send', input: { kind: 'key', key, mods, ...(codepoint ? { codepoint } : {}) } });

  it('named keys and Ctrl chords go as keys', () => {
    expect(plan('Enter', { shiftKey: true })).toEqual(sent('enter', 'shift'));
    expect(plan('ArrowLeft', { altKey: true })).toEqual(sent('arrow_left', 'alt'));
    expect(plan('c', { ctrlKey: true })).toEqual(sent('key_c', 'ctrl', 99));
    expect(plan('{', { code: 'BracketLeft', ctrlKey: true, shiftKey: true })).toEqual(sent('bracket_left', 'ctrl+shift', 91));
  });
  it('text, an input method and ⌘V are left to the text field', () => {
    for (const p of [plan('a'), plan('å', { altKey: true }), plan('Enter', { isComposing: true }), plan('Process', { keyCode: 229 }), plan('v', { metaKey: true })]) {
      expect(p).toEqual({ kind: 'field' });
    }
  });
  it('⌘ is never sent as such', () => {
    expect(plan('k', { metaKey: true })).toEqual({ kind: 'app' });
    expect(plan('Enter', { metaKey: true })).toEqual({ kind: 'app' });
    expect(plan('.', { metaKey: true, code: 'Period' })).toEqual({ kind: 'stop' });
    expect(plan('ArrowLeft', { metaKey: true })).toEqual(sent('key_a', 'ctrl', 97));
  });
});

describe('the size of the letters', () => {
  const fit = (over = {}) => fontFor({ width: 780, height: 500, cols: 200, rows: 60, cellWidth: 7.2, cellHeight: 14, font: 12, zoom: 1, ...over });
  it('the whole pane fits, in both directions', () => {
    const f = fit();
    expect((f / 12) * 7.2 * 200).toBeLessThanOrEqual(780);
    expect((f / 12) * 14 * 60).toBeLessThanOrEqual(500);
    // Half a pixel more would not fit.
    expect(((f + 0.5) / 12) * 7.2 * 200).toBeGreaterThan(780);
    const low = fit({ height: 360 });
    expect((low / 12) * 14 * 60).toBeLessThanOrEqual(360);
    expect(((low + 0.5) / 12) * 14 * 60).toBeGreaterThan(360);
  });
  it('comes to rest, although the cells are rounded', () => {
    // As xterm.js draws on a screen with two pixels to the point.
    const cell = (font: number) => ({ font, cellWidth: Math.floor(font * 0.602 * 2) / 2, cellHeight: Math.ceil(font * 1.164 * 2) / 2 });
    const steps = (space: { width: number; height: number; cols: number; rows: number }, next: (i: Parameters<typeof fontFor>[0]) => number) => {
      const seen = [12];
      for (let n = 0; n < 12; n++) seen.push(next({ ...space, zoom: 1, ...cell(seen[seen.length - 1]) }));
      return seen;
    };
    const rests = (seen: number[]) => new Set(seen.slice(-6)).size === 1;
    const spaces = [600, 700, 800, 1000, 1280, 1440].flatMap((width) => [[80, 24], [100, 50], [120, 40], [140, 55], [150, 42], [150, 60], [200, 60]].map(([cols, rows]) => ({ width, height: width * 0.62, cols, rows })));
    // The danger is there: the plain rule goes back and forth at some of them.
    expect(spaces.filter((s) => !rests(steps(s, fontFor))).length).toBeGreaterThan(0);
    for (const s of spaces) {
      let last: Fitted | null = null;
      const seen = steps(s, (i) => (last = fitFont(i, last)).font);
      expect(rests(seen)).toBe(true);
      // And what it rests at fits.
      const { cellWidth, cellHeight } = cell(seen[seen.length - 1]);
      if (seen[seen.length - 1] > 4) expect([cellWidth * s.cols <= s.width, cellHeight * s.rows <= s.height]).toEqual([true, true]);
    }
  });
  it('grows again when the window, the pane or the zoom is another', () => {
    const i = { width: 780, height: 500, cols: 100, rows: 40, cellWidth: 7, cellHeight: 14, font: 12, zoom: 1 };
    const rest = { ...fitFont(i, null), font: 6, shrunk: true };
    expect(fitFont(i, rest).font).toBe(6);
    for (const change of [{ width: 1000 }, { cols: 80 }, { rows: 30 }, { zoom: 1.5 }]) expect(fitFont({ ...i, ...change }, rest).font).toBeGreaterThan(6);
  });
  it('a small pane is not blown up, unless asked for', () => {
    expect(fit({ cols: 40, rows: 10 })).toBe(MAX_FONT);
    expect(fit({ cols: 40, rows: 10, zoom: 1.5 })).toBeGreaterThan(MAX_FONT);
  });
});
