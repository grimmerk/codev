import { describe, expect, it } from 'vitest';
import { isLaunchTerminal } from './launch-terminals';
import {
  isShellProgram,
  planTermRun,
  SHELL_QUIET_MS,
  shellSettled,
  termRunBytes,
} from './term-run';

describe('Run in Term tab', () => {
  it('knows a shell by name, a login shell and a path included', () => {
    for (const name of ['zsh', '-zsh', 'bash', '/bin/zsh', 'fish', ' zsh ']) {
      expect(isShellProgram(name)).toBe(true);
    }
    for (const name of [
      'claude',
      'node',
      'vim',
      'zsh-helper',
      '',
      null,
      undefined,
      3,
    ]) {
      expect(isShellProgram(name)).toBe(false);
    }
  });

  it('types one line, clearing a half-typed prompt first, and presses Return', () => {
    expect(termRunBytes('  git status ')).toBe('\u0015git status\r');
    expect(termRunBytes('printf "a\tb"')).toBe('\u0015printf "a\tb"\r');
  });

  it('refuses text that is not a single line', () => {
    for (const text of [
      '',
      '   ',
      'ls\nrm -rf x',
      'ls\r',
      'a\u001b[A',
      'a\u0003',
      42,
      null,
    ]) {
      expect(termRunBytes(text)).toBeNull();
    }
  });

  it('writes only when a shell is in front', () => {
    expect(planTermRun('ls', { spawned: true, program: 'zsh' })).toEqual({
      write: '\u0015ls\r',
      result: { ok: true },
    });
    expect(planTermRun('ls', { spawned: true, program: 'claude' })).toEqual({
      write: null,
      result: { ok: false, reason: 'busy', program: 'claude' },
    });
    // node-pty could not say: not a shell, so nothing is typed.
    expect(
      planTermRun('ls', { spawned: true, program: undefined }).write,
    ).toBeNull();
    expect(planTermRun('ls', { spawned: false, program: null })).toEqual({
      write: null,
      result: { ok: false, reason: 'not-started' },
    });
    expect(
      planTermRun('a\nb', { spawned: true, program: 'zsh' }).result,
    ).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('waits for a starting shell: printed, then quiet', () => {
    expect(shellSettled(0, 10_000)).toBe(false); // nothing printed yet
    expect(shellSettled(9_900, 10_000)).toBe(false); // still printing
    expect(shellSettled(10_000 - SHELL_QUIET_MS, 10_000)).toBe(true);
    // A shell that is not ready yet is "not started": the caller retries.
    expect(
      planTermRun('ls', { spawned: true, program: 'zsh', ready: false }),
    ).toEqual({ write: null, result: { ok: false, reason: 'not-started' } });
    expect(
      planTermRun('ls', { spawned: true, program: 'zsh', ready: true }).write,
    ).toBe('\u0015ls\r');
  });

  it('accepts only a known terminal for a one-off launch', () => {
    expect(isLaunchTerminal('ghostty')).toBe(true);
    expect(isLaunchTerminal('codev')).toBe(true);
    expect(isLaunchTerminal('rex')).toBe(true);
    expect(isLaunchTerminal('Ghostty')).toBe(false);
    expect(isLaunchTerminal('rm -rf')).toBe(false);
    expect(isLaunchTerminal(undefined)).toBe(false);
  });
});
