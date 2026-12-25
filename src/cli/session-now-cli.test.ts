import { describe, expect, it } from 'vitest';

import { NowCliDeps, runNowCli } from './session-now-cli';
import type { SessionFacts } from './session-facts';

const NOW = Date.parse('2026-12-25T08:00:00Z');
const HOUR = 3600_000;
const iso = (t: number) => new Date(t).toISOString();

const facts = (over: Partial<SessionFacts> = {}): SessionFacts => ({
  turns: 1, lastTurnEnd: NOW - HOUR, commits: [], pushes: 0, prs: [], tests: null, files: 0, wroteAt: 0, didAt: NOW - HOUR, says: null, partial: false, ...over,
});
const row = (sessionId: string, over: object = {}) => ({
  sessionId, title: `title ${sessionId}`, account: 'home', projectPath: '/p', live: true, status: 'idle', lastActivity: iso(NOW - HOUR), sendTo: null, ...over,
});

/** Runs the command over made-up sources; `over` replaces some, `answers` what the other commands say. */
const run = async (argv: string[], over: Partial<NowCliDeps> = {}, answers: Record<string, unknown> = {}, said2: Record<string, string[]> = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const said: Record<string, unknown> = {
    'list --live': { sessions: [row('one'), row('two', { status: 'busy' })] },
    waiting: { items: [], warnings: [] },
    'list --codex': { sessions: [] },
    ...answers,
  };
  const code = await runNowCli(argv, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    now: () => NOW,
    ask: async (a) => {
      const key = a.slice(0, 2).join(' ');
      asked.push(key);
      if (said[key] instanceof Error) throw said[key];
      return { answer: said[key], warnings: said2[key] ?? [] };
    },
    promptTimes: () => ({ times: [NOW - 3 * HOUR], warnings: [] }),
    recent: () => ({ found: [], unread: [] }),
    ended: () => [],
    facts: () => facts(),
    pulls: async () => ({ prs: [], all: true, warnings: [] }),
    usage: () => ({ readings: [], warnings: [] }),
    machine: async () => ({ machine: { load: [1, 1, 1], cores: 8, swapUsedGB: null, memoryPressure: null, locks: [], holds: [] }, warnings: [] }),
    ...over,
  });
  return { code, out, err, asked, json: code === 0 && !argv.includes('--pretty') && !argv.includes('--help') ? JSON.parse(out[0]) : null };
};
const ids = (l: { sessionId: string }[]) => l.map((s) => s.sessionId);

describe('codev session now', () => {
  it('two processes of one session: the one that asks is the one to answer', async () => {
    const live = { sessions: [row('one', { sendTo: 'first' }), row('one', { sendTo: 'second' })] };
    const items = [{ kind: 'question', text: 'Which one?', since: iso(NOW - HOUR), session: row('one', { sendTo: 'second' }) }];
    const { json } = await run([], {}, { 'list --live': live, waiting: { items } });
    expect(json.sessions.waiting).toEqual([expect.objectContaining({ sessionId: 'one', sendTo: 'second' })]);
  });

  it('looks back to the last break unless told', async () => {
    expect((await run([])).json).toMatchObject({ since: iso(NOW - 3 * HOUR), sinceWhy: 'last-break' });
    expect((await run(['--since', '90m'])).json).toMatchObject({ since: iso(NOW - 1.5 * HOUR), sinceWhy: 'asked' });
    expect((await run(['--since=90m'])).json.since).toBe(iso(NOW - 1.5 * HOUR));
  });

  it('refuses what it does not understand, before it asks anybody', async () => {
    for (const bad of [['--since'], ['--since', 'soon'], ['--since', '8d'], ['--only', 'weather'], ['extra'], ['--perty']]) {
      const r = await run(bad);
      expect([r.code, r.out, r.asked]).toEqual([2, [], []]);
      expect(JSON.parse(r.err[0]).error).toMatch(/^now: /);
    }
  });

  it('asks only for the parts wanted: the network not at all with --no-network', async () => {
    let gh = 0;
    const pulls = async () => {
      gh++;
      return { prs: [], all: true, warnings: [] };
    };
    expect((await run(['--no-network'], { pulls })).json).toMatchObject({ prs: null, skipped: ['prs'] });
    expect(gh).toBe(0);
    const only = await run(['--only', 'prs'], { pulls });
    expect(only.json).toMatchObject({ prs: [], sessions: null, skipped: ['sessions', 'usage', 'machine'], warnings: [] });
    expect([gh, only.asked]).toEqual([1, []]);
  });

  describe('one source fails: null and a reason, and the rest is there', () => {
    const cases: [string, Partial<NowCliDeps>, Record<string, unknown>, string, string][] = [
      ['GitHub', { pulls: async () => ({ prs: null, all: false, warnings: ['pull requests: not logged in'] }) }, {}, 'prs', 'not logged in'],
      ['the sessions', {}, { 'list --live': new Error('ps failed') }, 'sessions', 'ps failed'],
    ];
    it.each(cases)('%s', async (_name, over, answers, part, reason) => {
      const { code, json } = await run([], over, answers);
      expect(code).toBe(0);
      expect(json[part]).toBeNull();
      expect(json.warnings).toEqual([expect.stringContaining(reason)]);
      expect(json[part === 'prs' ? 'sessions' : 'prs']).not.toBeNull();
    });
    it('who waits', async () => {
      const { json } = await run([], {}, { waiting: new Error('claude not found') });
      expect(json.sessions.waiting).toEqual([]);
      expect(json.warnings.join(' ')).toContain('claude not found');
      expect(json.warnings.join(' ')).toContain('could not be told');
    });
    it('who waits, but a Codex thread says so itself', async () => {
      const thread = row('thread', { account: 'default', codexHome: '/h', status: 'active', activeFlags: ['waitingOnApproval'] });
      const { json } = await run([], {}, { waiting: new Error('claude not found'), 'list --codex': { sessions: [thread] } });
      expect(json.sessions.waiting).toEqual([expect.objectContaining({ sessionId: 'thread', asks: expect.objectContaining({ text: 'waits for your approval' }) })]);
    });
    it('Codex', async () => {
      const { json } = await run([], {}, { 'list --codex': new Error('no daemon') });
      expect(ids(json.sessions.working)).toEqual(['two']);
      expect(json.warnings).toEqual([expect.stringContaining('Codex threads: no daemon')]);
    });
    it('a transcript', async () => {
      const recent = () => ({ found: [{ sessionId: 'one', account: 'home', file: '/t/one.jsonl' }], unread: [] as string[] });
      const { json } = await run([], { recent, facts: () => null });
      expect(json.sessions.idle[0]).toMatchObject({ sessionId: 'one', facts: null });
      expect(json.warnings).toEqual([expect.stringContaining('1 could not be read')]);
    });
  });

  describe('a source that answers and missed a part', () => {
    it('says so: what a command only warns of is not lost', async () => {
      const { json } = await run([], {}, {}, { 'list --codex': ['the threads of "work" could not be read'], waiting: ['waiting: one account did not answer'] });
      expect(json.warnings).toEqual(['waiting: one account did not answer', 'Codex threads: the threads of "work" could not be read']);
    });
    it('an unreadable history: the time may be wrong', async () => {
      const { json } = await run([], { promptTimes: () => ({ times: [], warnings: ['could not read the history of "home"'] }) });
      expect(json).toMatchObject({ sinceWhy: 'default', warnings: ['could not read the history of "home"'] });
    });
    it('transcripts that cannot be listed: null, not "nothing new"', async () => {
      const { json } = await run([], { recent: () => ({ found: [], unread: ['home'] }) });
      expect(json.sessions.idle[0].facts).toBeNull();
      expect(json.warnings).toEqual([expect.stringContaining('"home" could not be listed')]);
      // And of a session that could be looked at: nothing happened.
      expect((await run([])).json.sessions.idle[0].facts).toMatchObject({ turns: 0, commits: [] });
    });
    it('nobody writes usage readings: null with the reason, and one line for a person', async () => {
      const usage = () => ({ readings: null as null, warnings: [] as string[] });
      expect((await run([], { usage })).json).toMatchObject({ usage: null, warnings: [expect.stringMatching(/^usage: no reading/)] });
      expect((await run(['--pretty'], { usage })).out.filter((l) => /no reading/.test(l))).toHaveLength(1);
    });
  });

  it('keeps apart two accounts that have a session with one id', async () => {
    const items = [{ kind: 'prompt', text: 'Allow?', since: iso(NOW - HOUR), session: row('one', { account: 'office' }) }];
    const read: string[] = [];
    const recent = () => ({ found: ['home', 'office'].map((account) => ({ sessionId: 'one', account, file: `/${account}/one.jsonl` })), unread: [] as string[] });
    const { json } = await run([], { recent, facts: (f) => (read.push(f), facts()) }, { waiting: { items, warnings: [] } });
    expect(json.sessions.waiting).toMatchObject([{ sessionId: 'one', account: 'office' }]);
    expect(json.sessions.finished).toMatchObject([{ sessionId: 'one', account: 'home' }]);
    expect(read).toEqual(['/home/one.jsonl', '/office/one.jsonl']);
  });

  it('lists a session once, also one that waits without a process, and reads its transcript once', async () => {
    const read: string[] = [];
    const recent = () => ({ found: ['one', 'bg', 'gone'].map((sessionId) => ({ sessionId, account: 'home', file: `/t/${sessionId}.jsonl` })), unread: [] as string[] });
    const items = [
      { kind: 'question', text: 'Now?', since: iso(NOW - HOUR), session: row('one'), detail: { form: 'question', recap: true } },
      { kind: 'question', text: 'And here?', since: iso(NOW - HOUR), session: row('bg', { live: false, background: true }) },
    ];
    const { json } = await run([], {
      recent,
      ended: (l) => l.map((r) => ({ sessionId: r.sessionId, account: r.account, title: 'over', projectPath: '/p', lastActivity: NOW - HOUR })),
      facts: (f) => {
        read.push(f);
        return facts();
      },
    }, { waiting: { items, warnings: [] } });
    expect(ids(json.sessions.waiting).sort()).toEqual(['bg', 'one']);
    expect(json.sessions.waiting.map((s: { asks: { recap?: true } }) => s.asks.recap)).toEqual([true, undefined]);
    expect(ids(json.sessions.ended)).toEqual(['gone']);
    expect(read.sort()).toEqual(['/t/bg.jsonl', '/t/gone.jsonl', '/t/one.jsonl']);
    expect(json.warnings).toEqual([]);
  });

  it('takes Codex threads that run or did something since, and says which wait for approval', async () => {
    const codex = [
      row('c1', { status: 'active', activeFlags: ['waitingOnApproval'], codexHome: '/h/.codex' }),
      row('c2', { status: 'active', activeFlags: [] }),
      row('c3', { live: false, status: null }),
      row('c4', { live: false, status: null, lastActivity: iso(NOW - 30 * HOUR) }),
    ];
    const { json } = await run([], {}, { 'list --live': { sessions: [] }, 'list --codex': { sessions: codex } });
    expect(json.sessions.waiting).toMatchObject([{ sessionId: 'c1', agent: 'codex', codexHome: '/h/.codex', asks: { kind: 'prompt', text: 'waits for your approval' } }]);
    expect(ids(json.sessions.working)).toEqual(['c2']);
    expect(ids(json.sessions.ended)).toEqual(['c3']);
  });

  it('a Codex thread nobody could look at is neither running nor closed', async () => {
    const codex = [row('c5', { live: null, status: null })];
    const { json } = await run([], {}, { 'list --live': { sessions: [] }, 'list --codex': { sessions: codex } });
    expect(json.sessions.ended).toEqual([]);
    expect(json.sessions.finished).toMatchObject([{ sessionId: 'c5', live: null }]);
  });

  it('says when it saw only a part of a transcript', async () => {
    const recent = () => ({ found: [{ sessionId: 'one', account: 'home', file: '/t/one.jsonl' }], unread: [] as string[] });
    const { json } = await run([], { recent, facts: () => facts({ partial: true }) });
    expect(json.warnings).toEqual([expect.stringContaining('only the last part')]);
  });

  it('prints for a person with --pretty, and its help with --help', async () => {
    expect((await run(['--pretty'])).out[0]).toMatch(/^Since .* your last message before the last break/);
    const help = await run(['--help']);
    expect([help.code, help.asked]).toEqual([0, []]);
    expect(help.out[0]).toContain('--no-network');
    expect((await run(['--pretty', '--since', 'x'])).err[0]).toMatch(/^now: --since x/);
  });
});
