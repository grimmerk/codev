import { describe, expect, it } from 'vitest';

import {
  composeLoad,
  cpuTimeMs,
  LoadSample,
  newPerSecond,
  ownersOf,
  parseLoadTable,
  pidsToAsk,
  pidsToName,
  programName,
  scriptName,
  sessionInEnvironment,
  weightyPids,
} from './session-load';

// `TZ=UTC LC_ALL=C ps -axo pid=,ppid=,rss=,time=,lstart=,comm=` on macOS; names and ids invented.
const line = (pid: number, ppid: number, mb: number, time: string, comm: string, start = '07:06:18') =>
  `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${String(mb * 1024).padStart(6)} ${time.padStart(9)} Tue Nov  3 ${start} 2026     ${comm}`;
const table = (...lines: string[]) => parseLoadTable(lines.join('\n'));

const S1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const S2 = '22222222-aaaa-4aaa-8aaa-000000000002';
const GONE = '33333333-aaaa-4aaa-8aaa-000000000003';
const ROOTS = [{ pid: 100, sessionId: S1 }, { pid: 200, sessionId: S2 }];

describe('reading a listing', () => {
  it('reads every column, with a path that has spaces', () => {
    expect(table(line(12, 1, 3, '2003:42.35', '/Applications/Some App.app/Contents/MacOS/Some App')).get(12)).toEqual({
      pid: 12, ppid: 1, rssKb: 3072, cpuMs: 120222350, start: 'Tue Nov 3 07:06:18 2026', comm: '/Applications/Some App.app/Contents/MacOS/Some App',
    });
    expect(table('garbage', ' 1 2 3 x Tue Nov 3 07:06:18 2026 zsh').size).toBe(0);
  });

  it('CPU times', () => {
    expect(cpuTimeMs('0:01.02')).toBe(1020);
    expect(cpuTimeMs('1:02:03.50')).toBe(3723500);
    expect(cpuTimeMs('1-00:00:01')).toBe(86401000);
    expect(cpuTimeMs('soon')).toBeNaN();
  });
});

describe('names', () => {
  it('an app’s helpers are the app; Xcode’s tools are themselves; a program may name itself', () => {
    expect(programName('/Applications/A Browser.app/Contents/Frameworks/X.framework/Helpers/A Browser Helper (GPU).app/Contents/MacOS/A Browser Helper (GPU)')).toBe('A Browser');
    expect(programName('/Applications/Xcode.app/Contents/Developer/usr/bin/git')).toBe('git');
    expect(programName('(git)')).toBe('git');
    expect(programName('node (vitest 3)')).toBe('vitest');
    expect(programName('claude bg-spare')).toBe('claude');
    expect(programName('-/bin/zsh')).toBe('zsh');
    // An app by the name of its folder only.
    expect(programName('/opt/py/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python', 'train')).toBe('train');
  });

  it('an interpreter is what it runs, and never its arguments', () => {
    expect(scriptName('node /p/node_modules/.bin/vitest run --token abc')).toBe('vitest');
    expect(scriptName('node --require ./a.cjs --max-old-space-size=8 /p/node_modules/typescript/bin/tsc -p .')).toBe('tsc');
    expect(scriptName('node /p/node_modules/@acme/tool/dist/cli.js')).toBe('@acme/tool');
    expect(scriptName('node /p/scripts/make-music.mjs up')).toBe('make-music');
    expect(scriptName('python3 -m http.server 8000')).toBe('http.server');
    expect(scriptName('/bin/zsh -c export KEY=secret; run')).toBeNull();
    expect(scriptName('node -e secret()')).toBeNull();
    // Python's -O takes no word, bash's does.
    expect(scriptName('python3 -O -c token=secret;run()')).toBeNull();
    expect(scriptName('python3 -O /p/tools/pack.py')).toBe('pack.py');
    expect(scriptName('/bin/bash -O extglob -c token=secret')).toBeNull();
    expect(scriptName('bash -su -- -r secret')).toBeNull();
    expect(scriptName('/bin/bash -o pipefail /p/make-build.sh')).toBe('make-build.sh');
    expect(scriptName('-zsh')).toBeNull();
    // Arguments of a script that comes on stdin; code in the option itself.
    for (const c of ['sh -s - --token SECRET', 'bash -s -- --key SECRET', 'node --eval=f("x", SECRET)', 'python3 - SECRET', 'perl -e1 SECRET'])
      expect(scriptName(c), c).toBeNull();
    expect(scriptName('bash -o pipefail -c run SECRET')).toBeNull();
    expect(scriptName('bun run dev')).toBe('dev');
    expect(programName('node', 'vitest')).toBe('vitest');
    expect(programName('git', 'vitest')).toBe('git');
    expect(programName('node', null)).toBe('node');
  });
});

describe('whose a process is', () => {
  const t = table(
    line(50, 1, 90, '0:01.00', '/Applications/Term.app/Contents/MacOS/term'),
    line(51, 50, 1, '0:00.01', '-/bin/zsh'),
    line(100, 51, 300, '1:00.00', 'claude'),
    line(101, 100, 1, '0:00.01', '/bin/zsh'),
    line(102, 101, 80, '0:09.00', 'node'),
    // A session started from inside another one is its own.
    line(200, 101, 200, '0:30.00', 'claude'),
    line(201, 200, 40, '0:02.00', 'node'),
    // The person's own work in a tab beside it.
    line(60, 50, 30, '0:05.00', 'node'),
    // Parents gone.
    line(300, 1, 70, '0:03.00', 'node'),
    line(301, 300, 10, '0:01.00', '/usr/bin/tool'),
    line(400, 1, 1, '0:00.10', '/bin/bash'),
    line(402, 400, 1, '0:00.10', '/usr/bin/lockf'),
    line(401, 402, 20, '0:04.00', 'node'),
    line(500, 1, 5, '0:00.50', 'node'),
    line(600, 1, 5, '0:00.50', '/usr/libexec/thing'),
    // The background service of Claude Code: whoever started it says nothing.
    line(700, 1, 60, '0:07.00', '/Users/me/.local/bin/claude'),
    line(701, 700, 60, '0:07.00', 'claude bg-spare'),
    // A session whose terminal is gone is not asked whose it is.
    line(800, 1, 60, '0:07.00', 'node'),
  );
  const env: Record<number, string> = { 300: S1, 401: GONE, 60: S2, 700: S2 };
  const owners = ownersOf(t, ROOTS, (pid) => env[pid] ?? null);
  const who = (pid: number) => {
    const o = owners.get(pid);
    return !o ? null : 'left' in o ? `left ${o.left}` : 'service' in o ? `in ${o.service}` : o.root.sessionId;
  };

  it('goes to the nearest session above it', () => {
    expect([100, 101, 102].map(who)).toEqual([S1, S1, S1]);
    expect([200, 201].map(who)).toEqual([S2, S2]);
    expect([50, 51, 60].map(who)).toEqual([null, null, null]);
  });

  it('with its parent gone: only by its own environment, and what is below goes with it', () => {
    expect([300, 301].map(who)).toEqual([S1, S1]);
    expect(who(500)).toBeNull();
    // The shell and the tool above hide their environment, so they stay unknown; what they run does not.
    expect(who(401)).toBe(`left ${GONE}`);
    expect([400, 402].map(who)).toEqual([null, null]);
  });

  it('asks only those that can say it: no system programs, no service of Claude Code, nothing under a session or an app', () => {
    expect(pidsToAsk(t, [...ROOTS, { pid: 800, sessionId: GONE }]).sort((a, b) => a - b)).toEqual([50, 300, 301, 400, 401, 402, 500]);
    expect([700, 701].map(who)).toEqual(['in Claude Code’s background service', 'in Claude Code’s background service']);
  });

  it('a service that others connect to is nobody’s, with all below it; a session in there is itself', () => {
    const rows = table(
      line(100, 1, 300, '1:00.00', 'claude'),
      line(110, 100, 1, '0:00.01', '/bin/zsh'),
      // Known by its command line, first below the session and then on its own.
      line(300, 110, 60, '0:03.00', '/opt/bin/codex'),
      line(301, 300, 900, '0:03.00', 'node'),
      line(400, 1, 60, '0:03.00', '/opt/bin/codex'),
      line(401, 400, 900, '0:03.00', 'node'),
      // Known by its name. The second session runs in one of its windows.
      line(500, 1, 5, '0:03.00', 'tmux'),
      line(501, 500, 900, '0:03.00', 'node'),
      line(200, 500, 300, '1:00.00', 'claude'),
      line(201, 200, 900, '0:03.00', 'node'),
      // What only outlived its parent is still the session's.
      line(600, 1, 900, '0:03.00', 'node'),
    );
    const o = ownersOf(rows, ROOTS, () => S1, [], (pid) => (pid === 300 || pid === 400 ? 'Codex' : null));
    expect([300, 301, 400, 401, 500, 501].map((pid) => o.get(pid))).toEqual(['Codex', 'Codex', 'Codex', 'Codex', 'tmux', 'tmux'].map((service) => ({ service })));
    expect([110, 201, 600].map((pid) => o.get(pid))).toMatchObject([{ root: { pid: 100 } }, { root: { pid: 200 } }, { root: { pid: 100 } }]);
    expect(pidsToAsk(rows, ROOTS)).not.toContain(501);
  });

  it('a loop of parents ends', () => {
    const loop = table(line(7, 8, 1, '0:01.00', 'node'), line(8, 7, 1, '0:01.00', 'node'));
    expect(ownersOf(loop, [], () => S1).get(7)).toBeNull();
  });

  it('the environment: a whole id, as Claude Code writes it', () => {
    const inNode = (environment: string, args = '') => sessionInEnvironment('node', `node x.js${args}`, `node x.js${args}${environment}`);
    expect(inNode(` A=1 CLAUDE_CODE_SESSION_ID=${S1} B=2`)).toBe(S1);
    expect(inNode(` CLAUDE_CODE_SESSION_ID=${S1}`)).toBe(S1);
    expect(inNode(' OTHER_CLAUDE_CODE_SESSION_ID=1 A=1')).toBeNull();
    expect(inNode(' CLAUDE_CODE_SESSION_ID=../../x')).toBeNull();
  });

  it('an argument that looks like the variable makes nobody’s process the session’s', () => {
    const args = ` --env CLAUDE_CODE_SESSION_ID=${S2}`;
    const inNode = (environment: string) => sessionInEnvironment('node', `node x.js${args}`, `node x.js${args}${environment}`);
    expect(inNode(' A=1')).toBeNull();
    expect(inNode('')).toBeNull(); // its environment is not shown
    expect(inNode(` CLAUDE_CODE_SESSION_ID=${S1} A=1`)).toBe(S1);
    // The two answers of `ps` do not fit: not known, rather than guessed.
    expect(sessionInEnvironment('node', 'node (vitest 3)', `node x.js CLAUDE_CODE_SESSION_ID=${S1}`)).toBeUndefined();
  });

  it('an installed app that a session opened is the person’s, unless a program drives it', () => {
    const says = (comm: string, args = '') => sessionInEnvironment(comm, `${comm}${args}`, `${comm}${args} A=1 CLAUDE_CODE_SESSION_ID=${S1}`);
    // `open` gives its environment to the app it opens (tried with a throwaway app).
    expect(says('/Applications/A Browser.app/Contents/MacOS/A Browser')).toBeNull();
    expect(says('/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal')).toBeNull();
    expect(says('/Users/me/Applications/Term.app/Contents/MacOS/term')).toBeNull();
    expect(says('/Applications/A Browser.app/Contents/MacOS/A Browser', ' --headless --user-data-dir=/tmp/x')).toBe(S1);
    expect(says('/Users/me/Library/Caches/pw/A Browser for Testing.app/Contents/MacOS/A Browser')).toBe(S1);
  });

  it('what a one-shot run left goes to the session above that run, while it goes on', () => {
    const ONE = '44444444-aaaa-4aaa-8aaa-000000000004';
    const run = { pid: 110, sessionId: ONE };
    const lines = [line(100, 1, 300, '1:00.00', 'claude'), line(300, 1, 70, '0:03.00', 'node')];
    const kind = (rows: string[], oneShots: typeof ROOTS) => {
      const o = ownersOf(table(...rows), ROOTS, () => ONE, oneShots).get(300);
      return !o || 'service' in o ? null : 'left' in o ? 'left' : o.root.pid;
    };
    expect(kind([...lines, line(110, 100, 200, '0:09.00', 'claude')], [run])).toBe(100);
    // Started by hand: it is nobody's, but not left behind either.
    expect(kind([...lines, line(110, 1, 200, '0:09.00', 'claude')], [run])).toBeNull();
    expect(kind(lines, [run])).toBe('left');
  });
});

describe('composeLoad', () => {
  const at = (ms: number, ...lines: string[]): LoadSample => ({ at: ms, table: table(...lines) });
  const before = at(
    1000,
    line(100, 1, 300, '1:00.00', 'claude'),
    line(102, 100, 80, '0:09.00', 'node'),
    line(103, 100, 10, '5:00.00', 'node'),
    line(200, 1, 200, '0:30.00', 'claude'),
    line(900, 1, 10, '9:00.00', '/usr/sbin/service'),
  );
  const now = at(
    3000,
    line(100, 1, 310, '1:00.06', 'claude'),
    // 4.8 s of CPU in 2 s: a program with several threads.
    line(102, 100, 90, '0:13.80', 'node'),
    // The same number, another process: only what it used since it began.
    line(103, 100, 10, '0:00.20', 'node', '07:09:00'),
    // New in between.
    line(104, 102, 50, '0:01.00', 'node (vitest 1)'),
    line(200, 1, 200, '0:30.00', 'claude'),
    line(900, 1, 10, '9:01.00', '/usr/sbin/service'),
  );
  const report = composeLoad(before, now, ROOTS, { sessionOfPid: () => null, scriptOf: (pid) => (pid === 102 ? 'vitest' : null) });

  it('counts what was used between the listings, for the whole tree', () => {
    const [first, second] = report.sessions;
    expect(report.seconds).toBe(2);
    expect(first).toMatchObject({ pid: 100, sessionId: S1, processes: 4, rssKb: 460 * 1024, adopted: 0, own: { rssKb: 310 * 1024 } });
    expect(first.own.cpu).toBeCloseTo(3);
    expect(first.cpu).toBeCloseTo(3 + 240 + 10 + 50);
    expect(second).toMatchObject({ pid: 200, processes: 1 });
    expect(second.cpu).toBe(0);
    expect(report.rest).toMatchObject({ processes: 1 });
    expect(report.rest.cpu).toBeCloseTo(50);
  });

  it('adds up programs by name, the heaviest first', () => {
    expect(report.sessions[0].programs.map((p) => [p.name, p.processes, Math.round(p.cpu)])).toEqual([['vitest', 2, 290], ['node', 1, 10], ['claude', 1, 3]]);
  });

  it('what runs in a shared service is in the rest, by the service it runs in', () => {
    const rows = (time: string) => table(line(500, 1, 5, '0:00.10', 'tmux'), line(501, 500, 90, time, 'node'), line(600, 1, 90, time, 'node'));
    const r = composeLoad({ at: 0, table: rows('0:01.00') }, { at: 1000, table: rows('0:02.00') }, [], { sessionOfPid: () => S1, scriptOf: () => 'vitest' });
    // The one on its own names a session that does not run; the one in tmux names it too, and is not asked.
    expect(r.leftBehind).toMatchObject([{ pids: [600] }]);
    expect(r.rest.programs).toMatchObject([{ name: 'vitest', within: 'tmux', processes: 1, cpu: 100 }, { name: 'tmux', within: 'tmux' }]);
  });

  it('every process is counted once', () => {
    const all = [...report.sessions, ...report.leftBehind, report.rest];
    expect(all.reduce((n, x) => n + x.processes, 0)).toBe(now.table.size);
  });

  it('a session that has ended since is not listed', () => {
    expect(composeLoad(before, now, [{ pid: 4242, sessionId: S1 }], { sessionOfPid: () => null }).sessions).toEqual([]);
  });

  it('a tree of many small processes is worth a question', () => {
    const small = Array.from({ length: 5 }, (_, i) => line(31 + i, 30, 8, '0:00.10', 'helper'));
    const s = at(1000, line(30, 1, 4, '0:00.10', 'browser'), ...small, line(40, 1, 5, '0:00.10', 'node'));
    expect([...weightyPids(s, { ...s, at: 3000 })]).toEqual([30]);
  });

  it('new programs per second: how far the process numbers moved, also past their end', () => {
    const s = (ms: number, lister?: number): LoadSample => ({ at: ms, table: new Map(), ...(lister ? { lister: { pid: lister, at: ms } } : {}) });
    expect(newPerSecond(s(0, 5000), s(10_000, 6500))).toBe(150);
    expect(newPerSecond(s(0, 99_500), s(10_000, 500))).toBeCloseTo(99.9);
    expect(newPerSecond(s(0), s(10_000, 500))).toBeNull();
  });

  it('names only interpreters that weigh something', () => {
    expect(pidsToName(before, now)).toEqual([102, 103]);
  });
});
