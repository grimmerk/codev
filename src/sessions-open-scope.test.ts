import { describe, expect, it } from 'vitest';

import { opensLiveScope, readSessionsOpenScope, SESSIONS_OPEN_SCOPE_KEY } from './sessions-open-scope';

const store = (value: string | null) => ({ getItem: (k: string) => (k === SESSIONS_OPEN_SCOPE_KEY ? value : null) });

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

describe('opensLiveScope', () => {
  it('turns the live scope on at an open with Running only', () => {
    expect(opensLiveScope({ setting: 'live', liveOnly: false, viewingList: false })).toBe(true);
  });

  it('changes nothing with All, the default', () => {
    expect(opensLiveScope({ setting: 'all', liveOnly: false, viewingList: false })).toBe(false);
    expect(opensLiveScope({ setting: 'all', liveOnly: true, viewingList: false })).toBe(false);
  });

  it('leaves a saved list being viewed, and an already-live scope, alone', () => {
    expect(opensLiveScope({ setting: 'live', liveOnly: false, viewingList: true })).toBe(false);
    // Already live: no second selection reset or report refresh.
    expect(opensLiveScope({ setting: 'live', liveOnly: true, viewingList: false })).toBe(false);
  });
});
