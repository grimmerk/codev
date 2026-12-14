import { describe, expect, it } from 'vitest';
import type { LiveSession } from './live-sessions';
import {
  buildFocusedTabScript,
  ForegroundDeps,
  noticeFor,
  normalizeTty,
  parseFocusedTabOutput,
  resolveForegroundOutcome,
  resolveForegroundSession,
} from './foreground-session';

const US = '\u001f';

const ID_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const ID_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const ID_C = 'cccccccc-3333-4333-8333-cccccccccccc';

const live = (over: Partial<LiveSession> & { pid: number }): LiveSession => ({
  sessionId: null,
  cwd: null,
  rssKb: 1000,
  tty: null,
  uptimeSec: 60,
  registered: true,
  ...over,
});

const A = live({ pid: 101, sessionId: ID_A, tty: 'ttys001', cwd: '/work/app' });
const B = live({ pid: 102, sessionId: ID_B, tty: 'ttys002', cwd: '/work/api' });
const C = live({ pid: 103, sessionId: ID_C, tty: 'ttys003', cwd: '/work/api' });

describe('normalizeTty', () => {
  it('reads every form a terminal or ps gives as the ps form', () => {
    expect(normalizeTty('/dev/ttys016')).toBe('ttys016');
    expect(normalizeTty('ttys016\n')).toBe('ttys016');
    expect(normalizeTty('')).toBeNull();
    expect(normalizeTty('??')).toBeNull();
    expect(normalizeTty(undefined)).toBeNull();
  });
});

describe('parseFocusedTabOutput', () => {
  it('splits tty, title and cwd', () => {
    expect(parseFocusedTabOutput(`/dev/ttys045${US}✳ fix the build${US}/work/app\n`)).toEqual({
      tty: 'ttys045',
      title: '✳ fix the build',
      cwd: '/work/app',
    });
  });

  it('turns empty fields into null', () => {
    expect(parseFocusedTabOutput(`${US}title${US}\n`)).toEqual({ tty: null, title: 'title', cwd: null });
  });

  it('rejects output that is not the script shape', () => {
    expect(parseFocusedTabOutput('')).toBeNull();
    expect(parseFocusedTabOutput('missing value\n')).toBeNull();
    expect(parseFocusedTabOutput(`a${US}b${US}c${US}d`)).toBeNull();
  });
});

describe('buildFocusedTabScript', () => {
  it('only reads: no activate, select, focus or index change', () => {
    for (const t of ['iterm2', 'terminal', 'ghostty'] as const) {
      const s = buildFocusedTabScript(t);
      expect(s).not.toMatch(/\b(activate|select|focus)\b/);
      expect(s).not.toMatch(/set index/);
      expect(s).toContain('return cvTty & cvSep & cvTitle & cvSep & cvCwd');
    }
  });

  it("reads Ghostty's tty by raw code inside a try, so stable Ghostty compiles", () => {
    const s = buildFocusedTabScript('ghostty');
    expect(s).toContain('set cvItem to focused terminal of selected tab of front window');
    expect(s).not.toMatch(/\btty of cvItem/);
    const lines = s.split('\n');
    const at = lines.findIndex((l) => l.includes('«class Gtty» of cvItem'));
    expect(at).toBeGreaterThan(0);
    expect(lines[at - 1].trim()).toBe('try');
  });

  it('reads each terminal through its own focused-tab object', () => {
    expect(buildFocusedTabScript('iterm2')).toContain('set cvItem to current session of current window');
    expect(buildFocusedTabScript('iterm2')).toContain('variable cvItem named "session.path"');
    expect(buildFocusedTabScript('terminal')).toContain('set cvItem to selected tab of front window');
    expect(buildFocusedTabScript('terminal')).toContain('custom title of cvItem');
  });
});

describe('resolveForegroundSession', () => {
  const none = new Map<string, string>();

  describe('background sessions (claude --bg)', () => {
    const BGID = 'dddddddd-4444-4444-8444-dddddddddddd';
    const bg = live({ pid: 39839, sessionId: BGID, tty: 'ttys014', cwd: '/work/app', background: true });

    it("a viewer's tab names the background session it shows", () => {
      const viewed = { ...bg, viewer: { pid: 45433, tty: 'ttys019' } };
      expect(resolveForegroundSession({ tty: 'ttys019', title: null, cwd: null }, [A, viewed], none)).toEqual({
        kind: 'found',
        session: viewed,
        by: 'tty',
      });
    });

    it('is never the cwd or title guess for a tab: it has none', () => {
      // A plain shell in its directory, on a Ghostty that gives no tty.
      expect(resolveForegroundSession({ tty: null, title: 'zsh', cwd: '/work/app' }, [bg], none)).toEqual({
        kind: 'none',
        tty: null,
      });
      // Nor does it make the one real session in that directory ambiguous.
      expect(resolveForegroundSession({ tty: null, title: null, cwd: '/work/app' }, [A, bg], none)).toMatchObject({
        kind: 'found',
        by: 'cwd',
        session: { sessionId: ID_A },
      });
      const titles = new Map([[BGID, 'retry latency']]);
      expect(
        resolveForegroundSession({ tty: null, title: '✳ retry latency', cwd: null }, [bg], titles),
      ).toEqual({ kind: 'none', tty: null });
    });
  });

  it('finds the one session on the tab tty', () => {
    expect(resolveForegroundSession({ tty: 'ttys002', title: null, cwd: null }, [A, B, C], none)).toEqual({
      kind: 'found',
      session: B,
      by: 'tty',
    });
  });

  it('says "not a session" for a tty without Claude Code, and does not try title or cwd', () => {
    const titles = new Map([[ID_A, 'fix the build']]);
    expect(
      resolveForegroundSession({ tty: 'ttys009', title: '✳ fix the build', cwd: '/work/app' }, [A], titles),
    ).toEqual({ kind: 'none', tty: 'ttys009' });
  });

  it('will not choose between two sessions on one tty', () => {
    const suspended = live({ pid: 201, sessionId: ID_C, tty: 'ttys001' });
    expect(resolveForegroundSession({ tty: 'ttys001', title: null, cwd: null }, [A, suspended], none)).toEqual({
      kind: 'ambiguous',
      by: 'tty',
      count: 2,
    });
  });

  it('reports a session process with no session id as unidentified', () => {
    const anon = live({ pid: 300, tty: 'ttys007', registered: false });
    expect(resolveForegroundSession({ tty: 'ttys007', title: null, cwd: null }, [anon], none)).toEqual({
      kind: 'unidentified',
      pid: 300,
    });
  });

  describe('without a tty', () => {
    const titles = new Map([
      [ID_A, 'Fix'],
      [ID_B, 'Fix backend'],
      [ID_C, 'docs'],
    ]);

    it('takes the longest title the tab title contains', () => {
      expect(
        resolveForegroundSession({ tty: null, title: '✳ Fix backend', cwd: null }, [A, B, C], titles),
      ).toMatchObject({ kind: 'found', by: 'title', session: { sessionId: ID_B } });
    });

    it('will not choose between two sessions with the same title', () => {
      const twin = new Map([
        [ID_A, 'Fix backend'],
        [ID_B, 'Fix backend'],
      ]);
      expect(
        resolveForegroundSession({ tty: null, title: '✳ Fix backend', cwd: '/work/app' }, [A, B], twin),
      ).toEqual({ kind: 'ambiguous', by: 'title', count: 2 });
    });

    it('falls back to the one live session in the tab cwd', () => {
      expect(
        resolveForegroundSession({ tty: null, title: 'zsh', cwd: '/work/app' }, [A, B, C], titles),
      ).toMatchObject({ kind: 'found', by: 'cwd', session: { sessionId: ID_A } });
    });

    it('will not choose between two live sessions in the tab cwd', () => {
      expect(resolveForegroundSession({ tty: null, title: 'zsh', cwd: '/work/api' }, [A, B, C], titles)).toEqual({
        kind: 'ambiguous',
        by: 'cwd',
        count: 2,
      });
    });

    it('finds nothing when neither title nor cwd matches', () => {
      expect(resolveForegroundSession({ tty: null, title: 'zsh', cwd: '/elsewhere' }, [A, B, C], titles)).toEqual({
        kind: 'none',
        tty: null,
      });
    });
  });
});

const deps = (over: Partial<ForegroundDeps> = {}): ForegroundDeps => ({
  codevFocused: () => false,
  codevOnTermTab: () => false,
  codevShellPid: () => null,
  ttyOfPid: async () => null,
  frontmostBundleId: async () => 'com.mitchellh.ghostty',
  runScript: async () => `/dev/ttys001${US}✳ Fix${US}/work/app\n`,
  liveSessions: async () => [A, B, C],
  titleOf: async () => '',
  referenceOf: async (s) => `title of ${s.sessionId.slice(0, 8)} (${s.sessionId})`,
  ...over,
});

describe('resolveForegroundOutcome', () => {
  it('copies the session on the focused tab tty', async () => {
    const scripts: string[] = [];
    const out = await resolveForegroundOutcome(
      deps({
        runScript: async (s) => {
          scripts.push(s);
          return `/dev/ttys001${US}✳ Fix${US}/work/app\n`;
        },
      }),
    );
    expect(out).toEqual({ kind: 'copied', reference: `title of aaaaaaaa (${ID_A})`, by: 'tty', terminal: 'ghostty' });
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('tell application "Ghostty"');
  });

  it('asks titles only when the tab has no tty', async () => {
    let asked = 0;
    const titleOf = async (s: LiveSession & { sessionId: string }) => {
      asked++;
      return s.sessionId === ID_C ? 'docs' : 'other';
    };
    await resolveForegroundOutcome(deps({ titleOf }));
    expect(asked).toBe(0);
    const out = await resolveForegroundOutcome(
      deps({ titleOf, runScript: async () => `${US}✳ docs${US}/work/api\n` }),
    );
    expect(asked).toBe(3);
    expect(out).toMatchObject({ kind: 'copied', by: 'title', reference: expect.stringContaining(ID_C) });
  });

  it("uses CodeV's own Term tab shell when CodeV is in front on Term", async () => {
    let ranScript = false;
    const out = await resolveForegroundOutcome(
      deps({
        codevFocused: () => true,
        codevOnTermTab: () => true,
        codevShellPid: () => 4242,
        ttyOfPid: async (pid) => (pid === 4242 ? 'ttys003\n' : null),
        runScript: async () => {
          ranScript = true;
          return '';
        },
      }),
    );
    expect(out).toMatchObject({ kind: 'copied', by: 'tty', terminal: 'codev', reference: expect.stringContaining(ID_C) });
    expect(ranScript).toBe(false);
  });

  it('says so when CodeV is in front on another tab', async () => {
    expect(await resolveForegroundOutcome(deps({ codevFocused: () => true }))).toEqual({ kind: 'codev-not-term' });
  });

  it('stops at an app that is not a supported terminal', async () => {
    expect(await resolveForegroundOutcome(deps({ frontmostBundleId: async () => 'com.example.editor' }))).toEqual({
      kind: 'not-a-terminal',
      app: 'com.example.editor',
    });
  });

  it('reports a failed script and a failed ps instead of copying', async () => {
    expect(
      await resolveForegroundOutcome(deps({ runScript: async () => Promise.reject(new Error('timed out\nmore')) })),
    ).toEqual({ kind: 'no-tab', terminal: 'ghostty', error: 'timed out' });
    expect(
      await resolveForegroundOutcome(deps({ liveSessions: async () => Promise.reject(new Error('ps returned no processes')) })),
    ).toEqual({ kind: 'no-live', terminal: 'ghostty', error: 'ps returned no processes' });
  });

  it("reports a failed ps on the Term tab's shell as a read failure, without ps's own text", async () => {
    expect(
      await resolveForegroundOutcome(
        deps({
          codevFocused: () => true,
          codevOnTermTab: () => true,
          codevShellPid: () => 4242,
          ttyOfPid: async () => Promise.reject(new Error('Command failed: ps -o tty= -p 4242')),
        }),
      ),
    ).toEqual({ kind: 'no-tab', terminal: 'codev', error: "ps failed on the Term tab's shell" });
    expect(
      await resolveForegroundOutcome(
        deps({ codevFocused: () => true, codevOnTermTab: () => true, codevShellPid: () => null }),
      ),
    ).toEqual({ kind: 'no-tab', terminal: 'codev', error: 'the Term tab has no shell running' });
  });
});

describe('resolveForegroundOutcome: the tab must be in the app copy in front', () => {
  // Three Ghostty processes on one machine (2026-12-15): AppleScript reached
  // a copy that was not in front, and ⌃⌘I copied that copy's front session.
  const appOf = new Map([[101, 900], [102, 900], [103, 900]]);
  const appPidOf = async (pid: number) => appOf.get(pid) ?? null;

  it('refuses when the session on the tab runs under another copy of the app', async () => {
    const out = await resolveForegroundOutcome(deps({ frontmostPid: async () => 800, appPidOf }));
    expect(out).toEqual({ kind: 'other-instance', terminal: 'ghostty', frontPid: 800, tabAppPid: 900 });
    const notice = noticeFor(out);
    expect(notice.title).toBe('No session copied');
    expect(notice.body).toContain('More than one Ghostty process');
  });

  it('copies when the session runs under the app in front', async () => {
    const out = await resolveForegroundOutcome(deps({ frontmostPid: async () => 900, appPidOf }));
    expect(out).toMatchObject({ kind: 'copied', by: 'tty', reference: expect.stringContaining(ID_A) });
  });

  it('checks matches by title too', async () => {
    const out = await resolveForegroundOutcome(
      deps({
        frontmostPid: async () => 800,
        appPidOf,
        titleOf: async (s) => (s.sessionId === ID_C ? 'docs' : 'other'),
        runScript: async () => `${US}✳ docs${US}/work/api\n`,
      }),
    );
    expect(out).toMatchObject({ kind: 'other-instance', tabAppPid: 900 });
  });

  it('copies as before when either pid is unknown or the lookup fails', async () => {
    for (const over of [
      { frontmostPid: async () => null, appPidOf },
      { frontmostPid: async () => 800, appPidOf: async () => null },
      { frontmostPid: async () => Promise.reject(new Error('osascript failed')), appPidOf },
      { frontmostPid: async () => 800, appPidOf: async () => Promise.reject(new Error('ps failed')) },
    ] as Partial<ForegroundDeps>[]) {
      expect(await resolveForegroundOutcome(deps(over))).toMatchObject({ kind: 'copied' });
    }
  });

  it('reads the app in front at the key press, before the tab and the process scan', async () => {
    const order: string[] = [];
    await resolveForegroundOutcome(
      deps({
        frontmostPid: async () => {
          order.push('frontmostPid');
          return 900;
        },
        appPidOf,
        runScript: async () => {
          order.push('runScript');
          return `/dev/ttys001${US}✳ Fix${US}/work/app\n`;
        },
        liveSessions: async () => {
          order.push('liveSessions');
          return [A, B, C];
        },
      }),
    );
    expect(order).toEqual(['frontmostPid', 'runScript', 'liveSessions']);
  });

  it("does not check CodeV's own Term tab: its shell is CodeV's child", async () => {
    const out = await resolveForegroundOutcome(
      deps({
        codevFocused: () => true,
        codevOnTermTab: () => true,
        codevShellPid: () => 4242,
        ttyOfPid: async () => 'ttys003',
        frontmostPid: async () => 800,
        appPidOf,
      }),
    );
    expect(out).toMatchObject({ kind: 'copied', terminal: 'codev' });
  });
});

describe('noticeFor', () => {
  it('shows the reference, and says how it matched when it was not by tty', () => {
    expect(noticeFor({ kind: 'copied', reference: 'r', by: 'tty', terminal: 'iterm2' }).body).toBe('r');
    expect(noticeFor({ kind: 'copied', reference: 'r', by: 'cwd', terminal: 'ghostty' }).body).toContain(
      'Matched by directory',
    );
  });

  it('says plainly when the tab is not a session, and when it will not guess', () => {
    expect(
      noticeFor({ kind: 'unresolved', terminal: 'terminal', resolution: { kind: 'none', tty: 'ttys001' } }),
    ).toEqual({ title: 'Not a Claude Code session', body: 'No Claude Code session is running in the focused Terminal tab.' });
    // Without a tty, no match is not proof that the tab runs no session.
    expect(
      noticeFor({ kind: 'unresolved', terminal: 'ghostty', resolution: { kind: 'none', tty: null } }),
    ).toEqual({
      title: 'No session copied',
      body: "Ghostty did not give the tab's tty, and no running session could be matched to the tab by its title or directory.",
    });
    expect(
      noticeFor({ kind: 'unresolved', terminal: 'ghostty', resolution: { kind: 'ambiguous', by: 'title', count: 2 } })
        .body,
    ).toBe('2 running sessions match the focused Ghostty tab by tab title; CodeV will not guess which one.');
  });
});
