import { describe, expect, it } from 'vitest';

import {
  DIVIDER_WIDTH,
  MIN_LIST_WIDTH,
  MIN_PANEL_WIDTH,
  PANEL_SETTING_KEY,
  PANEL_SHOWN_KEY,
  PANEL_WIDTH_KEY,
  panelLayout,
  readPanelSetting,
  readPanelShown,
  readPanelWidth,
  store,
} from './panel-layout';

const memory = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
};

describe('panelLayout', () => {
  it('never takes the list below its minimum, at any window or wanted width', () => {
    for (let win = 400; win <= 2400; win += 7) {
      for (const wanted of [null, 1, 320, 500, 5000]) {
        const { fits, width } = panelLayout(win, wanted);
        if (!fits) {
          expect(width).toBe(0);
          expect(win).toBeLessThan(MIN_LIST_WIDTH + MIN_PANEL_WIDTH + DIVIDER_WIDTH);
          continue;
        }
        expect(width).toBeGreaterThanOrEqual(MIN_PANEL_WIDTH);
        expect(win - width - DIVIDER_WIDTH).toBeGreaterThanOrEqual(MIN_LIST_WIDTH);
      }
    }
  });

  it('fits the default 800 px window, not the 640 px minimum one', () => {
    expect(panelLayout(800, null).fits).toBe(true);
    expect(panelLayout(640, null).fits).toBe(false);
  });

  it('comes back to the dragged width when the window is wide again', () => {
    expect(panelLayout(800, 700).width).toBeLessThan(700);
    expect(panelLayout(1400, 700).width).toBe(700);
  });
});

describe('stored values', () => {
  it('is off until the setting says on, and then shown until hidden', () => {
    const s = memory();
    expect(readPanelSetting(s)).toBe(false);
    store(s, PANEL_SETTING_KEY, 'on');
    expect(readPanelSetting(s)).toBe(true);
    expect(readPanelShown(s)).toBe(true);
    store(s, PANEL_SHOWN_KEY, '0');
    expect(readPanelShown(s)).toBe(false);
  });

  it('takes a missing, reset or broken width as never dragged', () => {
    const s = memory();
    for (const raw of [null, '', 'wide', '-3', 'NaN']) {
      if (raw !== null) store(s, PANEL_WIDTH_KEY, raw);
      expect(readPanelWidth(s)).toBeNull();
    }
    store(s, PANEL_WIDTH_KEY, '444');
    expect(readPanelWidth(s)).toBe(444);
  });

  it('survives storage that throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(readPanelSetting(broken)).toBe(false);
    expect(readPanelWidth(broken)).toBeNull();
    expect(() => store(broken, PANEL_WIDTH_KEY, '1')).not.toThrow();
  });
});
