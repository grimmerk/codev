import { describe, expect, it } from 'vitest';

import { isPlainKey } from './QuoteLayer';

const press = (key: string, code: string, over = {}) =>
  isPlainKey('q', { key, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, ...over });

describe('isPlainKey', () => {
  it('is q, wherever the layout has it', () => {
    expect(press('q', 'KeyQ')).toBe(true);
    expect(press('q', 'KeyA')).toBe(true); // AZERTY
    expect(press('a', 'KeyQ')).toBe(false);
    expect(press('Q', 'KeyQ')).toBe(true); // Caps Lock
  });

  it('is the physical key on a layout without Latin letters', () => {
    expect(press('ㄆ', 'KeyQ')).toBe(true);
    expect(press('й', 'KeyQ')).toBe(true);
    expect(press('ㄇ', 'KeyA')).toBe(false);
  });

  it('is nothing with a modifier, while held down, or inside an input method', () => {
    for (const over of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }]) {
      expect(press('q', 'KeyQ', over)).toBe(false);
    }
  });
});
