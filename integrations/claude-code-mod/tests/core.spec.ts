// Vitest (run from the repo: `yarn test`). Named *.spec.ts, not *.test.ts,
// so `claude plugin test` — which runs a mod's *.test.ts files with its own
// kit — does not try to run it.
import { describe, expect, it } from 'vitest';

import {
  appCli,
  appFromAccountsSh,
  buildAskPrompt,
  cliShell,
  decideAsk,
  formatWaiting,
  formatLedger,
  newLedger,
  tickLedger,
  lastAssistant,
  parseAsk,
  parseShow,
  bucketOf,
  formatBand,
  formatList,
  formatReference,
  formatSearch,
  formatSelf,
  nextDelay,
  parseArgs,
  parseHookStatus,
  parseSessionList,
  summarize,
} from '../hooks/core';
import type { LiveSession, ShownSession } from '../hooks/core';

const SELF = '00000000-0000-4000-8000-000000000000';
const row = (id: string, title: string, status: string | null, lastActivity = '2026-01-01T00:00:00.000Z'): LiveSession => ({
  sessionId: id,
  title,
  account: 'main',
  status,
  lastActivity,
});
const id = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

describe('parseSessionList', () => {
  it('reads the rows of `codev session list --live`, skipping rows with no id', () => {
    const text = JSON.stringify({
      total: 3,
      sessions: [
        { sessionId: id(1), title: 'alpha', account: 'main', status: 'busy', lastActivity: '2026-01-01T00:00:00Z', live: true },
        { title: 'no id' },
        { sessionId: id(2), title: null, account: 'ff', status: null, lastActivity: null },
      ],
    });
    expect(parseSessionList(text)).toEqual([
      { sessionId: id(1), title: 'alpha', account: 'main', status: 'busy', lastActivity: '2026-01-01T00:00:00Z' },
      { sessionId: id(2), title: '', account: 'ff', status: null, lastActivity: null },
    ]);
  });

  it('tells "not the CLI shape" (null) from "no sessions" ([])', () => {
    expect(parseSessionList('not json')).toBeNull();
    expect(parseSessionList('{"error":"x"}')).toBeNull();
    expect(parseSessionList('{"total":0,"sessions":[]}')).toEqual([]);
  });
});

describe('hook status and buckets', () => {
  it('parses a CodeV hook status file, null when unreadable', () => {
    expect(parseHookStatus('{"status":"needs-attention","timestamp":1,"agent":"a"}')).toBe('needs-attention');
    expect(parseHookStatus('{')).toBeNull();
  });

  it('a needs-attention hook status wins over busy/idle; busy is working; the rest idle', () => {
    expect(bucketOf(row(id(1), 'a', 'idle'), 'needs-attention')).toBe('waiting');
    expect(bucketOf(row(id(1), 'a', 'busy'), 'needs-attention')).toBe('waiting');
    expect(bucketOf(row(id(1), 'a', 'waiting'), null)).toBe('waiting');
    expect(bucketOf(row(id(1), 'a', 'busy'), 'working')).toBe('working');
    expect(bucketOf(row(id(1), 'a', 'idle'), 'working')).toBe('idle');
    expect(bucketOf(row(id(1), 'a', 'shell'), null)).toBe('idle');
    expect(bucketOf(row(id(1), 'a', null), null)).toBe('idle');
  });
});

describe('summarize + formatBand', () => {
  const sessions = [
    row(SELF, 'this one', 'busy'),
    row(id(1), 'Zeta review', 'idle'),
    row(id(2), 'Alpha build', 'idle'),
    row(id(3), '', 'busy'),
    row(id(4), 'quiet', 'idle'),
  ];
  const hooks: Record<string, string> = { [id(1)]: 'needs-attention', [id(2)]: 'needs-attention', [SELF]: 'needs-attention' };

  it('leaves this session out of the counts and names the waiting ones, sorted', () => {
    const s = summarize(sessions, (sid) => hooks[sid] ?? null, SELF);
    expect(s.self?.title).toBe('this one');
    expect(s.waiting).toEqual(['Alpha build', 'Zeta review']);
    expect(s.working).toBe(1);
    expect(s.idle).toBe(1);
    expect(formatBand(s)).toBe('CodeV · 2 waiting: Alpha build, Zeta review → /codev waiting · 1 working · 1 idle');
  });

  it('caps the names and counts the rest; clips a long title', () => {
    const s = { waiting: ['a', 'b', 'c', 'd', 'e'], working: 0, idle: 0, self: null };
    expect(formatBand(s, 3)).toBe('CodeV · 5 waiting: a, b, c, +2 → /codev waiting · 0 working · 0 idle');
    const long = { waiting: ['x'.repeat(40)], working: 0, idle: 0, self: null };
    expect(formatBand(long, 3, 10)).toBe(`CodeV · 1 waiting: ${'x'.repeat(9)}… → /codev waiting · 0 working · 0 idle`);
  });

  it('an untitled waiting session is named by its short id', () => {
    const s = summarize([row(id(7), '  ', 'idle')], () => 'needs-attention', null);
    expect(s.waiting).toEqual([id(7).slice(0, 8)]);
  });

  it('with nothing waiting, says so', () => {
    const s = summarize([row(id(1), 'a', 'idle')], () => null, null);
    expect(formatBand(s)).toBe('CodeV · 0 waiting · 0 working · 1 idle');
  });
});

describe('identity', () => {
  it('status line shows title and short id; untitled shows the id alone', () => {
    expect(formatSelf({ sessionId: SELF, title: 'my work' })).toBe('my work · 00000000');
    expect(formatSelf({ sessionId: SELF, title: '' })).toBe('00000000');
    expect(formatSelf(null)).toBeUndefined();
  });

  it('copy reference matches CodeV\'s "title (full id)" form', () => {
    expect(formatReference({ sessionId: SELF, title: 'my work' })).toBe(`my work (${SELF})`);
    expect(formatReference({ sessionId: SELF, title: '' })).toBe(SELF);
  });
});

describe('/codev output', () => {
  const now = Date.parse('2026-01-01T02:00:00.000Z');
  it('groups waiting → working → idle, marks this session, caps idle', () => {
    const sessions = [
      row(id(1), 'w1', 'idle', '2026-01-01T01:55:00.000Z'),
      row(SELF, 'me', 'busy', '2026-01-01T02:00:00.000Z'),
      row(id(2), 'i1', 'idle', '2026-01-01T00:00:00.000Z'),
      row(id(3), 'i2', 'idle', '2026-01-01T01:00:00.000Z'),
    ];
    const out = formatList(sessions, (sid) => (sid === id(1) ? 'needs-attention' : null), SELF, now, 1);
    expect(out.split('\n')).toEqual([
      'waiting (1)',
      `  w1  ${id(1).slice(0, 8)} main 5m`,
      'working (1)',
      '  me  00000000 main 0m (this session)',
      'idle (2)',
      `  i2  ${id(3).slice(0, 8)} main 1h`,
      '  … 1 more',
    ]);
  });

  it('search hits and the empty / bad cases', () => {
    expect(formatSearch('x', [row(id(1), 'hit', null)])).toBe(`hit  ${id(1).slice(0, 8)} main`);
    expect(formatSearch('x', [])).toBe('No session mentions "x".');
    expect(formatSearch('x', null)).toMatch(/unexpected/);
  });

  it('parses the sub-commands', () => {
    expect(parseArgs('')).toEqual({ cmd: 'list' });
    expect(parseArgs(' list ')).toEqual({ cmd: 'list' });
    expect(parseArgs('find  two words ')).toEqual({ cmd: 'find', query: 'two words' });
    expect(parseArgs('find')).toEqual({ cmd: 'help' });
    expect(parseArgs('copy')).toEqual({ cmd: 'copy' });
    expect(parseArgs('nope')).toEqual({ cmd: 'help' });
  });
});

describe('CLI resolution and polling', () => {
  it('takes the app accounts.sh runs, expanding $HOME', () => {
    const sh =
      '    session)\n      ELECTRON_RUN_AS_NODE=1 "$HOME/dev/out/CodeV.app/Contents/MacOS/CodeV" "$HOME/dev/out/CodeV.app/Contents/Resources/cli/codev-session.js" "$@"\n';
    expect(appFromAccountsSh(sh, '/Users/u')).toBe('/Users/u/dev/out/CodeV.app');
    const abs = '"/Applications/CodeV.app/Contents/Resources/cli/codev-session.js"';
    expect(appFromAccountsSh(abs, '/Users/u')).toBe('/Applications/CodeV.app');
    expect(appFromAccountsSh('# no codev here', '/Users/u')).toBeNull();
    expect(appCli('/A/CodeV.app')).toEqual({
      argv: ['/A/CodeV.app/Contents/MacOS/CodeV', '/A/CodeV.app/Contents/Resources/cli/codev-session.js'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
  });

  it('backs off while nothing changes and snaps back on a change', () => {
    let d = 15_000;
    const seen: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      d = nextDelay(d, false);
      seen.push(d);
    }
    expect(seen).toEqual([30_000, 60_000, 120_000, 120_000, 120_000]);
    expect(nextDelay(120_000, true)).toBe(15_000);
  });
});

const shown = (over: Partial<ShownSession> = {}): ShownSession => ({
  ...row(id(1), 'worker', 'idle'),
  live: true,
  sendTo: 'uds:/tmp/x.sock',
  oneTurnCommand: null,
  reference: `worker (${id(1)})`,
  ...over,
});

describe('/codev ask', () => {
  it('parses a quoted or one-word target and the rest as the question', () => {
    expect(parseAsk(' "release notes" is it done? ')).toEqual({ target: 'release notes', question: 'is it done?' });
    expect(parseAsk("1a2b3c4d 'what is 2+2?'")).toEqual({ target: '1a2b3c4d', question: 'what is 2+2?' });
    expect(parseAsk('worker')).toBeNull();
  });

  it('reads `show` rows with live, sendTo and oneTurnCommand', () => {
    const text = JSON.stringify({ sessions: [{ sessionId: id(1), title: 'w', account: 'main', status: 'idle', live: true, sendTo: 'uds:/s', oneTurnCommand: null }] });
    expect(parseShow(text)?.[0]).toMatchObject({ live: true, sendTo: 'uds:/s', oneTurnCommand: null, reference: `w (${id(1)})` });
  });

  it('never asks a waiting session, this session, or an ambiguous / missing target', () => {
    const none = () => null;
    expect(decideAsk([shown()], () => 'needs-attention', SELF).kind).toBe('refuse');
    expect(decideAsk([shown({ status: 'waiting' })], none, SELF).kind).toBe('refuse');
    expect(decideAsk([shown({ sessionId: SELF })], none, SELF).kind).toBe('refuse');
    expect(decideAsk([], none, SELF).kind).toBe('refuse');
    expect(decideAsk([shown(), shown({ sessionId: id(2) })], none, SELF).kind).toBe('refuse');
    expect(decideAsk([shown({ sendTo: null })], none, SELF).kind).toBe('refuse');
    const ok = decideAsk([shown()], none, SELF);
    expect(ok.kind).toBe('ask');
  });

  it('a stopped session gets its one-turn command shown, nothing run', () => {
    const d = decideAsk([shown({ live: false, oneTurnCommand: "cd '/p' && claude -p --resume x" })], () => null, SELF);
    expect(d.kind).toBe('not-running');
    expect(d.kind !== 'ask' && d.text).toContain("cd '/p' && claude -p --resume x");
  });

  it('the prompt names the address, the question and the safety stop, and does not start with /', () => {
    const p = buildAskPrompt(shown(), 'what is 2+2?', 'codev', '/h/.claude/codev-status/x.json', 'me (id)');
    expect(p.startsWith('/')).toBe(false);
    expect(p).toContain('to "uds:/tmp/x.sock", notify_when_idle: true');
    expect(p).toContain('what is 2+2?');
    expect(p).toContain('needs-attention');
    expect(p).toContain(`codev session view ${id(1)} --last 2`);
  });

  it('quotes the CLI for a shell', () => {
    expect(cliShell({ argv: ['/A B/CodeV', '/x.js'], env: { ELECTRON_RUN_AS_NODE: '1' } })).toBe("ELECTRON_RUN_AS_NODE=1 '/A B/CodeV' /x.js");
  });
});

describe('/codev waiting', () => {
  it('one block per waiting session: name, last reply on one line, reference', () => {
    const now = Date.parse('2026-01-01T00:10:00.000Z');
    const out = formatWaiting([{ session: row(id(1), 'w', 'idle', '2026-01-01T00:00:00.000Z'), lastReply: 'Shall I\n  push?' }], now);
    expect(out.split('\n')).toEqual(['waiting for you (1)', `  w  ${id(1).slice(0, 8)} main 10m`, '    ◀ Shall I push?', `    ref: w (${id(1)})`]);
    expect(formatWaiting([], now)).toBe('Nothing is waiting for you.');
  });

  it('takes the last assistant message from `view` JSON', () => {
    const text = JSON.stringify({ messages: [{ role: 'assistant', text: 'a' }, { role: 'user', text: 'u' }, { role: 'assistant', text: 'b' }, { role: 'user', text: 'u2' }] });
    expect(lastAssistant(text)).toBe('b');
    expect(lastAssistant('nope')).toBeNull();
  });
});

describe('watch-only orchestrator ledger', () => {
  const t0 = '2026-01-01T00:00:00.000Z';
  const t1 = '2026-01-01T00:01:00.000Z';
  const t2 = '2026-01-01T00:02:00.000Z';

  it('parses orchestrate, status and stop', () => {
    expect(parseArgs('orchestrate "ship the fix"')).toEqual({ cmd: 'orchestrate', goal: 'ship the fix' });
    expect(parseArgs('orchestrate')).toEqual({ cmd: 'orchestrate-status' });
    expect(parseArgs('orchestrate stop')).toEqual({ cmd: 'orchestrate-stop' });
  });

  it('records every other session, escalates once per wait, and logs changes', () => {
    let l = newLedger('ship the fix', SELF, t0);
    expect(l.runId).toBe('2026-01-01T00-00-00-000Z-ship-the-fix');
    expect(l.mode).toBe('watch-only');
    const fleet = [row(SELF, 'me', 'busy'), row(id(1), 'w', 'idle'), row(id(2), 'b', 'busy')];
    const waitOn = (ids: string[]) => (sid: string) => (ids.includes(sid) ? 'needs-attention' : null);

    let r = tickLedger(l, fleet, waitOn([id(1)]), SELF, t1);
    expect(Object.keys(r.ledger.sessions).sort()).toEqual([id(1), id(2)]);
    expect(r.newlyWaiting).toEqual(['w']);
    expect(r.ledger.escalations).toHaveLength(1);
    l = r.ledger;

    // Still waiting: no second escalation; `since` keeps the first time.
    r = tickLedger(l, fleet, waitOn([id(1)]), SELF, t2);
    expect(r.newlyWaiting).toEqual([]);
    expect(r.ledger.escalations).toHaveLength(1);
    expect(r.ledger.sessions[id(1)]?.since).toBe(t1);
    expect(r.ledger.ticks).toBe(2);

    // Answered and one session gone: a change line and a stopped line.
    r = tickLedger(r.ledger, [row(id(1), 'w', 'busy')], () => null, SELF, t2);
    const texts = r.ledger.events.map((e) => e.text);
    expect(texts).toContain('w: waiting → working');
    expect(texts).toContain('b: stopped running');
    expect(formatLedger(r.ledger, 'x.json')).toContain('nothing needs you');
  });
});
