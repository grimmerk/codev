import { describe, expect, it } from 'vitest';

import { patience } from './patience';

describe('patience', () => {
  it('the plain limit while there are cores to spare, more under load, never without end', () => {
    expect(patience(1000, 3, 10)).toBe(1000);
    expect(patience(1000, 42, 10)).toBe(4200);
    expect(patience(1000, 500, 10)).toBe(8000);
    // Windows and some containers report no load.
    expect(patience(1000, 0, 0)).toBe(1000);
  });
});
