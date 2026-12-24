import { describe, expect, it } from 'vitest';

import { CodexTabDeps, CodexTui, listCodexRows, openCodexThread, parseTuis, pickCodexTui } from './codex-open';
import { CodexRowData, dotStatusOf, filterCodexRows, mergeCodexRows, rowOfCodex } from './codex-rows';
import type { CodexSession } from './cli/codex-sessions';
import { buildSessionListView, isClaudeRow, ListViewSession } from './session-list-view';

const id = (n: number) => `01a2aaaa-0000-7000-8000-${String(n).padStart(12, '0')}`;
const data = (n: number, over: Partial<CodexRowData> = {}): CodexRowData => ({
  sessionId: id(n), title: `thread ${n}`, project: '/w/acme', account: 'main', home: '/h/.codex',
  firstPrompt: 'write the docs', lastActivityMs: n * 1000, branch: 'topic', running: 'no', ...over,
});
const claude = (sid: string, t: number): ListViewSession => ({ sessionId: sid, project: '/p', projectName: 'p', lastTimestamp: t, messageCount: 9 });
const ids = (rows: ListViewSession[]) => rows.map((r) => r.sessionId);

describe('codex rows', () => {
  it('are no Claude rows: nothing that needs a Claude transcript may act on them', () => {
    expect(isClaudeRow(rowOfCodex(data(1)))).toBe(false);
    expect(isClaudeRow(claude('a', 1))).toBe(true);
    expect(isClaudeRow({ ...claude('a', 1), __liveOrphan: true })).toBe(false);
    expect(isClaudeRow(undefined)).toBe(false);
  });

  it('go by time among the Claude rows, whose own order is kept', () => {
    // b before a although older: the list was sorted by something else.
    const rows = mergeCodexRows([claude('b', 1500), claude('a', 3500)], [data(1), data(2), data(4)].map(rowOfCodex));
    expect(ids(rows)).toEqual([id(4), id(2), 'b', 'a', id(1)]);
    const same = [claude('a', 1)];
    expect(mergeCodexRows(same, [])).toBe(same);
  });

  it('while searching, title hits come before the rest, Codex or not', () => {
    const rows = mergeCodexRows(
      [claude('hit', 1500), claude('rest', 9000)],
      [data(1, { title: 'docs' }), data(8)].map(rowOfCodex),
      { query: 'docs', isTitleHit: (s) => s.sessionId === 'hit' },
    );
    expect(ids(rows)).toEqual(['hit', id(1), 'rest', id(8)]);
  });

  it('are found by title, prompt, folder, account, branch and id, and by is:codex', () => {
    const rows = [data(1, { title: 'Billing' }), data(2, { account: 'work', running: 'yes', status: 'working' })].map(rowOfCodex);
    const found = (q: string) => ids(filterCodexRows(rows, q));
    expect(found('billing')).toEqual([id(1)]);
    expect(found('title:billing')).toEqual([id(1)]);
    expect(found('docs acme')).toHaveLength(2);
    expect(found('account:work')).toEqual([id(2)]);
    expect(found('branch:topic')).toHaveLength(2);
    expect(found('codex')).toHaveLength(2);
    expect(found('is:codex')).toHaveLength(2);
    expect(found('is:codex is:working')).toEqual([id(2)]);
    expect(found('is:pinned')).toEqual([]);
    expect(found(id(1))).toEqual([id(1)]);
    // The full-text index has no Codex transcripts.
    expect(found('text:docs')).toEqual([]);
  });

  it('show in the timeline and, while running, in the live scope; never in pins or a saved list', () => {
    const view = (over: object) =>
      ids(
        buildSessionListView({
          sessions: [claude('a', 1), rowOfCodex(data(1)), rowOfCodex(data(2, { running: 'yes' }))],
          allSessions: [claude('a', 1)], extraPinnedSessions: [], pins: { a: {} }, hidden: [], activePids: {},
          hasCustomTitle: () => false, hasPrLink: () => false, isSearching: false, pinnedOnly: false,
          pinnedCollapsed: true, minorsExpanded: false, activeDetectionReady: true, ...over,
        }).displayedSessions,
      );
    expect(view({})).toEqual(['a', id(1), id(2)]);
    expect(view({ liveOnly: true })).toEqual([id(2)]);
    expect(view({ pinnedOnly: true })).toEqual(['a']);
  });

  it('a dot only for what the daemon says', () => {
    expect(dotStatusOf('active', [])).toBe('working');
    expect(dotStatusOf('active', ['waitingOnApproval'])).toBe('needs-attention');
    expect(dotStatusOf('idle', [])).toBe('idle');
    expect(dotStatusOf('unknown', [])).toBeUndefined();
  });
});

describe('the tab of a running thread', () => {
  const tui = (pid: number, over: Partial<CodexTui> = {}): CodexTui => ({ pid, tty: 'ttys001', command: 'codex', home: '/h', cwd: '/w', ...over });
  const open = (n: number, over = {}) => ({ id: id(n), cwd: '/w', originator: 'codex-tui', ...over });
  const t = { sessionId: id(1), home: '/h', project: '/w' };

  const pick = (tuis: CodexTui[], threads: ReturnType<typeof open>[], unread: string[] = []) => pickCodexTui(t, tuis, { threads, unread });

  it('is the only TUI of that home in that folder, for the only thread open there', () => {
    expect(pick([tui(5), tui(6, { cwd: '/x' }), tui(7, { home: '/other' })], [open(1), open(2, { cwd: '/x' })])?.pid).toBe(5);
    expect(pick([tui(5, { command: `codex resume ${id(1)}`, cwd: '' })], [open(1)])?.pid).toBe(5);
  });

  it('is not known when anything else is possible', () => {
    const cases: [CodexTui[], ReturnType<typeof open>[]][] = [
      [[tui(5), tui(6)], [open(1)]], // two tabs
      [[tui(5)], [open(1), open(2)]], // two threads
      [[tui(5)], [open(2)]], // the open one is another
      [[tui(5)], []], // not in the daemon
      [[tui(5)], [open(1, { originator: 'codex_work_desktop' })]], // the app has it
      [[tui(5, { command: `codex resume ${id(2)}` })], [open(1)]], // the tab says another
      [[tui(5, { command: `codex resume ${id(1)}` }), tui(6, { command: `codex resume ${id(1)}` })], [open(1)]],
      [[], [open(1)]],
      // `/resume` of a thread from another folder: the first one stays loaded for a while.
      [[tui(5)], [open(1), open(2, { cwd: '/x' })]],
      [[tui(5, { command: `codex resume ${id(1)}` })], [open(1), open(2, { cwd: '/x' })]],
      // A TUI whose thread the daemon does not have.
      [[tui(5), tui(6, { cwd: '/x' })], [open(1)]],
    ];
    for (const [tuis, loaded] of cases) expect(pick(tuis, loaded)).toBeNull();
    // A loaded thread the daemon did not describe could be the one in the tab.
    expect(pick([tui(5)], [open(1)], [id(2)])).toBeNull();
    // Codex's own short-lived helper thread does not count.
    expect(pick([tui(5)], [open(1), open(2, { ephemeral: true })])?.pid).toBe(5);
  });

  it('reads home and command line apart from the environment', () => {
    const out = [
      '  5 ttys001  codex resume abc PATH=/bin CODEX_HOME=/h/my codex HOME=/h',
      '  6 ttys002  /opt/codex HOME=/h',
      '  7 ??       codex HOME=/h',
    ].join('\n');
    expect(parseTuis(out, '/dflt')).toEqual([
      { pid: 5, tty: 'ttys001', command: 'codex resume abc', home: '/h/my codex' },
      { pid: 6, tty: 'ttys002', command: '/opt/codex', home: '/dflt' },
    ]);
  });
});

describe('opening', () => {
  const home = { label: 'main', home: '/h/.codex' };
  const session = (over: Partial<CodexSession> = {}): CodexSession => ({
    home, sessionId: id(1), title: 't', titleKind: 'name', kind: 'interactive', project: '/w', originator: 'codex-tui',
    firstPrompt: 'p', createdMs: 1, lastActivityMs: 2, archived: false, branch: null, model: null, rolloutPath: '/r', ...over,
  });
  const loaded = { home, id: id(1), name: null, cwd: '/w', status: 'idle', activeFlags: [], preview: '', updatedAt: 0, originator: 'codex-tui' };
  const make = (over: Partial<CodexTabDeps> = {}, s = session(), run = { asked: true, threads: [] as any[], held: [] as string[], unread: [] as string[] }) => {
    const calls: string[] = [];
    const deps: CodexTabDeps = {
      homes: () => [home],
      read: async () => ({ sessions: [s], warnings: [] }),
      running: async () => new Map([[home.home, run]]),
      tuis: async () => [{ pid: 5, tty: 'ttys001', command: 'codex', home: '/h/.codex', cwd: '/w' }],
      switchTo: async (pid) => { calls.push(`switch ${pid}`); return 'switched'; },
      launch: async (command, cwd) => void calls.push(`launch ${cwd} ${command}`),
      safePath: (p) => !/["\\$`]/.test(p), isFolder: () => true, mayLaunch: () => true, ...over,
    };
    return { deps, calls, open: () => openCodexThread(id(1), home.home, deps) };
  };

  it('resumes a stopped thread under its own account', async () => {
    const m = make();
    expect(await m.open()).toBe('opened');
    expect(m.calls).toEqual([`launch /w CODEX_HOME='/h/.codex' command codex resume ${id(1)}`]);
  });

  it('looks again once it may start: what it read first can be old', async () => {
    let reads = 0;
    const stopped = { asked: true, threads: [] as any[], held: [] as string[], unread: [] as string[] };
    const open = { asked: true, threads: [loaded], held: [id(1)], unread: [] as string[] };
    const late = make({ running: async () => new Map([[home.home, reads++ ? open : stopped]]) });
    expect(await late.open()).toBe('switched');
    expect(late.calls).toEqual(['switch 5']);
  });

  it('is started once: the guard is asked only when it would start', async () => {
    const asked: string[] = [];
    const no = { mayLaunch: (x: string) => { asked.push(x); return false; } };
    const again = make(no);
    expect(await again.open()).toMatch(/opened a moment ago/);
    expect([again.calls, asked]).toEqual([[], [id(1)]]);
    // Open by now: gone to, whatever the guard would say.
    const open = make(no, session(), { asked: true, threads: [loaded], held: [id(1)], unread: [] });
    expect(await open.open()).toBe('switched');
    expect(asked).toHaveLength(1);
  });

  it('goes to the tab of a running one, and never starts a second', async () => {
    const run = { asked: true, threads: [loaded], held: [id(1)], unread: [] };
    const there = make({}, session(), run);
    expect(await there.open()).toBe('switched');
    expect(there.calls).toEqual(['switch 5']);
    // Its tab was closed: Codex keeps the thread loaded for a while.
    const closed = make({ tuis: async (): Promise<CodexTui[]> => [{ pid: 6, tty: 'ttys002', command: `codex resume ${id(4)}`, home: '/h/.codex', cwd: '/other' }] }, session(), run);
    expect(await closed.open()).toMatch(/If you have just closed it.*try again/);
    expect(closed.calls).toEqual([]);
    const two = [5, 6].map((pid) => ({ pid, tty: `ttys00${pid}`, command: 'codex', home: '/h/.codex', cwd: '/w' }));
    for (const over of [{ switchTo: async () => 'unreachable' as const }, { tuis: async (): Promise<CodexTui[]> => two }]) {
      const lost = make(over, session(), run);
      expect(await lost.open()).toMatch(/nothing was opened/);
      expect(lost.calls).toEqual([]);
    }
    const later = make({ switchTo: async () => ({ message: 'Open Rex and try again.' }) }, session(), run);
    expect(await later.open()).toBe('Open Rex and try again.');
    expect(later.calls).toEqual([]);
    const app = make({}, session(), { asked: true, threads: [], held: [id(1)], unread: [] });
    expect(await app.open()).toMatch(/cannot tell in which tab/);
    expect(app.calls).toEqual([]);
    const unknown = make({}, session(), { asked: false, threads: [], held: [], unread: [] });
    expect(await unknown.open()).toMatch(/Could not find out/);
    expect(unknown.calls).toEqual([]);
  });

  it('opens nothing it cannot open safely', async () => {
    const cases = [
      make({ isFolder: () => false }), make({}, session({ project: '/w"$(x)' })), make({}, session({ rolloutPath: null })),
      make({ homes: () => [] }), make({ read: async () => ({ sessions: [], warnings: [] }) }),
      make({ launch: async () => { throw new Error('no terminal'); } }),
    ];
    // The terminal was too slow to answer: it says so itself, and a tab may be coming.
    const slow = make({ launch: async () => { throw Object.assign(new Error('x'), { killed: true }); } });
    expect(await slow.open()).toBe('maybe');
    const unread = make({ read: async () => ({ sessions: [], warnings: ['Codex account "main" could not be read (x)'] }) });
    expect(await unread.open()).toMatch(/could not be read.*nothing was opened/);
    for (const m of cases) {
      expect(await m.open()).toMatch(/ /);
      expect(m.calls).toEqual([]);
    }
  });

  it('lists only threads of a Codex window or app', async () => {
    const all = [session(), session({ sessionId: id(2), kind: 'exec' }), session({ sessionId: id(3), archived: true })];
    const { deps } = make({ read: async () => ({ sessions: all, warnings: ['w'] }) });
    const r = await listCodexRows(deps);
    expect(r.rows.map((x) => [x.sessionId, x.running])).toEqual([[id(1), 'no']]);
    expect(r.warnings).toEqual(['w']);
  });
});
