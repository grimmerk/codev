import { describe, expect, it } from 'vitest';
import {
  buildChecklist,
  checklistSummary,
  isTickKey,
  openButtonState,
  openSetKey,
  setAllTicks,
  toggleTick,
} from './list-checklist';

const members = ['a', 'b', 'c', 'd', 'e'].map((sessionId) => ({ sessionId }));
const facts = (
  over: {
    unticked?: string[];
    running?: string[];
    expired?: string[];
    shown?: string[];
  } = {},
) => ({
  members,
  unticked: new Set(over.unticked ?? []),
  isRunning: (m: { sessionId: string }) =>
    (over.running ?? []).includes(m.sessionId),
  isExpired: (m: { sessionId: string }) =>
    (over.expired ?? []).includes(m.sessionId),
  shownIds: new Set(over.shown ?? members.map((m) => m.sessionId)),
});
const ids = (ms: { sessionId: string }[]) => ms.map((m) => m.sessionId);
const button = (
  over: Parameters<typeof facts>[0],
  armed = false,
  opening = false,
) =>
  openButtonState(buildChecklist(facts(over)), {
    armed,
    opening,
    projected: '1GB',
  });

describe('buildChecklist', () => {
  it('starts with every member not running ticked, in list order', () => {
    const c = buildChecklist(facts({ running: ['b'] }));
    expect(ids(c.toOpen)).toEqual(['a', 'c', 'd', 'e']);
    expect(c.openCount).toBe(4);
  });

  it('never opens a running member, ticked or not', () => {
    const c = buildChecklist(
      facts({ running: ['a', 'b'], unticked: ['b', 'c'] }),
    );
    expect([...c.tickableIds]).toEqual(['c', 'd', 'e']);
    expect(ids(c.toOpen)).toEqual(['d', 'e']);
  });

  it('keeps ticks a search hides, opens them, and counts them apart', () => {
    const c = buildChecklist(
      facts({ unticked: ['a', 'd'], shown: ['a', 'b'] }),
    );
    expect(ids(c.toOpen)).toEqual(['b', 'c', 'e']);
    expect(c.openCount).toBe(3);
    expect(c.hiddenTicked).toBe(2);
    expect(checklistSummary(c)).toBe(
      'Ticked 3 of 5 not running · includes 2 not shown',
    );
  });

  it('sends an expired member (main reports the skip) but does not count it as opening', () => {
    const c = buildChecklist(facts({ expired: ['c'] }));
    expect(ids(c.toOpen)).toContain('c');
    expect(c.openCount).toBe(4);
    expect(checklistSummary(c)).toBe(
      'Ticked 5 of 5 not running · 1 expired, will be skipped',
    );
  });
});

describe('setAllTicks', () => {
  it('none, then a few by hand, opens exactly those', () => {
    const none = setAllTicks(facts(), false, false);
    const picked = toggleTick(toggleTick(none, 'd'), 'b');
    expect(
      ids(buildChecklist({ ...facts(), unticked: picked }).toOpen),
    ).toEqual(['b', 'd']);
  });

  it('a session that ends after "none" does not come back ticked', () => {
    const none = setAllTicks(facts({ running: ['c'] }), false, false);
    expect(buildChecklist({ ...facts(), unticked: none }).toOpen).toEqual([]);
  });

  it('"none" reaches a running member the search hides, when every box is shown', () => {
    const f = facts({ running: ['c'], shown: ['a', 'b', 'd', 'e'] });
    const none = setAllTicks(f, buildChecklist(f).partlyShown, false);
    expect(buildChecklist({ ...facts(), unticked: none }).toOpen).toEqual([]);
  });

  it('changes only the rows shown while some boxes are off screen', () => {
    const f = facts({ shown: ['a', 'b'] });
    const { partlyShown } = buildChecklist(f);
    expect(partlyShown).toBe(true);
    const none = setAllTicks(f, partlyShown, false);
    expect(ids(buildChecklist({ ...f, unticked: none }).toOpen)).toEqual([
      'c',
      'd',
      'e',
    ]);
    const onlyShown = setAllTicks(
      { ...f, unticked: new Set(ids(members)) },
      partlyShown,
      true,
    );
    expect(ids(buildChecklist({ ...f, unticked: onlyShown }).toOpen)).toEqual([
      'a',
      'b',
    ]);
  });

  it('a hidden running member does not count as a box off screen', () => {
    expect(
      buildChecklist(facts({ running: ['e'], shown: ['a', 'b', 'c', 'd'] }))
        .partlyShown,
    ).toBe(false);
  });
});

describe('openButtonState', () => {
  it('is pressable exactly when something can open', () => {
    expect(button({ unticked: ['a'] })).toEqual({
      label: '▶ open 4',
      idle: false,
    });
    expect(button({ unticked: ['a'] }, true)).toEqual({
      label: 'open 4 · ~1GB?',
      idle: false,
    });
    expect(button({}, true, true).idle).toBe(true);
    expect(button({ running: ['a', 'b', 'c', 'd', 'e'] })).toEqual({
      label: 'all running',
      idle: true,
    });
    expect(button({ unticked: ['a', 'b', 'c', 'd', 'e'] })).toEqual({
      label: 'none ticked',
      idle: true,
    });
    expect(button({ unticked: ['a', 'b', 'c', 'd'], expired: ['e'] })).toEqual({
      label: 'only expired ticked',
      idle: true,
    });
  });
});

describe('openSetKey', () => {
  const keyOf = (over: Parameters<typeof facts>[0], list = 'l') =>
    openSetKey(list, buildChecklist(facts(over)));

  it('changes with the set that would open, whatever changed it', () => {
    const armed = keyOf({ running: ['c'] });
    expect(keyOf({ running: ['c'], unticked: ['a'] })).not.toBe(armed);
    // c stopped running after the first press and is ticked by default.
    expect(keyOf({})).not.toBe(armed);
    expect(keyOf({ running: ['c'] }, 'other list')).not.toBe(armed);
  });

  it('keeps two sets apart when an id holds the separator', () => {
    const key = (...ids: string[]) =>
      openSetKey('l', { toOpen: ids.map((sessionId) => ({ sessionId })) });
    expect(key('x,y', 'z')).not.toBe(key('x', 'y,z'));
  });

  it('does not change when a search only hides rows', () => {
    expect(keyOf({ shown: ['a'] })).toBe(keyOf({}));
  });
});

describe('isTickKey', () => {
  const key = {
    key: '≈',
    code: 'KeyX',
    altKey: true,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
  };
  it('is ⌥X by its physical key, and nothing that types or that an IME owns', () => {
    expect(isTickKey(key)).toBe(true);
    expect(isTickKey({ ...key, key: 'x', altKey: false })).toBe(false);
    expect(isTickKey({ ...key, code: 'KeyR' })).toBe(false);
    expect(isTickKey({ ...key, metaKey: true })).toBe(false);
    expect(isTickKey({ ...key, isComposing: true })).toBe(false);
    expect(isTickKey({ ...key, keyCode: 229 })).toBe(false);
  });
});
