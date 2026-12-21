import { describe, expect, it } from 'vitest';

import type { ListViewSession } from '../session-list-view';
import { buildLiveRows, LiveRowsContext } from './live-rows';
import type { LiveReport } from './types';

type Proc = {
  pid: number;
  sessionId: string | null;
  cwd?: string | null;
  background?: boolean;
  viewer?: { pid: number; tty: string; terminal?: string };
  terminalGone?: boolean;
};

const report = (procs: Proc[]): LiveReport =>
  ({
    live: procs.map((p) => ({
      cwd: '/w/proj',
      rssKb: 10,
      tty: 'ttys001',
      uptimeSec: 60,
      registered: true,
      ...p,
    })),
    staleRegistrations: [],
    measuredAt: 0,
  }) as unknown as LiveReport;

const row = (sessionId: string): ListViewSession => ({
  sessionId,
  project: '/w/p',
  projectName: 'p',
});

const ctx = (over: Partial<LiveRowsContext>): LiveRowsContext => ({
  allSessions: [],
  extraScopeSessions: [],
  liveReport: null,
  activeStateRef: { current: {} },
  ...over,
});

describe('buildLiveRows', () => {
  it('gives nothing before the first live report', () => {
    expect(buildLiveRows(ctx({ allSessions: [row('a')] }))).toEqual({
      liveBySession: {},
      liveOrphans: [],
    });
  });

  it('attaches one process to its known session row, with its facts', () => {
    const { liveBySession, liveOrphans } = buildLiveRows(
      ctx({
        allSessions: [row('a')],
        liveReport: report([
          {
            pid: 7,
            sessionId: 'a',
            background: true,
            viewer: { pid: 8, tty: 't', terminal: 'ghostty' },
          },
        ]),
      }),
    );
    expect(liveOrphans).toEqual([]);
    expect(liveBySession.a).toMatchObject({
      pid: 7,
      background: true,
      hasViewer: true,
      viewerTerminal: 'ghostty',
    });
  });

  it('lets the detection map pick the representative when that pid is still live', () => {
    const { liveBySession, liveOrphans } = buildLiveRows(
      ctx({
        allSessions: [row('a')],
        activeStateRef: { current: { a: 2 } },
        liveReport: report([
          { pid: 1, sessionId: 'a' },
          { pid: 2, sessionId: 'a' },
        ]),
      }),
    );
    expect(liveBySession.a.pid).toBe(2);
    expect(
      liveOrphans.map((r) => [r.sessionId, r.activePid, r.__liveExtra]),
    ).toEqual([['a', 1, true]]);
  });

  it('falls back to the first live process when the mapped pid is gone', () => {
    const { liveBySession, liveOrphans } = buildLiveRows(
      ctx({
        allSessions: [row('a')],
        activeStateRef: { current: { a: 99 } },
        liveReport: report([
          { pid: 1, sessionId: 'a' },
          { pid: 2, sessionId: 'a' },
        ]),
      }),
    );
    expect(liveBySession.a.pid).toBe(1);
    expect(liveOrphans.map((r) => r.activePid)).toEqual([2]);
  });

  it('gives a process with no session id a row of its own, named after its folder', () => {
    const { liveOrphans } = buildLiveRows(
      ctx({
        liveReport: report([
          { pid: 5, sessionId: null, cwd: '/w/side-project' },
        ]),
      }),
    );
    expect(liveOrphans).toHaveLength(1);
    expect(liveOrphans[0]).toMatchObject({
      sessionId: 'pid:5',
      projectName: 'side-project',
      __liveOrphan: true,
      isActive: true,
      activePid: 5,
    });
  });

  it('shows a process whose session the list does not know, and still records it by id', () => {
    const { liveBySession, liveOrphans } = buildLiveRows(
      ctx({ liveReport: report([{ pid: 3, sessionId: 'new' }]) }),
    );
    expect(liveBySession.new.pid).toBe(3);
    expect(liveOrphans.map((r) => [r.sessionId, r.__liveOrphan])).toEqual([
      ['new', false],
    ]);
  });

  it('counts a session from the by-id fetch (extraScopeSessions) as known', () => {
    const { liveOrphans } = buildLiveRows(
      ctx({
        extraScopeSessions: [row('old')],
        liveReport: report([{ pid: 4, sessionId: 'old' }]),
      }),
    );
    expect(liveOrphans).toEqual([]);
  });
});
