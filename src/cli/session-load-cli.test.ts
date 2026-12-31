import { describe, expect, it } from 'vitest';

import type { TreeLoad } from './session-load';
import { LoadCliDeps, runLoadCli } from './session-load-cli';
import type { LoadReading } from './session-load-read';
import type { Registration } from './session-self';

const S1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const GONE = '33333333-aaaa-4aaa-8aaa-000000000003';
const MB = 1024;
const tree = (cpu: number, mb: number, programs: [string, number, number, number][]): TreeLoad => ({
  cpu, rssKb: mb * MB, processes: programs.reduce((n, p) => n + p[1], 0),
  programs: programs.map(([name, processes, c, m]) => ({ name, processes, cpu: c, rssKb: m * MB })),
});
const reading: LoadReading = {
  seconds: 2.04,
  busyMs: 700,
  memoryIs: 'resident',
  facts: undefined as never,
  incomplete: false,
  newPerSecond: 151.6,
  sessions: [
    { ...tree(243.4, 3000, [['vitest', 8, 240.2, 2500], ['claude', 1, 3.2, 300], ['zsh', 2, 0, 4]]), pid: 100, sessionId: S1, own: { cpu: 3.2, rssKb: 300 * MB }, adopted: 0 },
  ],
  leftBehind: [{ ...tree(0, 160, [['A Browser', 10, 0, 160]]), sessionId: GONE, pids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] }],
  rest: tree(90, 8000, [['WindowServer', 1, 60, 90]]),
  registrations: new Map([[100, { pid: 100, name: 'registered name', accountLabel: 'main', cwd: '/p/shop' } as Registration]]),
};
const run = async (args: string[], over: Partial<LoadCliDeps> = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[][] = [];
  const code = await runLoadCli(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    accounts: () => [],
    titles: (closed) => {
      asked.push(closed);
      return new Map([[GONE, 'old shop tests']]);
    },
    read: async () => reading,
    machine: () => ({ load: 41.26, cores: 10 }),
    ...over,
  });
  return { code, out, err, asked };
};

describe('codev session load', () => {
  it('JSON: whole numbers, the registration’s name when there is no title, titles asked for closed sessions', async () => {
    const { code, out, asked } = await run([]);
    expect(code).toBe(0);
    expect(asked).toEqual([[GONE]]);
    const j = JSON.parse(out.join('\n'));
    expect(j).toMatchObject({ measuredSeconds: 2, cores: 10, loadAverage: 41.3, newProgramsPerSecond: 150, rest: { cpu: 90, memoryMb: 8000 } });
    expect(j.sessions[0]).toMatchObject({
      title: 'registered name', sessionId: S1, account: 'main', projectPath: '/p/shop', cpu: 243, memoryMb: 3000, processes: 11, own: { cpu: 3, memoryMb: 300 },
    });
    expect(j.sessions[0].programs[0]).toEqual({ name: 'vitest', processes: 8, cpu: 240, memoryMb: 2500 });
    expect(j.incomplete).toBe(false);
    const open = await run(['--pretty'], { read: async () => ({ ...reading, incomplete: true }) });
    expect(open.out.join('\n')).toContain('not in a session, or not known to be');
    expect(j.leftBehind[0]).toMatchObject({ title: 'old shop tests', pids: reading.leftBehind[0].pids });
  });

  it('--pretty: the session, what uses the CPU below it, what was left behind with its pids, the rest', async () => {
    const { out } = await run(['--pretty']);
    expect(out).toEqual([
      '  CPU   memory  session',
      ' 243%   2.9 GB  registered name (main)',
      '                vitest ×8 240% · claude itself 3%',
      '',
      'Left behind by sessions that do not run now:',
      '   0%   160 MB  old shop tests: A Browser ×10 160 MB',
      '                pid 1 2 3 4 5 6 7 8 9 10 11 12 and 2 more',
      '',
      '  90%   7.8 GB  not in a session: WindowServer 60%',
      '',
      'Measured over 2 s; 100% is one of 10 cores. Load average 41.3. About 150 programs started per second.',
    ]);
  });

  it('names the shared service that a program of the rest runs in', async () => {
    const rest = tree(300, 900, [['vitest', 41, 300, 900]]);
    const inTmux = { ...reading, rest: { ...rest, programs: rest.programs.map((p) => ({ ...p, within: 'tmux' })) } };
    const { out } = await run(['--pretty'], { read: async () => inTmux });
    expect(out.join('\n')).toContain('not in a session: vitest ×41 in tmux 300%');
    const json = JSON.parse((await run([], { read: async () => inTmux })).out.join('\n'));
    expect(json.rest.programs[0]).toMatchObject({ name: 'vitest', within: 'tmux' });
  });

  it('a wrong argument is refused before anything is read', async () => {
    const { code, err } = await run(['--top'], { read: () => Promise.reject(new Error('read')) });
    expect(code).toBe(2);
    expect(err[0]).toContain('"--top"');
  });
});
