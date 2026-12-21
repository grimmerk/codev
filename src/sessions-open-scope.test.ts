import { describe, expect, it } from 'vitest';

import {
  openScopeChange,
  readSessionsOpenScope,
  SESSIONS_OPEN_SCOPE_KEY,
} from './sessions-open-scope';

const store = (value: string | null) => ({
  getItem: (k: string) => (k === SESSIONS_OPEN_SCOPE_KEY ? value : null),
});

describe('readSessionsOpenScope', () => {
  it('is All unless Running only was chosen', () => {
    expect(readSessionsOpenScope(store('live'))).toBe('live');
    expect(readSessionsOpenScope(store('all'))).toBe('all');
    expect(readSessionsOpenScope(store(null))).toBe('all');
    expect(readSessionsOpenScope(store('LIVE'))).toBe('all');
    expect(readSessionsOpenScope(undefined)).toBe('all');
  });

  it('is All when storage throws', () => {
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
    };
    expect(readSessionsOpenScope(throwing)).toBe('all');
  });
});

const open = (over: Partial<Parameters<typeof openScopeChange>[0]> = {}) =>
  openScopeChange({
    setting: 'live',
    liveOnly: false,
    liveFromSetting: false,
    viewingList: false,
    ...over,
  });

describe('openScopeChange', () => {
  it('turns the live scope on at an open with Running only', () => {
    expect(open()).toBe('live');
    // Already live: no second selection reset or report refresh.
    expect(open({ liveOnly: true, liveFromSetting: true })).toBeNull();
    expect(open({ liveOnly: true })).toBeNull();
  });

  it('changes nothing with All, the default, for a scope the chip turned on', () => {
    expect(open({ setting: 'all' })).toBeNull();
    expect(open({ setting: 'all', liveOnly: true })).toBeNull();
  });

  it('with All, undoes a live scope Running only had turned on (the setting was switched)', () => {
    expect(
      open({ setting: 'all', liveOnly: true, liveFromSetting: true }),
    ).toBe('all');
  });

  it('leaves a saved list being viewed alone, either way', () => {
    expect(open({ viewingList: true })).toBeNull();
    expect(
      open({
        setting: 'all',
        liveOnly: true,
        liveFromSetting: true,
        viewingList: true,
      }),
    ).toBeNull();
  });
});
