import { describe, expect, it } from 'vitest';

import {
  isClaudeCommand,
  isLive,
  parsePsLine,
  ProcessInfo,
  proofFor,
  readProcesses,
  Registration,
  registrationFrom,
  resolveSelf,
} from './session-self';

const ID_A = '11111111-aaaa-4aaa-8aaa-000000000001';
const ID_B = '11111111-bbbb-4bbb-8bbb-000000000002';
const START = 'Sun Nov  1 10:00:00 2026';
/** `START` as a registration's `startedAt` has it. */
const START_MS = Date.parse('2026-11-01T10:00:00.000Z');
const MIN = 60_000;

const proc = (over: Partial<ProcessInfo> = {}): ProcessInfo => ({
  pid: 800,
  ppid: 1,
  startUtc: 'Sun Nov 1 10:00:00 2026',
  command: 'claude',
  ...over,
});

const reg = (over: Partial<Registration> = {}): Registration => ({
  pid: 800,
  sessionId: ID_A,
  cwd: '/Users/dev/git/acme-app',
  procStart: START,
  name: 'billing fix',
  status: 'busy',
  kind: 'interactive',
  entrypoint: 'cli',
  startedAt: START_MS,
  updatedAt: 1793527500000,
  messagingSocketPath: '/tmp/cc-socks/800.sock',
  jobId: '',
  accountLabel: 'main',
  accountDir: '/Users/dev/.claude',
  ...over,
});

const shell = proc({ pid: 900, ppid: 800, command: '/bin/zsh', startUtc: 'Sun Nov 1 10:05:00 2026' });

describe('parsePsLine', () => {
  it('reads pid, ppid, start and command from a real ps line', () => {
    // `ps -o pid=,ppid=,lstart=,comm=` under TZ=UTC LC_ALL=C.
    expect(parsePsLine(' 6121  5475 Fri Nov 20 12:19:21 2026     claude\n')).toEqual({
      pid: 6121,
      ppid: 5475,
      startUtc: 'Fri Nov 20 12:19:21 2026',
      command: 'claude',
    });
    // A single-digit day is space-padded; a command may contain spaces.
    expect(
      parsePsLine('  900   800 Sun Nov  1 10:05:00 2026     /Applications/My App.app/Contents/MacOS/app'),
    ).toEqual({
      pid: 900,
      ppid: 800,
      startUtc: 'Sun Nov 1 10:05:00 2026',
      command: '/Applications/My App.app/Contents/MacOS/app',
    });
    expect(parsePsLine('')).toBeNull();
  });
});

describe('proofFor', () => {
  it('accepts a matching start time, whatever the padding', () => {
    expect(proofFor(reg(), proc(), undefined)).toBe('process-start');
  });

  it('rejects a registration whose start time is another process’s — even if everything else fits', () => {
    const stale = reg({ procStart: 'Sat Oct 31 08:00:00 2026' });
    expect(proofFor(stale, proc(), ID_A)).toBeNull();
  });

  it('without a start time, a process that is not Claude Code needs the environment to name the same session', () => {
    const old = reg({ procStart: '' });
    expect(proofFor(old, proc({ command: '/bin/zsh' }), ID_A)).toBe('environment');
    expect(proofFor(old, proc({ command: '/bin/zsh' }), ID_B)).toBeNull();
    expect(proofFor(old, proc({ command: '/bin/zsh' }), undefined)).toBeNull();
  });

  it('a process merely being called claude is not proof: the file may be an earlier process’s', () => {
    // A file left by a session that exited; a NEW claude now has its pid.
    // It started after the file was made, so it must not be believed.
    const leftover = reg({ procStart: '', startedAt: START_MS - MIN });
    for (const command of ['claude', '/usr/local/bin/claude', 'claude-code']) {
      expect(proofFor(leftover, proc({ command }), undefined)).toBeNull();
      expect(proofFor(leftover, proc({ command }), ID_B)).toBeNull();
    }
    expect(
      resolveSelf([proc()], (pid) => (pid === 800 ? [leftover] : []), ID_B),
    ).toMatchObject({ ok: false, reason: 'not-in-session' });
  });

  it('without a start time, a claude older than the file is proof, whatever the environment names', () => {
    const noStart = reg({ procStart: '', startedAt: START_MS + 40 * MIN });
    expect(proofFor(noStart, proc(), undefined)).toBe('process-start');
    expect(proofFor(noStart, proc(), ID_B)).toBe('process-start');
  });
});

describe('resolveSelf', () => {
  const lookup =
    (table: Record<number, Registration[]>) =>
    (pid: number): Registration[] =>
      table[pid] ?? [];

  it('finds the nearest ancestor that owns a registration', () => {
    const r = resolveSelf([shell, proc()], lookup({ 800: [reg()] }), ID_A);
    expect(r).toEqual({
      ok: true,
      registration: reg(),
      proof: 'process-start',
      environmentAgrees: true,
    });
  });

  it('prefers the nearer session when sessions are nested', () => {
    const inner = proc({ pid: 850, ppid: 800, startUtc: 'Sun Nov 1 10:03:00 2026' });
    const innerReg = reg({
      pid: 850,
      sessionId: ID_B,
      procStart: 'Sun Nov  1 10:03:00 2026',
      accountLabel: 'work',
    });
    const r = resolveSelf(
      [shell, inner, proc()],
      lookup({ 850: [innerReg], 800: [reg()] }),
      ID_B,
    );
    expect(r.ok && r.registration.sessionId).toBe(ID_B);
    expect(r.ok && r.registration.accountLabel).toBe('work');
  });

  it('reports — and does not hide — an environment that names another session', () => {
    const r = resolveSelf([shell, proc()], lookup({ 800: [reg()] }), ID_B);
    expect(r).toMatchObject({ ok: true, environmentAgrees: false });
    expect(r.ok && r.registration.sessionId).toBe(ID_A);
    const none = resolveSelf([shell, proc()], lookup({ 800: [reg()] }));
    expect(none).toMatchObject({ ok: true, environmentAgrees: null });
  });

  it('skips a stale registration and says "not in a session" rather than use it', () => {
    const stale = reg({ procStart: 'Sat Oct 31 08:00:00 2026' });
    expect(resolveSelf([shell, proc()], lookup({ 800: [stale] }), ID_A)).toMatchObject({
      ok: false,
      reason: 'not-in-session',
    });
    expect(resolveSelf([], lookup({}), ID_A)).toMatchObject({
      ok: false,
      reason: 'not-in-session',
    });
  });

  it('one pid registered under two accounts: the environment decides, or nobody does', () => {
    const main = reg();
    const work = reg({ sessionId: ID_B, accountLabel: 'work', accountDir: '/Users/dev/.claude-work' });
    const table = lookup({ 800: [main, work] });
    const decided = resolveSelf([proc()], table, ID_B);
    expect(decided.ok && decided.registration.accountLabel).toBe('work');
    expect(resolveSelf([proc()], table, undefined)).toMatchObject({
      ok: false,
      reason: 'ambiguous',
    });
    expect(
      resolveSelf([proc()], table, '99999999-9999-4999-8999-999999999999'),
    ).toMatchObject({ ok: false, reason: 'ambiguous' });
  });
});

describe('which registrations are running', () => {
  it('isLive: the pid must be running AND have started when the file says', () => {
    expect(isLive(reg(), proc())).toBe(true);
    // Padding differs between ps and the file; the time does not.
    expect(isLive(reg({ procStart: 'Sun Nov 1 10:00:00 2026' }), proc())).toBe(true);
    // A reused pid: alive, but a different process.
    expect(isLive(reg(), proc({ startUtc: 'Mon Nov 2 09:00:00 2026' }))).toBe(false);
    expect(isLive(reg(), undefined)).toBe(false);
    expect(isLive(reg(), proc({ pid: 801 }))).toBe(false);
    // A file that states a start is held to it, however the times compare.
    expect(isLive(reg({ startedAt: START_MS + 40 * MIN }), proc({ startUtc: 'Sun Nov 1 09:59:59 2026' }))).toBe(false);
  });

  describe('isLive: a file with no procStart', () => {
    const noStart = (startedAt: number) => reg({ procStart: '', startedAt });

    it('is its process’s when a claude older than the file has the pid, by seconds or by hours', () => {
      expect(isLive(noStart(START_MS + 700), proc())).toBe(true);
      expect(isLive(noStart(START_MS + 5 * 60 * MIN), proc({ command: 'claude bg-spare' }))).toBe(true);
      // `ps` shows whole seconds.
      expect(isLive(noStart(START_MS), proc())).toBe(true);
    });

    it('is a leftover when the process started after the file was made', () => {
      expect(isLive(noStart(START_MS - 3000), proc())).toBe(false);
      expect(isLive(noStart(START_MS - 24 * 60 * MIN), proc({ command: 'claude bg-spare' }))).toBe(false);
    });

    it('is nobody’s when the process is not Claude Code, or there is none', () => {
      expect(isLive(noStart(START_MS + MIN), proc({ command: '/bin/zsh' }))).toBe(false);
      expect(isLive(noStart(START_MS + MIN), undefined)).toBe(false);
      expect(isLive(noStart(START_MS + MIN), proc({ pid: 801 }))).toBe(false);
    });

    it('cannot be tied to a process without both times', () => {
      expect(isLive(noStart(0), proc())).toBe(false);
      expect(isLive(noStart(START_MS + MIN), proc({ startUtc: '' }))).toBe(false);
    });
  });

  it('isClaudeCommand: `comm` and `args`, by name or by path', () => {
    for (const c of [
      'claude',
      'claude bg-spare',
      'claude --resume x',
      './claude',
      '/Users/dev/.local/bin/claude daemon run',
      '/Users/dev/.local/share/claude/versions/2.1.358',
      '/Users/dev/.local/share/claude/versions/2.1.358 --bg-spare /tmp/x.sock',
      '/Users/dev/Library/Application Support/Claude/claude-code/2.1.358/claude.app/Contents/MacOS/claude --add-dir=/a/b',
    ]) expect(isClaudeCommand(c), c).toBe(true);
    for (const c of [
      '',
      '/bin/zsh',
      'claude-code',
      'vim claude',
      '/usr/bin/less /Users/dev/bin/claude',
      '/Applications/Claude.app/Contents/MacOS/Claude',
      '/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper',
      'node /Users/dev/.claude/plugins/x.js',
    ]) expect(isClaudeCommand(c), c).toBe(false);
  });

  it('registrationFrom: a file that names no session is not one', () => {
    const account = { label: 'main', dir: '/Users/dev/.claude', configDirEnv: null, isAnchor: true };
    // Shape of a real peer-token-only file (2.1.329); values invented.
    expect(
      registrationFrom({ peerToken: 'abc', procStart: START, pidDomain: 'darwin' }, 800, account),
    ).toBeNull();
    expect(registrationFrom({ pid: 801, sessionId: ID_A }, 800, account)).toBeNull();
    expect(
      registrationFrom(
        { pid: 800, sessionId: ID_A, cwd: '/x', startedAt: 5, updatedAt: 'soon', status: 'idle' },
        800,
        account,
      ),
    ).toMatchObject({ pid: 800, sessionId: ID_A, status: 'idle', startedAt: 5, updatedAt: 0, kind: '' });
  });

  it('registrationFrom: reads the messaging socket, and only a string counts', () => {
    const account = { label: 'main', dir: '/Users/dev/.claude', configDirEnv: null, isAnchor: true };
    // Field name and value shape as in a real sessions/<pid>.json (2.1.341).
    expect(
      registrationFrom(
        { pid: 800, sessionId: ID_A, messagingSocketPath: '/tmp/cc-socks/800.sock' },
        800,
        account,
      )?.messagingSocketPath,
    ).toBe('/tmp/cc-socks/800.sock');
    expect(
      registrationFrom({ pid: 800, sessionId: ID_A, messagingSocketPath: 7 }, 800, account)
        ?.messagingSocketPath,
    ).toBe('');
  });

  it('readProcesses: one real ps call, and a pid that is not running is simply absent', () => {
    // Real `ps`. 99998 is a valid pid that is almost never running.
    const found = readProcesses([process.pid, 99998]);
    expect(found.has(process.pid)).toBe(true);
    // A pid macOS cannot have makes `ps` fail the whole call; the running
    // process must still be found.
    const odd = readProcesses([process.pid, 99999999]);
    expect([...odd.keys()]).toEqual([process.pid]);
    expect(found.get(process.pid)?.startUtc).toMatch(/^\w{3} \w{3} \d{1,2} [\d:]{8} \d{4}$/);
    expect(readProcesses([]).size).toBe(0);
  });
});
