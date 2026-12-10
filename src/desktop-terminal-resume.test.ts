import { describe, expect, it } from 'vitest';
import {
  DESKTOP_RUNNING_REASON,
  desktopTerminalResumeRefusal,
  modifiedOpenFor,
  opensInDesktop,
  refusesTerminalResume,
} from './desktop-terminal-resume';

const desktop = 'claude-desktop';

describe('⌘↩ / ⌘-click on a row (#167)', () => {
  it('resumes a closed Claude Desktop session in a terminal', () => {
    expect(modifiedOpenFor({ entrypoint: desktop })).toEqual({ kind: 'terminal' });
    expect(modifiedOpenFor({ entrypoint: desktop, isActive: false })).toEqual({ kind: 'terminal' });
  });

  it('refuses while Desktop is running it: two writers of one transcript', () => {
    expect(modifiedOpenFor({ entrypoint: desktop, isActive: true })).toEqual({
      kind: 'refuse',
      reason: DESKTOP_RUNNING_REASON,
    });
  });

  it('refuses an expired Desktop session, which has nothing to resume', () => {
    const r = modifiedOpenFor({ entrypoint: desktop, expired: true });
    expect(r.kind).toBe('refuse');
  });

  it('opens every other row as plain ↩ does, running or not', () => {
    for (const entrypoint of [undefined, 'cli', 'claude-vscode']) {
      expect(modifiedOpenFor({ entrypoint })).toEqual({ kind: 'open' });
      expect(modifiedOpenFor({ entrypoint, isActive: true })).toEqual({ kind: 'open' });
    }
  });

  it('agrees with the palette’s reason for every row shape', () => {
    // The key/click path and the palette's `when` must never disagree on
    // whether a Desktop row may go to a terminal.
    for (const entrypoint of [undefined, desktop, 'claude-vscode']) {
      for (const isActive of [false, true]) {
        for (const expired of [false, true]) {
          const row = { entrypoint, isActive, expired };
          const action = modifiedOpenFor(row);
          const reason = desktopTerminalResumeRefusal(row);
          if (action.kind === 'terminal') expect(reason).toBeNull();
          if (action.kind === 'refuse') expect(reason).toBe(action.reason);
          if (entrypoint === desktop) expect(action.kind).not.toBe('open');
        }
      }
    }
  });
});

describe('openSession’s routing (main)', () => {
  it('a Desktop session opens in Desktop unless the terminal was asked for', () => {
    expect(opensInDesktop(desktop, false)).toBe(true);
    expect(opensInDesktop(desktop, true)).toBe(false);
    expect(opensInDesktop('claude-vscode', false)).toBe(false);
    expect(opensInDesktop(undefined, false)).toBe(false);
  });

  it('a terminal resume of a running session is refused whatever the renderer sent', () => {
    expect(refusesTerminalResume(true, true)).toBe(true);
    expect(refusesTerminalResume(false, true)).toBe(false);
    // Plain ↩ on a running session is a switch, never refused here.
    expect(refusesTerminalResume(true, false)).toBe(false);
  });
});
