import { describe, expect, it } from 'vitest';

import { attachIdOf, backgroundSwitchMessage, formatAttachCommand, isBackgroundKind } from './background-session';

describe('isBackgroundKind', () => {
  it('only the `bg` kind is a background session', () => {
    expect(isBackgroundKind('bg')).toBe(true);
    expect(isBackgroundKind('interactive')).toBe(false);
    expect(isBackgroundKind('')).toBe(false);
    expect(isBackgroundKind(undefined)).toBe(false);
  });
});

describe('attachIdOf', () => {
  it('takes the registration jobId', () => {
    expect(attachIdOf({ jobId: '7b2f1d4e', sessionId: '7b2f1d4e-2222-4222-8222-bbbbbbbbbbb2' })).toBe('7b2f1d4e');
  });

  it('falls back to the session id prefix when the file has no jobId', () => {
    expect(attachIdOf({ sessionId: '5a1e0c3d-1111-4111-8111-aaaaaaaaaaa1' })).toBe('5a1e0c3d');
    expect(attachIdOf({ jobId: '', sessionId: '5a1e0c3d-1111-4111-8111-aaaaaaaaaaa1' })).toBe('5a1e0c3d');
  });

  it('never returns an id that could end a shell or AppleScript string', () => {
    expect(attachIdOf({ jobId: 'a"; rm -rf ~', sessionId: '5a1e0c3d-1111-4111-8111-aaaaaaaaaaa1' })).toBe('5a1e0c3d');
    expect(attachIdOf({ jobId: '$(x)', sessionId: '"\'`$\\x;y|z' })).toBeNull();
  });
});

describe('formatAttachCommand', () => {
  it('runs the anchor account with CLAUDE_CONFIG_DIR unset', () => {
    expect(formatAttachCommand('7b2f1d4e', null)).toBe('env -u CLAUDE_CONFIG_DIR claude attach 7b2f1d4e');
  });

  it("sets another account's config dir, single-quoted, bypassing the dispatcher", () => {
    expect(formatAttachCommand('7b2f1d4e', "/Users/O'Brien/.claude-work")).toBe(
      "CLAUDE_CONFIG_DIR='/Users/O'\\''Brien/.claude-work' command claude attach 7b2f1d4e",
    );
  });
});

describe('backgroundSwitchMessage', () => {
  it('mentions the clipboard only when the command was copied', () => {
    expect(backgroundSwitchMessage(true)).toMatch(/clipboard/);
    expect(backgroundSwitchMessage(false)).not.toMatch(/clipboard/);
    expect(backgroundSwitchMessage(false)).toMatch(/⌘↩/);
  });
});
