import { describe, expect, it } from 'vitest';

import {
  attachTargetOf,
  backgroundForAttachTarget,
  collectLiveSessions,
  isSessionProcess,
  isTerminalGone,
  joinLiveSessions,
  parseEtime,
  parseMemoryPressure,
  parsePsOutput,
  sessionIdFromArgs,
  SessionRegistration,
  ttyNameOf,
  viewerOf,
} from './live-sessions';

describe('parseMemoryPressure', () => {
  it('reads the swap line and the pressure level, converting units to MB', () => {
    expect(
      parseMemoryPressure(
        'vm.swapusage: total = 14336.00M  used = 13066.94M  free = 1221.06M  (encrypted)\n2\n',
      ),
    ).toEqual({ swapUsedMb: 13066.94, swapTotalMb: 14336, level: 2 });
    expect(
      parseMemoryPressure('total = 2.00G  used = 512.00M  free = 1.50G\n1'),
    ).toEqual({ swapUsedMb: 512, swapTotalMb: 2048, level: 1 });
  });

  it('returns null rather than zeros when either figure is missing', () => {
    expect(parseMemoryPressure('')).toBeNull();
    expect(parseMemoryPressure('1\n')).toBeNull();
    expect(
      parseMemoryPressure('total = 1.00M  used = 0.50M  free = 0.50M\n'),
    ).toBeNull();
  });
});

// Captured from `ps -Ao pid=,rss=,tty=,etime=,args=` on 2026-09-05, trimmed
// to the shapes that matter: sessions with a tty, the daemon family without
// one, a versioned binary path, and an unrelated process. The `lstart`
// column (`ps -Ao pid=,rss=,tty=,etime=,lstart=,args=` since #175) is added
// by hand, the same start for every process: `START` below.
const PS_SAMPLE = `
 19560 309248 ttys033    02:50:59 Tue Dec  8 01:00:00 2026 claude -r
 33624 292864 ttys052 17-05:40:45 Tue Dec  8 01:00:00 2026 claude -r
 22290 202752 ttys041 02-12:14:50 Tue Dec  8 01:00:00 2026 /Users/g/.local/share/claude/versions/2.1.260 --session-id b7f7c407-1557-4a74-9d4e-36d5db401157 --fork-session
 67810 130048 ttys055 10-06:28:52 Tue Dec  8 01:00:00 2026 claude --resume f339c186-ba82-4362-a901-2938323c0198
 99578 112640 ttys017 02-12:36:52 Tue Dec  8 01:00:00 2026 claude -r
 93499 131072 ttys034    01:25:04 Tue Dec  8 01:00:00 2026 claude -n branch-test-a
 22140  27648 ??       02:44:24 Tue Dec  8 01:00:00 2026 /Users/g/.local/bin/claude daemon run --origin transient --spawn
 22197  16384 ??       02:44:47 Tue Dec  8 01:00:00 2026 claude bg-pty-host --bg-pty-host /tmp/cc-daemon-501/x/spare/59423203
 22211  33792 ??       02:44:46 Tue Dec  8 01:00:00 2026 claude bg-spare --bg-spare /tmp/cc-daemon-501/x/spare/59423203.cla
 22198  16384 ??       03:13:44 Tue Dec  8 01:00:00 2026 /Users/g/.local/share/claude/ClaudeCode.app/Contents/MacOS/claude --helper
 44444 100000 ??       01:00:00 Tue Dec  8 01:00:00 2026 claude --session-id 11111111-2222-4333-8444-555555555555
  1447 376832 ??    03-01:02:03 Tue Dec  8 01:00:00 2026 /Applications/iTerm.app/Contents/MacOS/iTerm2
`;

/** The start every process of `PS_SAMPLE` has; a registration naming it is that process's. */
const START = 'Tue Dec 8 01:00:00 2026';
const START_MS = Date.parse('2026-12-08T01:00:00.000Z');

const reg = (
  pid: number,
  sessionId: string,
  over: Partial<SessionRegistration> = {},
): SessionRegistration => ({
  pid,
  sessionId,
  cwd: `/Users/g/git/${sessionId.slice(0, 4)}`,
  entrypoint: 'cli',
  procStart: START,
  startedAt: START_MS,
  accountLabel: 'main',
  accountDir: '/Users/g/.claude',
  ...over,
});

describe('parseEtime', () => {
  it('reads every `ps -o etime` shape', () => {
    expect(parseEtime('02:50:59')).toBe(2 * 3600 + 50 * 60 + 59);
    expect(parseEtime('17-05:40:45')).toBe(
      17 * 86400 + 5 * 3600 + 40 * 60 + 45,
    );
    expect(parseEtime('04:39')).toBe(4 * 60 + 39);
    expect(parseEtime('garbage')).toBe(0);
  });
});

describe('parsePsOutput', () => {
  it('parses pid / rss / tty / etime / args and maps ?? to null', () => {
    const procs = parsePsOutput(PS_SAMPLE);
    expect(procs.length).toBe(12);
    const first = procs[0];
    expect(first).toMatchObject({
      pid: 19560,
      rssKb: 309248,
      tty: 'ttys033',
      args: 'claude -r',
    });
    expect(procs.find((p) => p.pid === 22140)?.tty).toBeNull();
    // Args keep everything after the fixed columns, including the long path.
    expect(procs.find((p) => p.pid === 22290)?.args).toMatch(
      /^\/Users\/g\/.*--fork-session$/,
    );
  });
});

const mustFind = <T>(items: T[], pred: (t: T) => boolean, what: string): T => {
  const hit = items.find(pred);
  if (!hit) throw new Error(`fixture is missing ${what}`);
  return hit;
};

describe('isSessionProcess', () => {
  const by = (pid: number) =>
    mustFind(parsePsOutput(PS_SAMPLE), (p) => p.pid === pid, `pid ${pid}`);

  it('accepts bare, -r, --resume, -n and the versioned binary', () => {
    for (const pid of [19560, 33624, 22290, 67810, 93499, 44444]) {
      expect(isSessionProcess(by(pid))).toBe(true);
    }
  });

  it('rejects the daemon family, the app helper, and non-claude processes', () => {
    for (const pid of [22140, 22197, 22211, 22198, 1447]) {
      expect(isSessionProcess(by(pid))).toBe(false);
    }
  });

  it('rejects flag-style one-shots that run in a terminal but open no session', () => {
    const procs = parsePsOutput(
      [
        ' 1 1 ttys001 00:01 claude --version',
        ' 2 1 ttys001 00:01 claude -v',
        ' 3 1 ttys001 00:01 claude --help',
        ' 4 1 ttys001 00:01 claude --mcp-serve',
        ' 5 1 ttys001 00:01 claude --resume f339c186-ba82-4362-a901-2938323c0198',
        ' 6 1 ttys001 00:01 claude -n branch-test-a',
        ' 7 1 ttys001 00:01 claude -p summarize this',
        ' 8 1 ttys001 00:01 claude --print --output-format json',
        // One-shot flags after other options are still one-shots…
        ' 9 1 ttys001 00:01 claude -c -p query',
        ' 10 1 ttys001 00:01 claude --model opus -p query',
        ' 11 1 ttys001 00:01 claude -r -p query',
        // …including after a value that `ps` split on its space (quoting is gone),
        ' 12 1 ttys001 00:01 claude --add-dir "/tmp/my dir" -p query',
        ' 13 1 ttys001 00:01 claude --max-turns 3 -p query',
        // …while interactive invocations with the same leading options stay sessions,
        ' 14 1 ttys001 00:01 claude -c',
        ' 15 1 ttys001 00:01 claude --model opus --resume f339c186-ba82-4362-a901-2938323c0198',
        // and a prompt that talks about print mode without the exact flag token is one too.
        ' 16 1 ttys001 00:01 claude explain the print flag',
      ].join('\n'),
    );
    expect(procs.map((p) => isSessionProcess(p))).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
  });
});

describe('sessionIdFromArgs', () => {
  it('finds --resume, -r <id> and --session-id, ignores bare -r', () => {
    expect(
      sessionIdFromArgs('claude --resume f339c186-ba82-4362-a901-2938323c0198'),
    ).toBe('f339c186-ba82-4362-a901-2938323c0198');
    expect(
      sessionIdFromArgs('claude -r f339c186-ba82-4362-a901-2938323c0198'),
    ).toBe('f339c186-ba82-4362-a901-2938323c0198');
    expect(
      sessionIdFromArgs(
        '/x/2.1.260 --session-id b7f7c407-1557-4a74-9d4e-36d5db401157',
      ),
    ).toBe('b7f7c407-1557-4a74-9d4e-36d5db401157');
    expect(sessionIdFromArgs('claude -r')).toBeNull();
  });
});

describe('joinLiveSessions', () => {
  const procs = parsePsOutput(PS_SAMPLE);
  const regs = [
    reg(19560, 'aaaa0000-0000-4000-8000-000000000001'),
    reg(33624, 'bbbb0000-0000-4000-8000-000000000002'),
    reg(22290, 'b7f7c407-1557-4a74-9d4e-36d5db401157'),
    reg(67810, 'f339c186-ba82-4362-a901-2938323c0198'),
    reg(93499, 'cccc0000-0000-4000-8000-000000000003'),
    // VS Code: registered, no tty — must still count as live.
    reg(44444, '11111111-2222-4333-8444-555555555555', {
      entrypoint: 'claude-vscode',
    }),
    // Registered but the process is gone.
    reg(55555, 'dead0000-0000-4000-8000-000000000009'),
  ];
  const report = joinLiveSessions(procs, regs, 1_000);

  it('counts registered sessions and tty-attached orphans, not the daemon family', () => {
    const pids = report.live.map((s) => s.pid).sort((a, b) => a - b);
    expect(pids).toEqual([19560, 22290, 33624, 44444, 67810, 93499, 99578]);
  });

  it('marks the orphan as unregistered and still recovers an id from the arguments when present', () => {
    const orphan = mustFind(report.live, (s) => s.pid === 99578, 'the orphan');
    expect(orphan.registered).toBe(false);
    expect(orphan.sessionId).toBeNull(); // bare `claude -r` names nothing
    expect(orphan.cwd).toBeNull();
    // Had it been `--resume <id>`, the id would come from the args instead.
    const alt = joinLiveSessions(
      parsePsOutput(
        ' 1 1 ttys001 00:01 claude --resume f339c186-ba82-4362-a901-2938323c0198',
      ),
      [],
    );
    expect(alt.live[0]).toMatchObject({
      registered: false,
      sessionId: 'f339c186-ba82-4362-a901-2938323c0198',
    });
  });

  it('reports a registration whose process is dead as stale, not as live', () => {
    expect(report.staleRegistrations).toEqual([
      {
        pid: 55555,
        sessionId: 'dead0000-0000-4000-8000-000000000009',
        cwd: '/Users/g/git/dead',
      },
    ]);
    expect(report.live.some((s) => s.pid === 55555)).toBe(false);
  });

  it('carries registration fields through and sums memory over live sessions only', () => {
    const vs = mustFind(report.live, (s) => s.pid === 44444, 'the VS Code row');
    expect(vs).toMatchObject({
      entrypoint: 'claude-vscode',
      accountLabel: 'main',
      tty: null,
    });
    const expected = [
      309248, 292864, 202752, 130048, 112640, 131072, 100000,
    ].reduce((a, b) => a + b, 0);
    expect(report.totalRssKb).toBe(expected);
    expect(report.measuredAt).toBe(1_000);
    // Heaviest first — that is the question this view answers.
    expect(report.live[0].pid).toBe(19560);
  });
});

describe('parsePsOutput — the start column (#175)', () => {
  it('reads lstart into startUtc with spaces squashed, and keeps the args whole', () => {
    const [p] = parsePsOutput(
      ' 19560 309248 ttys033    02:50:59 Tue Dec  8 01:00:00 2026 claude --resume f339c186-ba82-4362-a901-2938323c0198',
    );
    expect(p).toMatchObject({
      pid: 19560,
      tty: 'ttys033',
      startUtc: 'Tue Dec 8 01:00:00 2026',
      args: 'claude --resume f339c186-ba82-4362-a901-2938323c0198',
    });
  });

  it('still parses a line with no start column, with no start', () => {
    const [p] = parsePsOutput(' 19560 1 ttys033 00:01 claude -r');
    expect(p).toMatchObject({ pid: 19560, startUtc: '', args: 'claude -r' });
  });
});

describe('joinLiveSessions — the shared running rule (#175)', () => {
  const ID = 'aaaa0000-0000-4000-8000-000000000001';
  const procs = parsePsOutput(PS_SAMPLE);

  it('a leftover registration whose pid a later process holds is stale, and that process is listed on its own', () => {
    // pid 19560 is running, but started at another time than the file says:
    // the file belongs to an earlier process that had the same number.
    const report = joinLiveSessions(procs, [
      reg(19560, ID, { procStart: 'Mon Dec 7 09:00:00 2026' }),
    ]);
    const row = mustFind(report.live, (s) => s.pid === 19560, 'pid 19560');
    expect(row.registered).toBe(false);
    expect(row.sessionId).toBeNull();
    expect(report.staleRegistrations).toEqual([
      { pid: 19560, sessionId: ID, cwd: '/Users/g/git/aaaa' },
    ]);
  });

  it('a registration that states no time at all is not tied to any process', () => {
    const report = joinLiveSessions(procs, [reg(19560, ID, { procStart: '', startedAt: 0 })]);
    expect(report.live.find((s) => s.pid === 19560)?.registered).toBe(false);
    expect(report.staleRegistrations.map((r) => r.pid)).toEqual([19560]);
  });

  it('a background session with no procStart is listed: its process waited as a spare before', () => {
    const spare = ' 520 1 ttys009 40:00 Tue Dec  8 01:00:00 2026 claude bg-spare --bg-spare /tmp/s.sock';
    const report = joinLiveSessions(parsePsOutput(spare), [
      reg(520, ID, { procStart: '', startedAt: START_MS + 40 * 60_000, kind: 'bg', jobId: 'aaaa0000' }),
    ]);
    expect(report.live).toMatchObject([
      { pid: 520, sessionId: ID, registered: true, background: true, attachId: 'aaaa0000' },
    ]);
    expect(report.staleRegistrations).toEqual([]);
  });

  it('one pid filed under two accounts: the file that matches the process wins, the other is stale', () => {
    const OTHER = 'bbbb0000-0000-4000-8000-000000000002';
    const report = joinLiveSessions(procs, [
      reg(19560, OTHER, {
        procStart: 'Mon Dec 7 09:00:00 2026',
        accountLabel: 'work',
        accountDir: '/Users/g/.claude-work',
      }),
      reg(19560, ID),
    ]);
    expect(report.live.find((s) => s.pid === 19560)).toMatchObject({
      sessionId: ID,
      registered: true,
      accountLabel: 'main',
    });
    expect(report.staleRegistrations.map((r) => r.sessionId)).toEqual([OTHER]);
  });
});

describe('terminalGone — a terminal session whose terminal is gone (#94)', () => {
  it('marks a registered terminal session with no tty, and nothing else', () => {
    const lines = [
      ' 501 1 ??      00:10 Tue Dec  8 01:00:00 2026 claude -r',
      ' 502 1 ttys001 00:10 Tue Dec  8 01:00:00 2026 claude -r',
      ' 503 1 ??      00:10 Tue Dec  8 01:00:00 2026 claude --output-format stream-json',
      ' 504 1 ??      00:10 Tue Dec  8 01:00:00 2026 claude --output-format stream-json',
    ].join('\n');
    const report = joinLiveSessions(parsePsOutput(lines), [
      reg(501, 'aaaa0000-0000-4000-8000-000000000501'),
      reg(502, 'aaaa0000-0000-4000-8000-000000000502'),
      reg(503, 'aaaa0000-0000-4000-8000-000000000503', { entrypoint: 'claude-vscode' }),
      reg(504, 'aaaa0000-0000-4000-8000-000000000504', { entrypoint: 'sdk-ts' }),
    ]);
    const gone = report.live.filter((s) => s.terminalGone).map((s) => s.pid);
    expect(gone).toEqual([501]);
    // The flag is absent, not false, on every other row.
    expect(report.live.filter((s) => s.pid !== 501).every((s) => !('terminalGone' in s))).toBe(true);
  });

  it('isTerminalGone: an unregistered process is never "gone" — it is not listed without a tty at all', () => {
    expect(isTerminalGone({ registered: false, entrypoint: 'cli', tty: null })).toBe(false);
    expect(isTerminalGone({ registered: true, entrypoint: undefined, tty: null })).toBe(false);
    expect(isTerminalGone({ registered: true, entrypoint: 'cli', tty: null })).toBe(true);
  });
});

describe('readSessionRegistrations (via collectLiveSessions deps)', () => {
  it('passes the anchor flag through so a synthetic row can hide the account badge', async () => {
    const report = await collectLiveSessions({
      ps: async () => ' 19560 1 ttys033 00:01 Tue Dec  8 01:00:00 2026 claude -r',
      readRegistrations: () => [
        reg(19560, 'aaaa0000-0000-4000-8000-000000000001', {
          accountIsAnchor: true,
        }),
      ],
      cwdOf: async () => null,
    });
    expect(report.live[0]).toMatchObject({
      accountLabel: 'main',
      accountIsAnchor: true,
    });
  });
});

describe('collectLiveSessions', () => {
  it('asks lsof for a cwd only for unregistered sessions that lack one', async () => {
    const asked: number[] = [];
    const report = await collectLiveSessions({
      ps: async () => PS_SAMPLE,
      readRegistrations: () => [
        reg(19560, 'aaaa0000-0000-4000-8000-000000000001'),
      ],
      cwdOf: async (pid) => {
        asked.push(pid);
        return `/cwd/of/${pid}`;
      },
      sysctl: async () =>
        'vm.swapusage: total = 14336.00M  used = 13066.94M  free = 1221.06M  (encrypted)\n4\n',
    });
    expect(report.memory).toEqual({
      swapUsedMb: 13066.94,
      swapTotalMb: 14336,
      level: 4,
    });
    // Every tty-attached session except the registered one is unregistered here.
    expect(asked.sort((a, b) => a - b)).toEqual([
      22290, 33624, 67810, 93499, 99578,
    ]);
    expect(report.live.find((s) => s.pid === 99578)?.cwd).toBe('/cwd/of/99578');
    expect(report.live.find((s) => s.pid === 19560)?.cwd).toBe(
      '/Users/g/git/aaaa',
    );
  });
});

describe('the terminal column as a device number (tdev)', () => {
  // macOS: major in the top 8 bits, minor in the low 24.
  const dev = (major: number, minor: number) => major * 2 ** 24 + minor;
  const lookup = (files: Record<string, number>, listed: string[] = []) => ({
    rdev: (file: string) => files[file] ?? null,
    devNames: () => {
      listed.push('listed');
      return Object.keys(files).map((f) => f.slice('/dev/'.length));
    },
  });

  it('names a pty from its device file, trying ttysNNN first', () => {
    const listed: string[] = [];
    const cache = new Map<string, string>();
    const l = lookup({ '/dev/ttys045': dev(16, 45), '/dev/ttys004': dev(16, 4) }, listed);
    expect(ttyNameOf('16/45', l, cache)).toBe('ttys045');
    expect(ttyNameOf('16/4', l, cache)).toBe('ttys004');
    expect(listed).toEqual([]); // the guesses were right: /dev never listed
    expect(cache.get('16/4')).toBe('ttys004');
  });

  it('a device the guess misses is found by its number; one nobody has is null', () => {
    const l = lookup({ '/dev/ttys001': dev(16, 1), '/dev/console': dev(0, 0), '/dev/ttyp3': dev(4, 3) });
    expect(ttyNameOf('4/3', l, new Map())).toBe('ttyp3');
    // ttys001 exists, but with another number than 16/2 asks for.
    expect(ttyNameOf('16/2', l, new Map())).toBeNull();
  });

  it('a token that is already a name comes back as it is', () => {
    const none = lookup({});
    expect(ttyNameOf('ttys009', none, new Map())).toBe('ttys009');
  });

  it('collectLiveSessions names the live sessions\' terminals from tdev', async () => {
    let named = 0;
    const report = await collectLiveSessions({
      ps: async () =>
        ' 19560 1 16/33 00:01 Tue Dec  8 01:00:00 2026 claude -r\n 19561 1 ?? 00:01 Tue Dec  8 01:00:00 2026 claude\n',
      psNamed: async () => {
        named++;
        return '';
      },
      ttyName: (t) => (t === '16/33' ? 'ttys033' : t.includes('/') ? null : t),
      readRegistrations: () => [reg(19560, 'aaaa0000-0000-4000-8000-000000000001')],
      cwdOf: async () => null,
      sysctl: async () => '',
    });
    expect(report.live.map((s) => [s.pid, s.tty])).toEqual([[19560, 'ttys033']]);
    expect(named).toBe(0);
  });

  it('falls back to the named listing when a live session\'s number names nothing', async () => {
    let named = 0;
    const report = await collectLiveSessions({
      ps: async () => ' 19560 1 16/999 00:01 Tue Dec  8 01:00:00 2026 claude -r\n',
      psNamed: async () => {
        named++;
        return ' 19560 1 ttys999 00:01 Tue Dec  8 01:00:00 2026 claude -r\n';
      },
      ttyName: (t) => (t.includes('/') ? null : t),
      readRegistrations: () => [reg(19560, 'aaaa0000-0000-4000-8000-000000000001')],
      cwdOf: async () => null,
      sysctl: async () => '',
    });
    expect(named).toBe(1);
    expect(report.live.map((s) => s.tty)).toEqual(['ttys999']);
  });
});

// A `claude --bg` session and `claude attach` viewers, in the shapes
// measured 2026-12-15 (Claude Code 2.1.347): the session process runs the
// versioned binary under a `bg-pty-host`, so it HAS a tty (the daemon's
// pty), and a viewer is a plain `claude attach <id>` in a terminal tab.
// Ids, pids and ttys are invented.
describe('viewerOf', () => {
  const row = (extra: object) =>
    ({ pid: 1, sessionId: 's', background: true, ...extra }) as unknown as Parameters<typeof viewerOf>[0][number];
  const viewer = { pid: 9, tty: 'ttys009' };

  it('gives the viewer, or `none` for a session the report holds without one', () => {
    expect(viewerOf([row({ viewer })], 's')).toEqual(viewer);
    expect(viewerOf([row({})], 's')).toBe('none');
    expect(viewerOf([row({ sessionId: 'other', viewer }), row({})], 's')).toBe('none');
  });

  it('does not say `none` when the background session itself is missing: a viewer may be open', () => {
    expect(viewerOf([], 's')).toBe('unknown');
    expect(viewerOf([row({ background: undefined })], 's')).toBe('unknown');
  });
});

describe('joinLiveSessions — background sessions and their viewers', () => {
  const BG = '5a1e0c3d-1111-4111-8111-aaaaaaaaaaa1';
  const BG2 = '7b2f1d4e-2222-4222-8222-bbbbbbbbbbb2';
  const FG = '9c3a2e5f-3333-4333-8333-ccccccccccc3';
  const ps = (lines: string[]) =>
    parsePsOutput(lines.map((l) => l.replace('@', START)).join('\n'));
  const bgProcs = [
    ' 39839 1000 ttys014 01:00 @ /Users/g/.local/share/claude/versions/2.1.347 --resume /Users/g/.claude-work/projects/-w/5a1e0c3d-1111-4111-8111-aaaaaaaaaaa1.jsonl',
    ' 40254 1000 ttys023 01:00 @ /Users/g/.local/share/claude/versions/2.1.347 --resume /Users/g/.claude-work/projects/-w/7b2f1d4e-2222-4222-8222-bbbbbbbbbbb2.jsonl',
    ' 39439 1000 ?? 01:00 @ /Users/g/.local/share/claude/ClaudeCode.app/Contents/MacOS/claude --bg-pty-host /tmp/cc-daemon-501/x/spare/a.pty.sock 200 50 -- /Users/g/.local/share/claude/versions/2.1.347',
    ' 22353 1000 ttys003 01:00 @ claude --resume 9c3a2e5f-3333-4333-8333-ccccccccccc3',
  ];
  const regs = [
    reg(39839, BG, { kind: 'bg', jobId: '5a1e0c3d', name: 'billing retry latency' }),
    reg(40254, BG2, { kind: 'bg', jobId: '7b2f1d4e', name: 'nightly follow-ups' }),
    reg(22353, FG, { kind: 'interactive' }),
  ];

  it('marks a background session, with its attach id, and nothing else', () => {
    const { live } = joinLiveSessions(ps(bgProcs), regs);
    expect(mustFind(live, (s) => s.pid === 39839, 'bg')).toMatchObject({
      background: true,
      attachId: '5a1e0c3d',
      tty: 'ttys014',
    });
    expect(mustFind(live, (s) => s.pid === 22353, 'fg').background).toBeUndefined();
  });

  it('a viewer is not a session row: it is tied to the session it shows', () => {
    const { live } = joinLiveSessions(
      ps([...bgProcs, ' 45433 1000 ttys019 00:05 @ claude attach 5a1e0c3d']),
      regs,
    );
    expect(live.some((s) => s.pid === 45433)).toBe(false);
    expect(mustFind(live, (s) => s.pid === 39839, 'bg').viewer).toEqual({ pid: 45433, tty: 'ttys019' });
    expect(mustFind(live, (s) => s.pid === 40254, 'bg2').viewer).toBeUndefined();
  });

  it('a viewer attached by name is not tied: names cross accounts and change with /rename', () => {
    // Its tty would be where a switch goes and a reply is typed.
    const byName = joinLiveSessions(ps([...bgProcs, ' 45500 1000 ttys020 00:05 @ claude attach retry latency']), regs);
    expect(byName.live.some((s) => s.viewer)).toBe(false);
    const full = joinLiveSessions(ps([...bgProcs, ' 45501 1000 ttys021 00:05 @ claude attach billing retry latency']), regs);
    expect(full.live.some((s) => s.viewer)).toBe(false);
  });

  it('a viewer without a terminal is no tab, and an interactive session gets no viewer', () => {
    const { live } = joinLiveSessions(
      ps([
        ...bgProcs,
        ' 45600 1000 ?? 00:05 @ claude attach 5a1e0c3d',
        ' 45601 1000 ttys030 00:05 @ claude attach 9c3a2e5f',
      ]),
      regs,
    );
    expect(live.some((s) => s.viewer)).toBe(false);
  });

  it('a background session claimed from the daemon spare is live, by its registration', () => {
    const spare = ' 17894 1000 ttys018 01:00 @ claude bg-spare --bg-spare /tmp/cc-daemon-501/x/spare/c7.claim.sock';
    const { live } = joinLiveSessions(ps([spare, ' 45433 1000 ttys019 00:05 @ claude attach 6d4b3f60']), [
      reg(17894, '6d4b3f60-1111-4111-8111-111111111111', { kind: 'bg', jobId: '6d4b3f60' }),
    ]);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ pid: 17894, background: true, viewer: { pid: 45433, tty: 'ttys019' } });
    // An unclaimed spare (no registration) stays out, as before.
    expect(joinLiveSessions(ps([spare]), []).live).toEqual([]);
  });

  it('a job that now runs a /branch copy says so, and its viewer is still tied by the job id', () => {
    // anthropics/claude-code#116534: the job keeps the original's short id
    // (5a1e0c3d) while its registration names the branch (4ee123a7-…).
    const BRANCH = '4ee123a7-4444-4444-8444-ddddddddddd4';
    const { live } = joinLiveSessions(
      ps([bgProcs[0].replace(BG, BRANCH), bgProcs[1], ' 45433 1000 ttys019 00:05 @ claude attach 5a1e0c3d']),
      [reg(39839, BRANCH, { kind: 'bg', jobId: '5a1e0c3d' }), regs[1]],
    );
    expect(mustFind(live, (s) => s.pid === 39839, 'branched')).toMatchObject({
      sessionId: BRANCH,
      attachId: '5a1e0c3d',
      branchedFrom: '5a1e0c3d',
      viewer: { pid: 45433, tty: 'ttys019' },
    });
    expect(mustFind(live, (s) => s.pid === 40254, 'bg2').branchedFrom).toBeUndefined();
  });

  it('a background session without a tty is not "terminal gone"', () => {
    const { live } = joinLiveSessions(
      ps([bgProcs[0].replace('ttys014', '??')]),
      [regs[0]],
    );
    expect(live[0]).toMatchObject({ background: true, tty: null });
    expect(live[0].terminalGone).toBeUndefined();
    expect(isTerminalGone({ registered: true, entrypoint: 'cli', tty: null, background: true })).toBe(false);
  });
});

describe('attachTargetOf', () => {
  it('reads what a `claude attach` line attaches to', () => {
    expect(attachTargetOf('claude attach 5a1e0c3d')).toBe('5a1e0c3d');
    expect(attachTargetOf('/Users/g/.local/bin/claude attach retry latency')).toBe('retry latency');
  });

  it('is null for anything else', () => {
    expect(attachTargetOf('claude attach')).toBeNull();
    expect(attachTargetOf('claude attach --help')).toBeNull();
    expect(attachTargetOf('claude please attach the file')).toBeNull();
    expect(attachTargetOf('script -q /dev/null claude attach 5a1e0c3d')).toBeNull();
    expect(attachTargetOf('claude --resume 5a1e0c3d')).toBeNull();
  });

  it('a viewer is not counted as a session process', () => {
    expect(isSessionProcess({ pid: 1, rssKb: 1, tty: 'ttys019', uptimeSec: 1, startUtc: '', args: 'claude attach 5a1e0c3d' })).toBe(false);
  });
});

describe('backgroundForAttachTarget', () => {
  const a = { sessionId: '5a1e0c3d-1111-4111-8111-aaaaaaaaaaa1', attachId: '5a1e0c3d', name: 'billing retry latency' };
  const b = { sessionId: '7b2f1d4e-2222-4222-8222-bbbbbbbbbbb2', attachId: '7b2f1d4e', name: 'retry follow-ups' };
  it('the short id or the full session id finds its session', () => {
    expect(backgroundForAttachTarget('5a1e0c3d', [a, b])).toBe(a);
    expect(backgroundForAttachTarget(b.sessionId, [a, b])).toBe(b);
  });
  it('a name, whole or in part, finds nothing', () => {
    expect(backgroundForAttachTarget('LATENCY', [a, b])).toBeNull();
    expect(backgroundForAttachTarget('billing retry latency', [a, b])).toBeNull();
    expect(backgroundForAttachTarget('retry', [a, b])).toBeNull();
    expect(backgroundForAttachTarget('nothing', [a, b])).toBeNull();
  });
  it('an id two candidates share is a tie: none', () => {
    expect(backgroundForAttachTarget('5a1e0c3d', [a, { ...b, attachId: '5a1e0c3d' }])).toBeNull();
  });
});
