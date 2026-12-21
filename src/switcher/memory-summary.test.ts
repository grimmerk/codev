import { describe, expect, it } from 'vitest';

import { memorySummaryOf } from './memory-summary';

describe('memorySummaryOf', () => {
  it('is empty without a memory reading', () => {
    expect(memorySummaryOf({ memory: undefined })).toBe('');
  });

  it('states both swap figures as the whole machine and names the pressure level', () => {
    const at = (level: number) =>
      memorySummaryOf({
        memory: { swapUsedMb: 2048, swapTotalMb: 3072, level },
      });
    expect(at(1)).toBe(
      'machine swap 2.0GB in use by every app, not only Claude Code (swap file 3.0GB, grows on demand, not a limit) · pressure normal',
    );
    expect(at(2)).toMatch(/pressure warn$/);
    expect(at(3)).toMatch(/pressure warn$/);
    expect(at(4)).toMatch(/pressure critical$/);
  });
});
