import { describe, expect, it } from 'vitest';
import { DEFAULT_AI_MODEL } from './ai-assistant-models';
import { normalizeAIOptions, positionNearCursor } from './ai-assistant-options';

describe('normalizeAIOptions', () => {
  it('nothing stored: default model, capture on, open-near-cursor off', () => {
    expect(normalizeAIOptions({})).toEqual({
      model: DEFAULT_AI_MODEL,
      captureSelection: true,
      openNearCursor: false,
    });
  });

  it('keeps stored values and ignores malformed ones', () => {
    expect(
      normalizeAIOptions({ model: 'claude-opus-5-5', captureSelection: false, openNearCursor: true }),
    ).toEqual({ model: 'claude-opus-5-5', captureSelection: false, openNearCursor: true });
    expect(
      normalizeAIOptions({ model: null, captureSelection: 'no', openNearCursor: 1 }),
    ).toEqual({ model: DEFAULT_AI_MODEL, captureSelection: true, openNearCursor: false });
  });
});

describe('positionNearCursor', () => {
  // A display whose work area starts below a 25px menu bar
  const workArea = { x: 0, y: 25, width: 1440, height: 875 };
  const size = { width: 800, height: 600 };

  it('opens below-right of the pointer when there is room', () => {
    expect(positionNearCursor({ x: 100, y: 100 }, size, workArea)).toEqual({ x: 112, y: 112 });
  });

  it('flips to the left/top of the pointer near the right/bottom edges', () => {
    expect(positionNearCursor({ x: 1400, y: 880 }, size, workArea)).toEqual({
      x: 1400 - 12 - 800,
      y: 880 - 12 - 600,
    });
  });

  it('stays inside the work area when neither side has room', () => {
    const pos = positionNearCursor({ x: 700, y: 400 }, { width: 1400, height: 860 }, workArea);
    expect(pos.x).toBeGreaterThanOrEqual(workArea.x);
    expect(pos.y).toBeGreaterThanOrEqual(workArea.y);
    expect(pos.x + 1400).toBeLessThanOrEqual(workArea.x + workArea.width);
    expect(pos.y + 860).toBeLessThanOrEqual(workArea.y + workArea.height);
  });

  it('respects a secondary display with a negative origin', () => {
    const left = { x: -1920, y: 0, width: 1920, height: 1080 };
    expect(positionNearCursor({ x: -50, y: 10 }, size, left)).toEqual({ x: -50 - 12 - 800, y: 22 });
  });
});
