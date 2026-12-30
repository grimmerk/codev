import { describe, expect, it } from 'vitest';

import { fontFor, MAX_FONT } from './fit';
import { KeyPress, planKey } from './keys';
import { createTypingGuard, GuardKey, SETTLE_MS, STRAY_MS } from './typing-guard';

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

  it('nothing is sent while watching', () => {
    const { guard } = setup();
    expect(guard.allows(press('y'))).toBe(false);
    expect(guard.watch(press('y'))).toBe('stray');
    expect(guard.typing()).toBe(false);
  });

  it('a command typed for another shell does not end in typing here', () => {
    const { guard, wait } = setup();
    guard.watch(press('l'));
    wait(300);
    guard.watch(press('s'));
    wait(300);
    expect(guard.watch(press('Enter'))).toBe('stray');
    wait(300);
    expect(guard.watch(press('Enter'))).toBe('stray');
    wait(STRAY_MS);
    expect(guard.watch(press('Enter'))).toBe('start');
  });

  it('↩ pressed twice, or held, answers nothing', () => {
    const { guard, wait } = setup();
    expect(guard.watch(press('Enter'))).toBe('start');
    wait(600);
    expect(guard.allows(press('Enter', { repeat: true }))).toBe(false);
    // Not let go yet, whatever the clock says.
    expect(guard.allows(press('Enter'))).toBe(false);
    guard.keyUp('Enter');
    expect(guard.allows(press('Enter'))).toBe(true);
  });

  it('a quick second ↩ is dropped, after a click too', () => {
    const { guard, wait } = setup();
    guard.watch(press('Enter'));
    guard.keyUp('Enter');
    wait(SETTLE_MS - 1);
    expect(guard.allows(press('Enter'))).toBe(false);
    guard.stop();
    guard.start();
    expect(guard.allows(press('Enter'))).toBe(false);
    wait(SETTLE_MS);
    expect(guard.allows(press('Enter'))).toBe(true);
  });

  it('a key that was already down when typing began does not run on into the pane', () => {
    const { guard } = setup();
    guard.start();
    expect(guard.allows(press('y', { repeat: true }))).toBe(false);
    expect(guard.allows(press('y'))).toBe(true);
    expect(guard.allows(press('y', { repeat: true }))).toBe(true);
  });

  it("CodeV's own keys pass while watching, and a modified ↩ starts nothing", () => {
    const { guard } = setup();
    expect(guard.watch(press('2', { metaKey: true }))).toBe('pass');
    expect(guard.watch(press('Tab', { ctrlKey: true }))).toBe('pass');
    expect(guard.watch(press('Shift'))).toBe('pass');
    expect(guard.watch(press('Enter', { shiftKey: true }))).toBe('stray');
  });

  it('a ↩ still held from the list it was pressed in starts nothing', () => {
    const { guard } = setup();
    expect(guard.watch(press('Enter', { repeat: true }))).toBe('stray');
    expect(guard.typing()).toBe(false);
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
  it('a small pane is not blown up, unless asked for', () => {
    expect(fit({ cols: 40, rows: 10 })).toBe(MAX_FONT);
    expect(fit({ cols: 40, rows: 10, zoom: 1.5 })).toBeGreaterThan(MAX_FONT);
  });
});
