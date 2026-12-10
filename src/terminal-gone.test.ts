import { describe, expect, it, vi } from 'vitest';

import type { LiveSession } from './live-sessions';
import { stopTerminalGoneSession, terminalGoneTarget } from './terminal-gone';

const ID = 'aaaa0000-0000-4000-8000-000000000001';

const live = (over: Partial<LiveSession> = {}): LiveSession => ({
  pid: 4242,
  sessionId: ID,
  cwd: '/work/repo',
  rssKb: 1000,
  tty: null,
  uptimeSec: 60,
  registered: true,
  entrypoint: 'cli',
  terminalGone: true,
  ...over,
});

describe('terminalGoneTarget', () => {
  it('names the process only while it is that session and its terminal is gone', () => {
    expect(terminalGoneTarget({ live: [live()] }, 4242, ID)?.pid).toBe(4242);
    // Its terminal is back (or it never lost it).
    expect(terminalGoneTarget({ live: [live({ terminalGone: undefined, tty: 'ttys001' })] }, 4242, ID)).toBeNull();
    // Another session now holds the pid.
    expect(terminalGoneTarget({ live: [live({ sessionId: 'bbbb0000-0000-4000-8000-000000000002' })] }, 4242, ID)).toBeNull();
    // Not running.
    expect(terminalGoneTarget({ live: [] }, 4242, ID)).toBeNull();
  });

  it('refuses a request that is not a pid and a session id', () => {
    const report = { live: [live({ pid: 1 })] };
    expect(terminalGoneTarget(report, 1, ID)).toBeNull(); // never launchd
    expect(terminalGoneTarget({ live: [live()] }, '4242', ID)).toBeNull();
    expect(terminalGoneTarget({ live: [live()] }, 4242.5, ID)).toBeNull();
    expect(terminalGoneTarget({ live: [live()] }, 4242, '')).toBeNull();
  });
});

describe('stopTerminalGoneSession — never without an explicit yes', () => {
  const deps = (over: Partial<Parameters<typeof stopTerminalGoneSession>[2]> = {}) => ({
    collect: vi.fn(async () => ({ live: [live()] })),
    confirm: vi.fn(async () => true),
    kill: vi.fn(),
    ...over,
  });

  it('asks, checks again, then sends one SIGTERM-style kill to that pid', async () => {
    const d = deps();
    expect(await stopTerminalGoneSession(4242, ID, d)).toEqual({ ok: true });
    expect(d.confirm).toHaveBeenCalledTimes(1);
    expect(d.collect).toHaveBeenCalledTimes(2);
    expect(d.kill).toHaveBeenCalledWith(4242);
  });

  it('does nothing when the user does not confirm', async () => {
    const d = deps({ confirm: vi.fn(async () => false) });
    expect(await stopTerminalGoneSession(4242, ID, d)).toEqual({ ok: false, reason: 'cancelled' });
    expect(d.kill).not.toHaveBeenCalled();
  });

  it('does not even ask about a session that still has its terminal', async () => {
    const d = deps({ collect: vi.fn(async () => ({ live: [live({ terminalGone: undefined, tty: 'ttys001' })] })) });
    expect(await stopTerminalGoneSession(4242, ID, d)).toEqual({ ok: false, reason: 'not-terminal-gone' });
    expect(d.confirm).not.toHaveBeenCalled();
    expect(d.kill).not.toHaveBeenCalled();
  });

  it('does not kill when the process changed while the dialog was open', async () => {
    const reports = [{ live: [live()] }, { live: [live({ sessionId: 'cccc0000-0000-4000-8000-000000000003' })] }];
    const d = deps({ collect: vi.fn(async () => reports.shift() as { live: LiveSession[] }) });
    expect(await stopTerminalGoneSession(4242, ID, d)).toEqual({ ok: false, reason: 'changed' });
    expect(d.kill).not.toHaveBeenCalled();
  });

  it('reports a failed listing or kill instead of throwing', async () => {
    const boom = deps({ collect: vi.fn(async () => { throw new Error('ps returned no processes'); }) });
    expect(await stopTerminalGoneSession(4242, ID, boom)).toMatchObject({ ok: false, reason: 'failed' });
    const eperm = deps({ kill: vi.fn(() => { throw new Error('EPERM'); }) });
    expect(await stopTerminalGoneSession(4242, ID, eperm)).toMatchObject({ ok: false, reason: 'failed', error: 'EPERM' });
  });
});
