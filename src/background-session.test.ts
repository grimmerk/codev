import { describe, expect, it } from 'vitest';

import {
  attachIdOf,
  backgroundSwitchMessage,
  branchedJobHint,
  branchedJobOriginalId,
  formatAttachCommand,
  isBackgroundKind,
  VIEWER_OPEN_MS,
  SEEN_MS,
  ViewerOpenGuard,
} from './background-session';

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

describe('branchedJobOriginalId', () => {
  const BRANCH = '4ee123a7-4444-4444-8444-ddddddddddd4';

  it('names the original when the job id is not the session id\'s prefix (/branch in a bg job)', () => {
    expect(branchedJobOriginalId({ jobId: 'e97debb5', sessionId: BRANCH })).toBe('e97debb5');
    expect(branchedJobHint('e97debb5')).toContain('e97debb5');
  });

  it('is null for an ordinary job, in any letter case', () => {
    expect(branchedJobOriginalId({ jobId: '4ee123a7', sessionId: BRANCH })).toBeNull();
    expect(branchedJobOriginalId({ jobId: '4EE123A7', sessionId: BRANCH })).toBeNull();
  });

  it('is null without a usable job id: no evidence, no warning', () => {
    expect(branchedJobOriginalId({ sessionId: BRANCH })).toBeNull();
    expect(branchedJobOriginalId({ jobId: '', sessionId: BRANCH })).toBeNull();
    expect(branchedJobOriginalId({ jobId: 'a"; rm', sessionId: BRANCH })).toBeNull();
    // Not a session id's short form: a name, or too short to say anything.
    expect(branchedJobOriginalId({ jobId: 'nightly-job', sessionId: BRANCH })).toBeNull();
    expect(branchedJobOriginalId({ jobId: 'e97', sessionId: BRANCH })).toBeNull();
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

describe('ViewerOpenGuard', () => {
  it('a process seen running ends the wait early, but never the launch', () => {
    let now = 0;
    const guard = new ViewerOpenGuard(() => now);
    guard.claim('a');
    guard.seen('a');
    now = 3 * VIEWER_OPEN_MS;
    expect(guard.claim('a')).toBe(false); // the launch has not answered
    guard.launched('a');
    now += SEEN_MS - 1;
    expect(guard.claim('a')).toBe(false);
    now += 1;
    expect(guard.claim('a')).toBe(true);
    guard.launched('a');
    guard.seen('a');
    now += SEEN_MS - 1;
    guard.seen('a'); // still running: this does not begin the wait again
    now += 1;
    expect(guard.opening('a')).toBe(false);
    guard.seen('b'); // never claimed: nothing to end
    expect(guard.claim('b')).toBe(true);
  });

  it('refuses a second open while the launch runs and VIEWER_OPEN_MS after it, or until it was released', () => {
    let now = 0;
    const guard = new ViewerOpenGuard(() => now);
    expect(guard.claim('a')).toBe(true);
    // A launch through a terminal's CLI is several calls, each with its own limit.
    now = 3 * VIEWER_OPEN_MS;
    expect(guard.claim('a')).toBe(false);
    expect(guard.claim('b')).toBe(true);
    guard.launched('a');
    now += VIEWER_OPEN_MS - 1;
    expect(guard.claim('a')).toBe(false);
    now += 1;
    expect(guard.claim('a')).toBe(true);
    guard.release('a');
    guard.launched('a'); // the viewer was seen before the launch answered: nothing to wait for
    expect(guard.claim('a')).toBe(true);
  });
});
