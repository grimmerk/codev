/**
 * #175: the Sessions tab (`collectLiveSessions` → `joinLiveSessions`) and the
 * `codev session` CLI (`liveRegistrations`) must call the SAME sessions
 * running. One set of synthetic `sessions/<pid>.json` files and one process
 * table go through both paths; the running sets must be equal.
 *
 * Every file and process here is invented; HOME and the account directories
 * are temp paths, so nothing reads the real ~/.claude.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({ main: '', work: '' }));

vi.mock('./accounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./accounts')>();
  const accounts = () => [
    {
      label: 'main',
      dir: hoisted.main,
      configDirEnv: null,
      identityFile: '/nonexistent/.claude.json',
      isAnchor: true,
    },
    {
      label: 'work',
      dir: hoisted.work,
      configDirEnv: hoisted.work,
      identityFile: '/nonexistent/.claude-work.json',
      isAnchor: false,
    },
  ];
  return { ...actual, getAccounts: accounts, getScannableAccounts: accounts };
});

import { getScannableAccounts } from './accounts';
import { ProcessInfo, liveRegistrations } from './cli/session-self';
import { collectLiveSessions } from './live-sessions';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-live-parity-'));
hoisted.main = path.join(tmp, 'main');
hoisted.work = path.join(tmp, 'work');

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const START = 'Tue Dec 8 01:00:00 2026';
const LATER = 'Wed Dec 9 07:30:00 2026';
const id = (n: number) => `aaaa0000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const register = (
  dir: string,
  pid: number,
  sessionId: string,
  procStart?: string,
  entrypoint = 'cli',
  startedAt?: string,
) => {
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'sessions', `${pid}.json`),
    JSON.stringify({
      pid,
      sessionId,
      cwd: '/work/repo',
      ...(procStart === undefined ? {} : { procStart }),
      ...(startedAt === undefined ? {} : { startedAt: Date.parse(startedAt) }),
      kind: 'interactive',
      entrypoint,
    }),
  );
};

// The process table both paths see: pid → start.
const running = new Map<number, string>([
  [701, START], // its file matches → running
  [702, LATER], // its file says START: a later process holds the pid
  [704, START], // its file has no procStart and no startedAt
  [705, START], // filed under BOTH accounts, only the work file matches
  [706, START], // a running session with no file at all
  [707, START], // a `claude -p` one-shot: registered, but not a session to list
  [708, START], // no procStart; the file was made 40 minutes later → running
  [709, LATER], // no procStart; the process started after the file was made
  [710, START], // no procStart; older than the file, but another program
]);
const commands = new Map<number, string>([[708, 'claude bg-spare'], [710, '/usr/sbin/cupsd']]);
register(hoisted.main, 701, id(1), START);
register(hoisted.main, 702, id(2), START);
register(hoisted.main, 703, id(3), START); // pid not running
register(hoisted.main, 704, id(4));
register(hoisted.main, 705, id(51), LATER);
register(hoisted.work, 705, id(52), START);
register(hoisted.main, 707, id(7), START, 'sdk-cli');
for (const pid of [708, 709, 710]) {
  register(hoisted.main, pid, id(pid - 700), undefined, 'cli', '2026-12-08T01:40:00.000Z');
}

/** The table as the app's `ps -Ao pid=,rss=,tty=,etime=,lstart=,args=` prints it. */
const appPs = (): string =>
  [...running]
    .map(([pid, start]) => ` ${pid} 1000 ttys00${pid % 10}    00:10 ${start} ${commands.get(pid) ?? 'claude'} -r`)
    .join('\n');

/** The table as the CLI's `ps -o pid=,ppid=,lstart=,comm= -p …` answers. */
const cliProcesses = (pids: number[]): Map<number, ProcessInfo> =>
  new Map(
    pids
      .filter((pid) => running.has(pid))
      .map((pid) => [pid, { pid, ppid: 1, startUtc: running.get(pid) as string, command: commands.get(pid) ?? 'claude' }]),
  );

describe('one running rule for the Sessions tab and the CLI (#175)', () => {
  it('the same files and processes give the same running sessions through both paths', async () => {
    const cli = liveRegistrations(getScannableAccounts(), cliProcesses)
      .map((r) => r.sessionId)
      .sort();
    const report = await collectLiveSessions({
      ps: async () => appPs(),
      cwdOf: async () => null,
      sysctl: async () => '',
    });
    const app = report.live
      .filter((s) => s.registered)
      .map((s) => s.sessionId as string)
      .sort();

    expect(cli).toEqual([id(1), id(8), id(52)]);
    expect(app).toEqual(cli);
    // And what is not running is stale on the app side, every file of it.
    expect(report.staleRegistrations.map((r) => r.sessionId).sort()).toEqual(
      [id(2), id(3), id(4), id(9), id(10), id(51)].sort(),
    );
  });
});
