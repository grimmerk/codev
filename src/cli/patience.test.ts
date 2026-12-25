import { describe, expect, it } from 'vitest';

import { answerOf, patience, shellAnswer } from './patience';

describe('patience', () => {
  it('the plain limit while there are cores to spare, more under load, never without end', () => {
    expect(patience(1000, 3, 10)).toBe(1000);
    expect(patience(1000, 42, 10)).toBe(4200);
    expect(patience(1000, 500, 10)).toBe(8000);
    // Windows and some containers report no load.
    expect(patience(1000, 0, 0)).toBe(1000);
  });
});

describe('an answer, and none', () => {
  it('an exit status is an answer; being stopped, not starting and a cut-off output are none', () => {
    // As execFile's callback gives them.
    expect(answerOf(null, 'out')).toBe('out');
    expect(answerOf({ killed: false, code: 1, signal: null }, 'half')).toBe('');
    expect(answerOf({ killed: true, code: null, signal: 'SIGTERM' }, 'half')).toBeNull();
    expect(answerOf({ killed: false, code: null, signal: 'SIGKILL' }, '')).toBeNull();
    expect(answerOf({ code: 'ENOENT' }, '')).toBeNull();
    expect(answerOf({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, 'half')).toBeNull();
  });

  it('of a real shell line', async () => {
    expect(await shellAnswer('echo yes', 60_000)).toBe('yes\n');
    expect(await shellAnswer('echo no | grep yes', 60_000)).toBe('');
    expect(await shellAnswer('sleep 30', 100)).toBeNull();
    expect(await shellAnswer('echo 12345678', 60_000, 4)).toBeNull();
    expect(await shellAnswer('/no/such/program', 60_000)).toBeNull();
  }, 60_000);
});
