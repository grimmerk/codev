import { describe, expect, it } from 'vitest';

import { memoryNotAppliedLabels, shellFileNotice } from './accounts-sh-notice';

describe('shellFileNotice (#163)', () => {
  it('says nothing when the file matches and matched at launch', () => {
    expect(shellFileNotice({ state: 'ok' }, { state: 'ok' }, true)).toBeNull();
    expect(shellFileNotice(null, null, false)).toBeNull();
  });

  it('warns, names the account, and offers a rewrite when memory is not applied', () => {
    const n = shellFileNotice(
      { state: 'differs', memoryNotApplied: ['work'] },
      { state: 'ok' },
      true,
    );
    expect(n?.level).toBe('warning');
    expect(n?.offerRewrite).toBe(true);
    expect(n?.text).toContain('"work"');
    expect(n?.text).toContain('that account with its own memory');
  });

  it('warns without naming anyone when only other lines differ', () => {
    const n = shellFileNotice({ state: 'differs', memoryNotApplied: [] }, null, false);
    expect(n?.level).toBe('warning');
    expect(n?.text).not.toContain('Memory sharing');
    // A dev build does not rewrite at launch, so it must not promise that.
    expect(n?.text).not.toContain('every launch');
    expect(n?.text).toContain('codev account regenerate');
  });

  it('warns that a missing file means no `claude <account>`', () => {
    const n = shellFileNotice({ state: 'missing' }, null, true);
    expect(n?.level).toBe('warning');
    expect(n?.text).toContain('missing');
  });

  it('tells, without alarm, that the launch rewrote a stale file', () => {
    const n = shellFileNotice(
      { state: 'ok' },
      { state: 'differs', memoryNotApplied: ['work'] },
      true,
    );
    expect(n?.level).toBe('info');
    expect(n?.offerRewrite).toBe(false);
    expect(n?.text).toContain('open a new tab');
  });

  it('prefers the live problem over the launch history', () => {
    const n = shellFileNotice(
      { state: 'differs', memoryNotApplied: [] },
      { state: 'differs', memoryNotApplied: [] },
      true,
    );
    expect(n?.level).toBe('warning');
  });
});

describe('memoryNotAppliedLabels', () => {
  it('marks only the accounts the file fails', () => {
    expect([...memoryNotAppliedLabels({ state: 'differs', memoryNotApplied: ['a', 'b'] })]).toEqual(['a', 'b']);
    expect(memoryNotAppliedLabels({ state: 'ok' }).size).toBe(0);
    expect(memoryNotAppliedLabels(null).size).toBe(0);
  });
});
