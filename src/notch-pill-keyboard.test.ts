/**
 * When the notch pill may have the keyboard: only after a click into the
 * own-text field of a question on screen, and it always gives it back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ calls: [] as string[], on: {} as Record<string, () => void>, visible: false, focused: false, options: {} as Record<string, unknown> }));

vi.mock('electron', () => {
  class BrowserWindow {
    constructor(options: Record<string, unknown>) { h.options = options; }
    webContents = { send: () => undefined, on: (e: string, f: () => void) => { h.on[e] = f; } };
    isDestroyed = () => false;
    isVisible = () => h.visible;
    isFocused = () => h.focused;
    getNativeWindowHandle = () => Buffer.alloc(8);
    loadURL = async () => undefined;
    on = (e: string, f: () => void) => { h.on[e] = f; };
    setFocusable = (v: boolean) => { h.calls.push(`focusable:${v}`); };
    focus = () => { h.calls.push('focus'); h.focused = true; };
    // Electron: orderOut + orderBack, and the window gets its `blur` event.
    blur = () => { h.calls.push('blur'); h.focused = false; h.on.blur?.(); };
    showInactive = () => { h.calls.push('showInactive'); h.visible = true; };
    hide = () => { h.calls.push('hide'); h.visible = false; h.focused = false; };
    destroy = () => undefined;
    setAlwaysOnTop = () => undefined;
    setVisibleOnAllWorkspaces = () => undefined;
    setIgnoreMouseEvents = () => undefined;
    setBounds = () => undefined;
  }
  const r = { x: 0, y: 0, width: 1000, height: 800 };
  return { BrowserWindow, screen: { on: () => undefined, removeListener: () => undefined, getPrimaryDisplay: () => ({ id: 1, bounds: r, workArea: r }) } };
});

import { NotchPill } from './notch-pill-window';
import type { PendingView } from './permission-approval';

const view = (over: Partial<PendingView> = {}): PendingView => ({
  id: 'r1', nonce: 'n', sessionId: 's1', toolName: 'AskUserQuestion', cwd: '/x', canAllow: false,
  preview: { summary: '', lines: [], hiddenLines: 0, clipped: false },
  questions: [{ question: 'q', header: '', multiSelect: false, options: [{ label: 'A', description: '' }], hasPreviews: false }],
  startedMs: 0, expiresMs: 1, ...over,
});

const GIVEN_BACK = ['focusable:false', 'blur', 'showInactive'];
let pill: NotchPill;

beforeEach(async () => {
  Object.assign(h, { calls: [], on: {}, visible: false, focused: false });
  pill = new NotchPill({ url: '', preload: '', title: '', liveSessions: async () => new Map(), open: () => undefined });
  pill.setEnabled(true);
  await pill.setRequests([view()]);
  h.calls.length = 0;
});

it('the pill can be closed: a window that refuses cancels every quit of the app (Electron)', () => {
  expect(h.options.closable).not.toBe(false);
});

describe('the pill and the keyboard', () => {
  it('a click into the field takes it once; Esc gives it back and leaves the card up', () => {
    pill.setKeyboard(true, 'r1');
    pill.setKeyboard(true, 'r1');
    expect(h.calls).toEqual(['focusable:true', 'focus']);
    h.calls.length = 0;
    pill.setKeyboard(false);
    pill.setKeyboard(false);
    expect(h.calls).toEqual(GIVEN_BACK);
    expect(h.visible).toBe(true);
  });

  it('never without a question on screen', async () => {
    await pill.setRequests([view({ toolName: 'Bash', questions: null })]);
    pill.setKeyboard(true, 'r1');
    await pill.setRequests([]);
    pill.setKeyboard(true, 'r1');
    pill.setKeyboard('yes');
    expect(h.calls.filter((c) => c !== 'hide')).toEqual([]);
  });

  it('gives it back when the answer is sent', () => {
    pill.setKeyboard(true, 'r1');
    h.calls.length = 0;
    pill.decide('r1', 's1', 'n', 'answer', []);
    expect(h.calls).toEqual(GIVEN_BACK);
  });

  it('gives it back when the question goes away under the user (timeout, answered in the terminal)', async () => {
    pill.setKeyboard(true, 'r1');
    h.calls.length = 0;
    await pill.setRequests([]);
    expect(h.calls.slice(0, 2)).toEqual(['focusable:false', 'blur']);
    expect(h.visible).toBe(false);
    expect(h.focused).toBe(false);
  });

  it('gives it back when that question goes, although another one still waits', async () => {
    await pill.setRequests([view(), view({ id: 'r2' })]);
    pill.setKeyboard(true, 'r1');
    await pill.setRequests([view(), view({ id: 'r2' })]);
    h.calls.length = 0;
    await pill.setRequests([view({ id: 'r2' })]);
    expect(h.calls).toEqual(GIVEN_BACK);
    // And an id that is not pending gets nothing.
    h.calls.length = 0;
    pill.setKeyboard(true, 'r1');
    expect(h.calls).toEqual([]);
  });

  it('app shortcuts do not reach the menu while it has the keyboard; editing keys do', () => {
    const press = (key: string, meta = true) => {
      let stopped = false;
      (h.on['before-input-event'] as unknown as (e: object, i: object) => void)({ preventDefault: () => { stopped = true; } }, { key, meta });
      return stopped;
    };
    expect(['r', 'R', 'w', 'q', ',', 'm', 'h', 'Tab'].map((k) => press(k))).toEqual(Array(8).fill(true));
    expect(['v', 'c', 'x', 'a', 'z', 'Z', 'Enter', 'Backspace', 'ArrowLeft'].map((k) => press(k))).toEqual(Array(9).fill(false));
    expect(['q', 'w', '中', 'Escape', 'Tab'].map((k) => press(k, false))).toEqual(Array(5).fill(false));
  });

  it('a click in another window has taken it already: nothing is moved, and the pill cannot take it again', () => {
    pill.setKeyboard(true, 'r1');
    h.calls.length = 0;
    h.focused = false;
    h.on.blur();
    expect(h.calls).toEqual(['focusable:false']);
  });
});
