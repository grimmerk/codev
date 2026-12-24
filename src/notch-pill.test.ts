import { describe, expect, it } from 'vitest';

import {
  attentionEntries,
  BUILT_IN_SAFE_TOP,
  clampText,
  createHoverReport,
  type DisplayLike,
  looksNotched,
  MAX_PILL_ITEMS,
  pillBounds,
  pillPlacement,
  pillLabel,
  pillTitle,
  pillView,
  waitedFor,
} from './notch-pill';
import { mergeTermStatus } from './program-status';

const live = (...ids: string[]) => (id: string) => ids.includes(id);

describe('attentionEntries', () => {
  it('keeps only running sessions that need attention, newest first', () => {
    const statuses = {
      a: { status: 'needs-attention', timestamp: 100 },
      b: { status: 'working', timestamp: 300 },
      c: { status: 'needs-attention', timestamp: 200 },
      dead: { status: 'needs-attention', timestamp: 999 },
      d: { status: 'idle', timestamp: 500 },
    };
    expect(attentionEntries(statuses, live('a', 'b', 'c', 'd'))).toEqual([
      { sessionId: 'c', since: 200 },
      { sessionId: 'a', since: 100 },
    ]);
  });

  it('ignores a status file whose session is not running (no SessionEnd hook ran)', () => {
    expect(attentionEntries({ gone: { status: 'needs-attention', timestamp: 5 } }, live())).toEqual([]);
  });

  it('orders equal timestamps by id, so the pill text does not flip between updates', () => {
    const s = {
      z: { status: 'needs-attention', timestamp: 7 },
      m: { status: 'needs-attention', timestamp: 7 },
    };
    const ids = attentionEntries(s, live('z', 'm')).map((e) => e.sessionId);
    expect(ids).toEqual(['m', 'z']);
    // Insertion order does not matter.
    const reversed = { m: s.m, z: s.z };
    expect(attentionEntries(reversed, live('z', 'm')).map((e) => e.sessionId)).toEqual(ids);
  });

  it('survives malformed entries and a missing timestamp', () => {
    const s: Record<string, unknown> = {
      a: null,
      b: 'needs-attention',
      c: { status: 'needs-attention' },
      d: { status: 'needs-attention', timestamp: Number.NaN },
    };
    expect(attentionEntries(s, live('a', 'b', 'c', 'd'))).toEqual([
      { sessionId: 'c', since: 0 },
      { sessionId: 'd', since: 0 },
    ]);
  });

  it('counts a Term-tab session the program reports as blocked, with its line', () => {
    // The hook says working; Claude Code itself says it waits on a question.
    const merged = mergeTermStatus(
      { t: { status: 'working', timestamp: 10 } },
      {
        sessionId: 't',
        record: { state: 'blocked', kind: 'question', msg: 'answer: tea or coffee?', at: 20_000 },
      },
    );
    expect(attentionEntries(merged, live('t'))).toEqual([
      { sessionId: 't', since: 20, detail: 'answer: tea or coffee?' },
    ]);
  });
});

describe('clampText', () => {
  it('flattens whitespace and keeps short text as is', () => {
    expect(clampText('  fix\n the   build ', 40)).toBe('fix the build');
  });

  it('cuts at a code point, never inside an emoji or a surrogate pair', () => {
    const t = clampText('🚀🚀🚀🚀🚀', 3);
    expect(t).toBe('🚀🚀…');
    expect(Array.from(t)).toHaveLength(3);
  });

  it('never returns more than max characters', () => {
    for (const max of [0, 1, 2, 5, 10]) {
      expect(Array.from(clampText('abcdefghijklmnop', max)).length).toBeLessThanOrEqual(max);
    }
  });
});

describe('pillTitle', () => {
  it('takes the first non-blank candidate, else the short id', () => {
    expect(pillTitle('0123456789', [undefined, '  ', 'first prompt', 'proj'])).toBe('first prompt');
    expect(pillTitle('0123456789', [null, ''])).toBe('01234567');
  });
});

describe('pillLabel / pillView', () => {
  it('says how many and names the newest', () => {
    expect(pillLabel(1, 'deploy fix')).toBe('● 1 needs you · deploy fix');
    expect(pillLabel(3, 'deploy fix')).toBe('● 3 need you · deploy fix');
  });

  it('clamps the title in the pill', () => {
    const label = pillLabel(2, 'x'.repeat(200), 10);
    expect(label).toBe(`● 2 need you · ${'x'.repeat(9)}…`);
  });

  it('is hidden with no sessions', () => {
    expect(pillView([]).visible).toBe(false);
  });

  it('lists at most MAX_PILL_ITEMS and counts the rest', () => {
    const items = Array.from({ length: MAX_PILL_ITEMS + 2 }, (_, i) => ({
      sessionId: `s${i}`,
      title: `t${i}`,
      since: 100 - i,
    }));
    const v = pillView(items);
    expect(v.visible).toBe(true);
    expect(v.label).toBe(`● ${MAX_PILL_ITEMS + 2} need you · t0`);
    expect(v.items.map((i) => i.sessionId)).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(v.more).toBe(2);
  });
});

describe('waitedFor', () => {
  it('reads as a short duration', () => {
    const now = 1_000_000 * 1000;
    expect(waitedFor(0, now)).toBe('');
    expect(waitedFor(1_000_000 - 3, now)).toBe('now');
    expect(waitedFor(1_000_000 - 45, now)).toBe('45s');
    expect(waitedFor(1_000_000 - 12 * 60, now)).toBe('12m');
    expect(waitedFor(1_000_000 - 3 * 3600, now)).toBe('3h');
    expect(waitedFor(1_000_000 - 2 * 86400, now)).toBe('2d');
    // A status written a moment "in the future" (clock skew) is not negative.
    expect(waitedFor(1_000_000 + 30, now)).toBe('now');
  });
});

// Measured shapes: a 14" MacBook Pro's built-in display at its default
// scaling (1512×982, 38 pt menu bar) and a 27" external display (24 pt).
const notchedBuiltIn: DisplayLike = {
  id: 1,
  internal: true,
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  workArea: { x: 0, y: 38, width: 1512, height: 944 },
};
const external: DisplayLike = {
  id: 2,
  internal: false,
  bounds: { x: 1512, y: -200, width: 2560, height: 1440 },
  workArea: { x: 1512, y: -176, width: 2560, height: 1416 },
};
const oldBuiltIn: DisplayLike = {
  id: 3,
  internal: true,
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
};

describe('display choice and position', () => {
  it('detects a notch by the built-in menu bar height only', () => {
    expect(looksNotched(notchedBuiltIn)).toBe(true);
    expect(looksNotched(oldBuiltIn)).toBe(false);
    // An external display with a tall menu bar (a scaled mode) has no notch.
    expect(looksNotched({ ...external, workArea: { ...external.workArea, y: -160 } })).toBe(false);
  });

  // A fake `screen` with every display attached, as Electron reports them.
  const screenOf = (displays: DisplayLike[], primary: DisplayLike) => ({
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => primary,
  });

  it('goes on the main display even when a notched built-in one is beside it', () => {
    // grimmerk/codev#245: an external monitor is main, the MacBook lid is open.
    // Listed first, the notched display is what the old choice picked.
    const p = pillPlacement(screenOf([notchedBuiltIn, external], external), { width: 380, height: 200 });
    expect(p.bounds.x).toBeGreaterThanOrEqual(external.bounds.x);
    expect(p.bounds.x + p.bounds.width).toBeLessThanOrEqual(
      external.bounds.x + external.bounds.width,
    );
    expect(p.bounds.y).toBe(-176);
    expect(p.notched).toBe(false);
  });

  it('sits under the notch, notch-styled, when the notched MacBook is main', () => {
    expect(pillPlacement(screenOf([external, notchedBuiltIn], notchedBuiltIn), { width: 380, height: 200 })).toEqual({
      bounds: { x: 566, y: 38, width: 380, height: 200 },
      notched: true,
    });
    // An older built-in display as main: under its menu bar, floating style.
    expect(pillPlacement(screenOf([oldBuiltIn], oldBuiltIn), { width: 380, height: 200 }).notched).toBe(false);
  });

  it('centres under the menu bar, in the display’s own coordinates', () => {
    expect(pillBounds(notchedBuiltIn, { width: 380, height: 200 })).toEqual({
      x: 566,
      y: 38,
      width: 380,
      height: 200,
    });
    // A display left of / above the main one has negative coordinates.
    expect(pillBounds(external, { width: 380, height: 200 })).toEqual({
      x: 1512 + 1090,
      y: -176,
      width: 380,
      height: 200,
    });
  });

  it('never puts the pill in the notch row of a built-in display with a hidden menu bar', () => {
    const autoHide = { ...notchedBuiltIn, workArea: { ...notchedBuiltIn.bounds } };
    expect(pillBounds(autoHide, { width: 380, height: 200 }).y).toBe(BUILT_IN_SAFE_TOP);
    // An external display has no notch: the top edge is fine there.
    const extAutoHide = { ...external, workArea: { ...external.bounds } };
    expect(pillBounds(extAutoHide, { width: 380, height: 200 }).y).toBe(-200);
  });

  it('never makes the window wider than the display', () => {
    const tiny = { ...external, bounds: { ...external.bounds, width: 300 } };
    expect(pillBounds(tiny, { width: 380, height: 200 }).width).toBe(300);
  });
});

describe('createHoverReport', () => {
  it('reports once when the pointer comes and once when it leaves', () => {
    const seen: boolean[] = [];
    const hover = createHoverReport((over) => seen.push(over));
    hover.move();
    hover.move();
    hover.leave();
    hover.leave();
    expect(seen).toEqual([true, false]);
  });

  it('reports the next card too when the window was hidden under the pointer', () => {
    // Allow hides the window: no `mouseleave`, then the next card's first move.
    const seen: boolean[] = [];
    const hover = createHoverReport((over) => seen.push(over));
    hover.move();
    hover.hidden();
    hover.move();
    expect(seen).toEqual([true, true]);
  });
});
