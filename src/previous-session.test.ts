import { describe, expect, it, vi } from 'vitest';
import type { LiveSession } from './live-sessions';
import {
  PASSED_MS,
  pickPrevious,
  previousNoticeFor,
  resolvePreviousSession,
  tabTtyOf,
  type IdentifiedSession,
  type PreviousDeps,
} from './previous-session';

const US = '\u001f';
const session = (n: number, over: Partial<LiveSession> = {}): IdentifiedSession => ({
  pid: 100 + n,
  sessionId: `${n}`.repeat(8) + '-1111-4111-8111-111111111111',
  cwd: `/work/p${n}`,
  rssKb: 1000,
  tty: `ttys00${n}`,
  uptimeSec: 60,
  registered: true,
  ...over,
}) as IdentifiedSession;

const [A, B, C] = [session(1), session(2), session(3)];
const NOW = 1_800_000_000_000;
/** Seconds ago each tty was read. */
const readAgo = (ago: Record<string, number>) => async (tty: string) =>
  tty in ago ? NOW - ago[tty] * 1000 : null;

const deps = (over: Partial<PreviousDeps> = {}): PreviousDeps => ({
  codevFocused: () => false,
  codevOnTermTab: () => false,
  codevShellPid: () => null,
  ttyOfPid: async () => null,
  frontmostBundleId: async () => 'com.mitchellh.ghostty',
  runScript: async () => `/dev/ttys001${US}tab${US}/work/p1\n`,
  liveSessions: async () => [C, A, B],
  titleOf: async () => '',
  ttyReadAt: readAgo({ ttys001: 0, ttys002: 40, ttys003: 900 }),
  ...over,
});
const inBrowser = { frontmostBundleId: async () => 'com.example.browser' };
const goesTo = async (over: Partial<PreviousDeps>) => {
  const out = await resolvePreviousSession(deps(over));
  return out.kind === 'go' ? out.session.pid : out.kind;
};

describe('pickPrevious', () => {
  const at = (s: IdentifiedSession, ms: number) => ({ session: s, readAt: NOW - ms });

  it('takes the tab read last', () => {
    expect(pickPrevious([at(C, 90_000), at(B, 5_000), at(A, 60_000)])?.session).toBe(B);
    expect(pickPrevious([])).toBeNull();
  });

  it('skips tabs that were only passed on the way', () => {
    // A left, C and B stepped over within a second each.
    expect(pickPrevious([at(B, 4_000), at(C, 4_400), at(A, 5_000)])?.session).toBe(A);
  });

  it('keeps a tab that was stayed in', () => {
    expect(pickPrevious([at(B, 4_000), at(A, 4_000 + PASSED_MS)])?.session).toBe(B);
  });
});

describe('tabTtyOf', () => {
  it("is a background session's viewer, never its own daemon tty", () => {
    expect(tabTtyOf(session(4, { background: true }))).toBeNull();
    expect(tabTtyOf(session(4, { background: true, viewer: { pid: 9, tty: 'ttys009' } }))).toBe('ttys009');
    expect(tabTtyOf(session(4, { tty: null }))).toBeNull();
  });
});

describe('resolvePreviousSession', () => {
  it('goes to the last visited session that is not the front one', async () => {
    expect(await goesTo({})).toBe(B.pid);
  });

  it('comes back when pressed again', async () => {
    // Now B is in front; A was left as B got the focus.
    expect(
      await goesTo({
        runScript: async () => `/dev/ttys002${US}tab${US}\n`,
        ttyReadAt: readAgo({ ttys001: 3, ttys002: 3, ttys003: 900 }),
      }),
    ).toBe(A.pid);
  });

  it('does not count the current session open in a second tab', async () => {
    const again = { ...A, pid: 150, tty: 'ttys005' };
    expect(
      await goesTo({
        // The same id on two ttys: the front one is found by its tty.
        liveSessions: async () => [A, again, B],
        ttyReadAt: readAgo({ ttys001: 0, ttys005: 10, ttys002: 40 }),
      }),
    ).toBe(B.pid);
  });

  it('goes to the session you were in last from an app or a tab without one', async () => {
    expect(await goesTo(inBrowser)).toBe(A.pid);
    // A plain shell tab.
    expect(await goesTo({ runScript: async () => `/dev/ttys009${US}zsh${US}\n` })).toBe(A.pid);
    // CodeV's own window.
    expect(await goesTo({ codevFocused: () => true })).toBe(A.pid);
  });

  it('takes a session inside the front app (an editor) as the current one', async () => {
    const editor = { ...inBrowser, frontmostPid: async () => 77 };
    expect(await goesTo({ ...editor, appPidOf: async (pid) => (pid === A.pid ? 77 : 88) })).toBe(B.pid);
    expect(await goesTo({ ...editor, appPidOf: async () => 88 })).toBe(A.pid);
  });

  it('does nothing when the front tab cannot be told, and says why', async () => {
    const twin = { ...session(4), tty: 'ttys001' };
    const out = await resolvePreviousSession(deps({ liveSessions: async () => [A, twin, B] }));
    expect(out.kind).toBe('front-unknown');
    if (out.kind === 'go') throw new Error('unreachable');
    expect(previousNoticeFor(out).body).toContain('2 Claude Code sessions share');
    // The terminal gave no tty and nothing else matched.
    expect(await goesTo({ runScript: async () => `${US}zsh${US}\n` })).toBe('front-unknown');
    expect(await goesTo({ runScript: () => Promise.reject(new Error('timed out')) })).toBe('front-unknown');
  });

  it('reports a failed listing, also when no terminal is in front', async () => {
    const failing = { liveSessions: () => Promise.reject(new Error('ps returned no processes')) };
    expect(await goesTo(failing)).toBe('front-unknown');
    expect(await goesTo({ ...failing, ...inBrowser })).toBe('front-unknown');
  });

  it('lists the sessions once', async () => {
    const liveSessions = vi.fn(async () => [A, B]);
    await resolvePreviousSession(deps({ liveSessions }));
    expect(liveSessions).toHaveBeenCalledTimes(1);
  });

  it('has nowhere to go without another session in a readable tab', async () => {
    expect(await goesTo({ liveSessions: async () => [A] })).toBe('none');
    expect(await goesTo({ ttyReadAt: async () => null })).toBe('none');
    expect(
      await goesTo({ liveSessions: async () => [A, { ...B, background: true }] }),
    ).toBe('none');
  });
});
