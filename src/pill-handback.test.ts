import { describe, expect, it } from 'vitest';

import {
  HANDBACK_AFTER_MS,
  HANDBACK_BEFORE_MS,
  HandbackTracker,
  pressKindOf,
} from './pill-handback';

const OWN = 500;
const TERMINAL = 663;

/** A hover with the front app already known. */
const hover = (front: number | null = TERMINAL) => {
  const t = new HandbackTracker(OWN);
  t.enter();
  t.front(front);
  return t;
};

describe('HandbackTracker: a click on the pill that made CodeV active', () => {
  it('gives the front back after Allow / Deny / the card, whichever event comes first', () => {
    const a = hover();
    expect(a.pressed('stay', 10_000)).toBeNull();
    expect(a.becameActive(10_020)).toBe(TERMINAL);

    const b = hover();
    expect(b.becameActive(10_000)).toBeNull();
    expect(b.pressed('stay', 10_000 + HANDBACK_BEFORE_MS)).toBe(TERMINAL);

    const c = hover();
    c.pressed('stay', 10_000);
    expect(c.becameActive(10_000 + HANDBACK_AFTER_MS)).toBe(TERMINAL);
  });

  it('leaves a click that switches to a session alone (its terminal comes forward)', () => {
    const t = hover();
    t.pressed('open', 10_000);
    expect(t.becameActive(10_010)).toBeNull();
  });

  it('an Open click spends its activation: an Allow right after it does not take the front back', () => {
    const t = hover();
    t.pressed('open', 10_000);
    t.becameActive(10_010);
    // The activation belonged to Open; this press has none of its own.
    expect(t.pressed('stay', 10_200)).toBeNull();
  });

  it('an activation is used once', () => {
    const t = hover();
    t.pressed('stay', 10_000);
    expect(t.becameActive(10_010)).toBe(TERMINAL);
    // A second activation with no press of its own does nothing by itself.
    expect(t.becameActive(10_020)).toBeNull();
  });

  it('an activation long before the press (⌃⌘R, then a click) is not the click’s', () => {
    const t = hover();
    t.becameActive(10_000);
    expect(t.pressed('stay', 10_000 + HANDBACK_BEFORE_MS + 1)).toBeNull();
    const late = hover();
    late.pressed('stay', 10_000);
    expect(late.becameActive(10_000 + HANDBACK_AFTER_MS + 1)).toBeNull();
  });

  it('hands back when the front app arrives after the click (the lookup is asynchronous)', () => {
    const t = new HandbackTracker(OWN);
    t.enter();
    t.pressed('stay', 10_000);
    expect(t.becameActive(10_010)).toBeNull();
    expect(t.front(TERMINAL)).toBe(TERMINAL);
    // Once.
    expect(t.front(TERMINAL)).toBeNull();
  });

  it('does nothing when CodeV was in front already, or the front app is unknown', () => {
    for (const front of [OWN, null, 0]) {
      const t = hover(front);
      t.pressed('stay', 10_000);
      expect(t.becameActive(10_010)).toBeNull();
    }
  });

  it('a new hover forgets the last one', () => {
    const t = hover();
    t.becameActive(10_000);
    t.enter();
    t.front(TERMINAL);
    expect(t.pressed('stay', 10_100)).toBeNull();
  });
});

describe('pressKindOf', () => {
  it('accepts only the two kinds the page sends', () => {
    expect(pressKindOf('open')).toBe('open');
    expect(pressKindOf('stay')).toBe('stay');
    expect(pressKindOf('allow')).toBeNull();
    expect(pressKindOf(undefined)).toBeNull();
  });
});
