import { describe, expect, it } from 'vitest';

import { isExpiredRow, mergeExpired } from './session-expired';

describe('mergeExpired', () => {
  it('marks, clears, and keeps the same object when nothing changed', () => {
    const a = mergeExpired({}, { s1: true, s2: false });
    expect(a).toEqual({ s1: true });
    // Confirming what is known returns the very same object (no re-render).
    expect(mergeExpired(a, { s1: true, s2: false })).toBe(a);
    expect(mergeExpired(a, undefined)).toBe(a);
    // A later call can clear a mark, without touching the input.
    const b = mergeExpired(a, { s1: false, s3: true });
    expect(b).toEqual({ s3: true });
    expect(a).toEqual({ s1: true });
  });
});

describe('isExpiredRow', () => {
  it('is true only for a marked session that is not running', () => {
    const expired = { gone: true as const };
    expect(isExpiredRow({ sessionId: 'gone' }, expired)).toBe(true);
    expect(isExpiredRow({ sessionId: 'gone', isActive: true }, expired)).toBe(false);
    expect(isExpiredRow({ sessionId: 'other' }, expired)).toBe(false);
  });
});
