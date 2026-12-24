import { describe, expect, it, vi } from 'vitest';
import type { LiveSession } from './live-sessions';
import {
  pickPrevious,
  previousNoticeFor,
  resolvePreviousSession,
  tabTtyOf,
  type IdentifiedSession,
  type PreviousDeps,
} from './previous-session';

const US = '\u001f';
const session = (n: number, over: Partial<LiveSession> = {}): IdentifiedSession =>
  ({
    pid: 100 + n,
    sessionId: `${n}`.repeat(8) + '-1111-4111-8111-111111111111',
    cwd: `/work/p${n}`,
    rssKb: 1000,
    tty: `ttys00${n}`,
    uptimeSec: 7200,
    registered: true,
    ...over,
  }) as IdentifiedSession;

const [A, B, C] = [session(1), session(2), session(3)];
const NOW = 1_800_000_000_000;
/** Visits, oldest first: [tty number, seconds ago]. */
const visited = (...v: [number, number][]) => v.map(([n, s]) => ({ tty: `ttys00${n}`, at: NOW - s * 1000 }));

const deps = (over: Partial<PreviousDeps> = {}): PreviousDeps => ({
  codevFocused: () => false,
  codevOnTermTab: () => false,
  codevShellPid: () => null,
  ttyOfPid: async () => null,
  frontmostBundleId: async () => 'com.mitchellh.ghostty',
  runScript: async () => `/dev/ttys001${US}tab${US}/work/p1\n`,
  liveSessions: async () => [C, A, B],
  titleOf: async () => '',
  visits: () => visited([3, 900], [2, 40], [1, 5]),
  now: () => NOW,
  ...over,
});
const inBrowser = { frontmostBundleId: async () => 'com.example.browser' };
const goesTo = async (over: Partial<PreviousDeps>) => {
  const out = await resolvePreviousSession(deps(over));
  return out.kind === 'go' ? out.session.pid : out.kind;
};

describe('pickPrevious', () => {
  it('takes the last visit, whatever the order it is given in', () => {
    expect(pickPrevious(visited([2, 40], [3, 900]), [A, B, C], null, NOW)).toBe(B);
  });
  it('passes over a tab whose session has ended', () => {
    expect(pickPrevious(visited([3, 900], [2, 40]), [A, C], A.sessionId, NOW)).toBe(C);
  });
  it('does not take a new session on a tty that was used before', () => {
    const later = { ...B, uptimeSec: 10 };
    expect(pickPrevious(visited([2, 40]), [later], null, NOW)).toBeNull();
    expect(pickPrevious(visited([2, 5]), [later], null, NOW)).toBe(later);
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

  it('comes back when pressed again, also before the new tab was noted', async () => {
    const inB = { runScript: async () => `/dev/ttys002${US}tab${US}\n` };
    expect(await goesTo(inB)).toBe(A.pid);
    expect(await goesTo({ ...inB, visits: () => visited([3, 900], [1, 5], [2, 1]) })).toBe(A.pid);
  });

  it('does not count the current session open in a second tab', async () => {
    const again = { ...A, pid: 150, tty: 'ttys005' };
    expect(
      await goesTo({
        liveSessions: async () => [A, again, B],
        visits: () => visited([2, 40], [5, 10], [1, 1]),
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

  it('lists the sessions once, and notes the tab it was pressed in', async () => {
    const liveSessions = vi.fn(async () => [A, B]);
    const onFront = vi.fn();
    await resolvePreviousSession(deps({ liveSessions, onFront }));
    expect(liveSessions).toHaveBeenCalledTimes(1);
    expect(onFront).toHaveBeenCalledWith('ttys001');
  });

  it('has nowhere to go without another visit', async () => {
    const out = await resolvePreviousSession(deps({ visits: () => [] }));
    expect(out).toEqual({ kind: 'none' });
    expect(previousNoticeFor({ kind: 'none' }, true).title).toBe('Ready to go back');
    expect(previousNoticeFor({ kind: 'none' }).title).toBe('No previous session');
    expect(await goesTo({ liveSessions: async () => [A] })).toBe('none');
  });
});
