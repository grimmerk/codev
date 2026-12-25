import { describe, expect, it } from 'vitest';

import type { LiveSession, SessionRegistration } from './live-sessions';
import { TermProgramStatus, type TermStatusDeps } from './term-program-status';

const live = (pid: number, tty: string | null, sessionId: string | null, registered = true): LiveSession => ({
  pid,
  sessionId,
  cwd: '/work/repo',
  rssKb: 1,
  tty,
  uptimeSec: 1,
  registered,
});

const reg = (pid: number, sessionId: string): SessionRegistration => ({
  pid,
  sessionId,
  cwd: '/work/repo',
  entrypoint: 'cli',
  procStart: '',
  startedAt: 0,
  accountLabel: 'main',
  accountDir: '/accounts/main',
});

/** A Term tab whose shell (pid 100) is on ttys009, with claude pid 200 on it. */
const world = () => {
  const state = {
    shell: 100 as number | null,
    alive: new Set([100, 200]),
    sessions: [live(200, 'ttys009', 's-1'), live(300, 'ttys002', 's-other')],
    regs: [reg(200, 's-1'), reg(300, 's-other')],
    psCalls: 0,
    clock: 1000,
  };
  const deps: TermStatusDeps = {
    shellPid: () => state.shell,
    ttyOfPid: async (pid) => (pid === 100 ? '/dev/ttys009\n' : null),
    liveSessions: async () => {
      state.psCalls++;
      return state.sessions;
    },
    readRegistrations: () => state.regs,
    isAlive: (pid) => state.alive.has(pid),
    now: () => state.clock++,
  };
  return { state, deps, tps: new TermProgramStatus(deps) };
};

describe('TermProgramStatus', () => {
  it('binds the record to the one claude process on the Term tab tty', async () => {
    const { tps } = world();
    expect(await tps.report('state=working:app=claude-code')).toBe(true);
    expect(tps.current()).toEqual({ sessionId: 's-1', record: { state: 'working', app: 'claude-code', at: 1000 } });
  });

  it('runs ps once per process, not once per report', async () => {
    const { tps, state } = world();
    await tps.report('state=idle');
    await tps.report('state=working');
    await tps.report('state=idle');
    expect(state.psCalls).toBe(1);
  });

  it('follows the process to its new session id after /clear', async () => {
    const { tps, state } = world();
    await tps.report('state=idle');
    state.regs = [reg(200, 's-2'), reg(300, 's-other')];
    await tps.report('state=working');
    expect(tps.current()?.sessionId).toBe('s-2');
  });

  it('resolves again when a second claude registers on the tty (the first one suspended)', async () => {
    const { tps, state } = world();
    await tps.report('state=idle');
    // ⌃Z, then `claude` again in the same shell: two processes on ttys009.
    state.alive.add(201);
    state.sessions.push(live(201, 'ttys009', 's-nested'));
    state.regs.push(reg(201, 's-nested'));
    await tps.report('state=working');
    expect(tps.current()).toBeNull();
    expect(state.psCalls).toBe(2);
  });

  it("resolves again when the bound process's registration is gone", async () => {
    const { tps, state } = world();
    await tps.report('state=idle');
    state.regs = [reg(300, 's-other')];
    state.sessions = [live(200, 'ttys009', 's-1', false), live(300, 'ttys002', 's-other')];
    await tps.report('state=working');
    expect(tps.current()).toBeNull();
  });

  it('never guesses: two claude processes on the tty leave it unbound', async () => {
    const { tps, state } = world();
    state.sessions.push(live(201, 'ttys009', 's-nested'));
    expect(await tps.report('state=working')).toBe(true);
    expect(tps.current()).toBeNull();
  });

  it('ignores an unregistered process on the tty', async () => {
    const { tps, state } = world();
    // A `--resume` process carries its id in its arguments but has not registered.
    state.sessions = [live(200, 'ttys009', 's-1', false)];
    state.regs = [];
    await tps.report('state=working');
    expect(tps.current()).toBeNull();
  });

  it('binds on a later report once the session has registered', async () => {
    const { tps, state } = world();
    const all = state.sessions;
    state.sessions = []; // Claude Code reports idle before it writes sessions/<pid>.json
    await tps.report('state=idle');
    expect(tps.current()).toBeNull();
    state.sessions = all;
    await tps.report('state=working');
    expect(tps.current()?.sessionId).toBe('s-1');
  });

  it('stays unbound when ps fails, and reports no change for a dud payload', async () => {
    const { tps } = world();
    const failing = new TermProgramStatus({
      shellPid: () => 100,
      ttyOfPid: async () => 'ttys009',
      liveSessions: async () => {
        throw new Error('ps returned no processes');
      },
      readRegistrations: () => [],
      isAlive: () => true,
      now: () => 1,
    });
    await failing.report('state=working');
    expect(failing.current()).toBeNull();
    expect(await tps.report('nonsense')).toBe(false);
  });

  it('drops the record on a root clear (Claude Code sends one on /exit)', async () => {
    const { tps } = world();
    await tps.report('state=done');
    expect(await tps.report('state=clear')).toBe(true);
    expect(tps.current()).toBeNull();
  });

  it('drops the record when the bound process has exited', async () => {
    const { tps, state } = world();
    await tps.report('state=working');
    state.alive.delete(200);
    expect(tps.current()).toBeNull();
  });

  it('re-binds after the process is gone, to the next claude on the tty', async () => {
    const { tps, state } = world();
    await tps.report('state=working');
    state.alive.delete(200);
    state.alive.add(400);
    state.sessions = [live(400, 'ttys009', 's-3')];
    await tps.report('state=idle');
    expect(tps.current()?.sessionId).toBe('s-3');
  });

  it('drops everything on reset (pty exit or respawn), including a report still in flight', async () => {
    const { tps } = world();
    await tps.report('state=working');
    const inFlight = tps.report('state=blocked:kind=question');
    expect(tps.reset()).toBe(true);
    expect(await inFlight).toBe(false);
    expect(tps.current()).toBeNull();
    expect(tps.reset()).toBe(false);
  });

  it('keeps no binding from a ps that finished after reset', async () => {
    const { tps, state, deps } = world();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const liveSessions = deps.liveSessions;
    deps.liveSessions = async () => {
      await gate;
      return liveSessions();
    };
    const inFlight = tps.report('state=working');
    await Promise.resolve();
    tps.reset();
    // The new pty: shell 101 on ttys010, where no claude runs; 200 lives on.
    state.shell = 101;
    deps.ttyOfPid = async (pid) => (pid === 101 ? 'ttys010' : null);
    release();
    expect(await inFlight).toBe(false);
    deps.liveSessions = liveSessions;
    await tps.report('state=idle');
    expect(tps.current()).toBeNull();
  });

  it('applies reports in arrival order even when binding waits on ps', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const tps = new TermProgramStatus({
      shellPid: () => 100,
      ttyOfPid: async () => 'ttys009',
      liveSessions: async () => {
        await gate;
        return [live(200, 'ttys009', 's-1')];
      },
      readRegistrations: () => [reg(200, 's-1')],
      isAlive: () => true,
      now: () => 1,
    });
    const first = tps.report('state=working');
    const second = tps.report('state=done');
    release();
    await Promise.all([first, second]);
    expect(tps.current()?.record.state).toBe('done');
  });

  it('leaves the root alone for child records', async () => {
    const { tps } = world();
    await tps.report('state=idle');
    expect(await tps.report('state=working:id=bg-1')).toBe(false);
    expect(tps.current()?.record.state).toBe('idle');
  });
});
