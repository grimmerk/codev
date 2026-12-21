import { describe, expect, it } from 'vitest';

import { handBackTo, HANDBACK_AFTER_MS, HANDBACK_BEFORE_MS, pressKindOf, type HandbackFacts } from './pill-handback';

const OWN = 500;
const TERMINAL = 663;
const facts = (over: Partial<HandbackFacts> = {}): HandbackFacts => ({
  frontPid: TERMINAL,
  ownPid: OWN,
  press: { kind: 'stay', at: 10_000 },
  activeAt: 10_020,
  ...over,
});

describe('handBackTo: a click on the pill that made CodeV active', () => {
  it('gives the front back to the app that had it, for Allow / Deny / the card', () => {
    expect(handBackTo(facts())).toBe(TERMINAL);
    // The activation may arrive before the renderer's report of the press.
    expect(handBackTo(facts({ activeAt: 10_000 - HANDBACK_BEFORE_MS }))).toBe(TERMINAL);
    expect(handBackTo(facts({ activeAt: 10_000 + HANDBACK_AFTER_MS }))).toBe(TERMINAL);
  });

  it('leaves a click that switches to a session alone (its terminal comes forward)', () => {
    expect(handBackTo(facts({ press: { kind: 'open', at: 10_000 } }))).toBeNull();
  });

  it('does nothing when CodeV was in front already, or the front app is unknown', () => {
    expect(handBackTo(facts({ frontPid: OWN }))).toBeNull();
    expect(handBackTo(facts({ frontPid: null }))).toBeNull();
    expect(handBackTo(facts({ frontPid: 0 }))).toBeNull();
  });

  it('does nothing without both a press and an activation that belong together', () => {
    expect(handBackTo(facts({ press: null }))).toBeNull();
    expect(handBackTo(facts({ activeAt: null }))).toBeNull();
    // ⌃⌘R opened the switcher a second before the click: not the click's.
    expect(handBackTo(facts({ activeAt: 10_000 - HANDBACK_BEFORE_MS - 1 }))).toBeNull();
    expect(handBackTo(facts({ activeAt: 10_000 + HANDBACK_AFTER_MS + 1 }))).toBeNull();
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
