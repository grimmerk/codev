import { describe, expect, it } from 'vitest';

import { addWorkEvent, emptyLog, forgetBefore, handedOver, mayHoldWork, workEvents, workItems, WorkLog } from './session-work';

// The shapes are those of real transcripts (Claude Code 2.1.35x), the words are made up.
const SESSION = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const T0 = Date.parse('2027-01-02T01:00:00.000Z');
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const ms = (min: number) => T0 + min * 60_000;
const out = (id: string, session = SESSION) => `/private/tmp/claude-501/-Users-me-api/${session}/tasks/${id}.output`;

const result = (min: number, use: string, toolUseResult: unknown, isError?: true) => ({
  type: 'user',
  timestamp: iso(min),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: 'ok', ...(isError ? { is_error: true } : {}) }] },
  toolUseResult,
});
const agent = (min: number, id: string, description: string, session?: string) =>
  result(min, `use-${id}`, { isAsync: true, status: 'async_launched', agentId: id, description, outputFile: out(id, session) });
const bash = (min: number, use: string, input: object) => ({
  type: 'assistant',
  timestamp: iso(min),
  message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: use, name: 'Bash', input }] },
});
const command = (min: number, id: string, session?: string) => result(min, `use-${id}`, { stdout: '', stderr: '', backgroundTaskId: id, backgroundOutputPath: out(id, session) });
const again = (min: number, id: string, use: string) => result(min, use, { success: true, message: `Resuming agent ${id}`, resumedAgentId: id });
const notice = (id: string, status: string, summary: string, use = `use-${id}`, tookMs = 1) =>
  `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>${use}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n<result>It said <status>failed</status></result>\n<usage><duration_ms>${tookMs}</duration_ms></usage>\n</task-notification>`;
/** The same notice, as it comes in while the session is busy, and as the session reads it later: in its turn, or as the start of one. */
const queued = (min: number, text: string) => ({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(min), content: text });
const read = (min: number, text: string, cameAt = min) => ({
  type: 'attachment',
  timestamp: iso(min),
  attachment: { type: 'queued_command', commandMode: 'task-notification', origin: { kind: 'task-notification' }, prompt: text, timestamp: iso(cameAt) },
});
const starts = (min: number, text: string) => ({ type: 'user', timestamp: iso(min), origin: { kind: 'task-notification' }, message: { role: 'user', content: text } });
const reply = (min: number, text: string, stop_reason = 'end_turn') => ({
  type: 'assistant',
  timestamp: iso(min),
  message: { role: 'assistant', stop_reason, content: [{ type: 'text', text }] },
});

const logOf = (...records: unknown[]): WorkLog => {
  const log = emptyLog();
  for (const r of records) for (const e of workEvents(r)) addWorkEvent(log, e);
  return log;
};
const shown = (log: WorkLog, aliveSince: number | null = ms(-60)) => workItems(log, SESSION, aliveSince).map((t) => [t.id, t.state, t.what, t.why]);

describe('the work of a session', () => {
  it('runs from its start to its notice, which counts once', () => {
    const done = notice('a1', 'completed', 'Agent "Read the docs" finished');
    expect(shown(logOf(agent(0, 'a1', 'Read the docs')))).toEqual([['a1', 'running', 'Read the docs', '']]);
    const log = logOf(agent(0, 'a1', 'Read the docs'), queued(5, done), read(9, done));
    expect(workItems(log, SESSION, ms(-60))[0]).toMatchObject({ kind: 'agent', state: 'finished', startedAt: ms(0), endedAt: ms(5) });
  });

  it('names a command by the description of its call, also when it went to the background by itself', () => {
    const log = logOf(bash(0, 'use-b1', { command: 'yarn test', description: 'Run the api tests' }), command(2, 'b1'), bash(3, 'use-b2', { command: 'yarn build\nyarn lint' }), command(4, 'b2'));
    expect(shown(log)).toEqual([
      ['b1', 'running', 'Run the api tests', ''],
      ['b2', 'running', 'yarn build yarn lint', ''],
    ]);
  });

  it('says why something failed or who stopped it', () => {
    const log = logOf(
      command(0, 'b1'),
      queued(1, notice('b1', 'failed', 'Background command "Run the &quot;api&quot; tests" failed with exit code 3')),
      agent(0, 'a1', 'Draw the map'),
      queued(2, notice('a1', 'failed', 'Agent "Draw the map" failed: Agent terminated early due to an API error: Out of credit')),
      agent(0, 'a2', 'Sort the list'),
      queued(3, notice('a2', 'killed', 'Agent "Sort the list" was stopped by Claude')),
      command(0, 'b2'),
      queued(4, notice('b2', 'killed', 'Background command "Count" was stopped because the system is running low on memory')),
    );
    expect(shown(log)).toEqual([
      ['b2', 'stopped', 'Count', 'memory was low'],
      ['a2', 'stopped', 'Sort the list', 'by Claude'],
      ['a1', 'failed', 'Draw the map', 'Out of credit'],
      ['b1', 'failed', 'Run the "api" tests', 'exit code 3'],
    ]);
  });

  it('takes the words of a description for no reason', () => {
    const log = logOf(command(0, 'b1'), queued(1, notice('b1', 'completed', 'Background command "See why x" failed with exit code 1" completed (exit code 0)')));
    expect(shown(log)).toEqual([['b1', 'finished', 'See why x" failed with exit code 1', '']]);
  });

  it('ends a command at the call that stopped it: no notice comes', () => {
    const stop = (min: number, error?: true) => result(min, 's', { message: 'Successfully stopped task: b1', task_id: 'b1', task_type: 'local_bash', command: 'sleep 9' }, error);
    expect(shown(logOf(command(0, 'b1'), stop(3)))).toEqual([['b1', 'stopped', 'sleep 9', 'by Claude']]);
    expect(shown(logOf(command(0, 'b1'), stop(3, true)))).toEqual([['b1', 'running', '', '']]);
  });

  it('keeps when it was stopped, whatever its notice says later', () => {
    const log = logOf(agent(0, 'a1', 'x'), result(3, 's', { task_id: 'a1', task_type: 'local_agent' }), read(8, notice('a1', 'killed', 'Agent "x" was stopped by Claude')));
    expect(workItems(log, SESSION, ms(-60))[0].endedAt).toBe(ms(3));
  });

  it('does not call an agent finished that waits for its own work', () => {
    const waits = notice('a1', 'completed', 'Agent "Build it" is waiting on its own background work');
    expect(shown(logOf(agent(0, 'a1', 'Build it'), queued(5, waits)))).toEqual([['a1', 'waiting', 'Build it', '']]);
    expect(shown(logOf(agent(0, 'a1', 'Build it'), queued(5, waits), queued(9, notice('a1', 'completed', 'Agent "Build it" finished'))))).toEqual([['a1', 'finished', 'Build it', '']]);
  });

  it('takes the newest word of an agent that waits twice, and no old one that is read after the end', () => {
    const waits = (tookMs: number) => notice('a1', 'completed', 'Agent "Build it" is waiting on its own background work', undefined, tookMs);
    const twice = logOf(agent(0, 'a1', 'Build it'), queued(5, waits(5)), read(6, waits(5), 5), queued(30, waits(30)));
    expect(workItems(twice, SESSION, ms(-60))[0]).toMatchObject({ state: 'waiting', endedAt: ms(30) });
    const done = notice('a1', 'completed', 'Agent "Build it" finished');
    for (const late of [read(60, waits(5), 5), starts(60, waits(5))]) {
      const log = logOf(agent(0, 'a1', 'Build it'), queued(5, waits(5)), queued(9, done), late);
      expect(workItems(log, SESSION, ms(-60))[0]).toMatchObject({ state: 'finished', endedAt: ms(9) });
    }
    // Also when it stood in no queue: its time says that it is old.
    const unseen = logOf(agent(0, 'a1', 'Build it'), queued(9, done), read(60, waits(5), 5));
    expect(shown(unseen)).toEqual([['a1', 'finished', 'Build it', '']]);
  });

  it('runs again after a message to it, and an old notice that is read only then does not end it', () => {
    const first = notice('a1', 'completed', 'Agent "Fix it" finished');
    const log = logOf(agent(0, 'a1', 'Fix it'), queued(5, first), again(6, 'a1', 'use-again'));
    expect(workItems(log, SESSION, ms(-60))[0]).toMatchObject({ state: 'running', startedAt: ms(6), endedAt: null });
    // By the call it names, though its time looks newer and it stood in no queue.
    const late = logOf(agent(0, 'a1', 'Fix it'), again(6, 'a1', 'use-again'), read(7, first));
    expect(shown(late)).toEqual([['a1', 'running', 'Fix it', '']]);
    // By its time, when it names no call that is known.
    const byTime = logOf(agent(0, 'a1', 'Fix it'), again(6, 'a1', 'use-again'), read(7, notice('a1', 'completed', 'Agent "Fix it" finished', 'nobody'), 5));
    expect(shown(byTime)).toEqual([['a1', 'running', 'Fix it', '']]);
    const done = logOf(agent(0, 'a1', 'Fix it'), again(6, 'a1', 'use-again'), read(9, notice('a1', 'completed', 'Agent "Fix it" finished', 'use-again')));
    expect(shown(done)).toEqual([['a1', 'finished', 'Fix it', '']]);
  });

  it('leaves out what another session started, unless its end is here too', () => {
    const copied = logOf(agent(0, 'a1', 'Of the other', OTHER), command(0, 'b1', OTHER), read(4, notice('b1', 'completed', 'Background command "x" completed (exit code 0)')));
    expect(shown(copied).map(([id]) => id)).toEqual(['b1']);
  });

  it('does not say "running" of what was started by a process that is gone', () => {
    const log = logOf(agent(0, 'a1', 'Old'), agent(30, 'a2', 'New'));
    expect(shown(log, ms(20))).toEqual([
      ['a2', 'running', 'New', ''],
      ['a1', 'unknown', 'Old', ''],
    ]);
    expect(shown(log, null).map(([, state]) => state)).toEqual(['unknown', 'unknown']);
  });

  it('reads one notice for several commands', () => {
    const text = `<task-notification>\n<task-id>b1</task-id>\n<status>stopped</status>\n<summary>2 background shell command tasks didn't finish before the previous session ended. Task ids: b1, b2.</summary>\n</task-notification>`;
    const log = logOf(command(0, 'b1'), command(0, 'b2'), { type: 'user', timestamp: iso(3), origin: { kind: 'task-notification' }, message: { content: text } });
    expect(shown(log).sort()).toEqual([
      ['b1', 'stopped', '', 'the session ended first'],
      ['b2', 'stopped', '', 'the session ended first'],
    ]);
  });

  it('knows an end whose start was not read, by the words of the notice', () => {
    const log = logOf(read(3, notice('a9', 'completed', 'Agent "Count &lt;b&gt; tags" finished')));
    expect(workItems(log, SESSION, ms(0))[0]).toMatchObject({ id: 'a9', kind: 'agent', what: 'Count <b> tags', state: 'finished', startedAt: null, endedAt: ms(3) });
  });

  it('leaves out the commands of its agents, whose notices pass by unread, and watchers', () => {
    const log = logOf(queued(3, notice('b7', 'completed', 'Background command "Of an agent" completed (exit code 0)')), read(4, notice('b8', 'completed', 'Monitor "The log" stream ended')));
    expect(shown(log)).toEqual([]);
  });

  it('takes neither an event of a watcher nor the words of the person for an end', () => {
    const event = '<task-notification>\n<task-id>b1</task-id>\n<summary>Monitor event: "log"</summary>\n</task-notification>';
    const typed = notice('b1', 'completed', 'Background command "x" completed (exit code 0)');
    const log = logOf(command(0, 'b1'), queued(1, event), { type: 'user', timestamp: iso(2), origin: { kind: 'human' }, message: { content: typed } }, queued(3, `see: ${typed}`));
    expect(shown(log)).toEqual([['b1', 'running', '', '']]);
  });

  it('puts what runs first, the longest on top, then the newest end', () => {
    const end = (min: number, id: string) => queued(min, notice(id, 'completed', `Agent "${id}" finished`));
    const log = logOf(agent(0, 'a1', '1'), agent(1, 'a2', '2'), agent(2, 'a3', '3'), agent(3, 'a4', '4'), end(5, 'a3'), end(7, 'a1'));
    expect(shown(log).map(([id]) => id)).toEqual(['a2', 'a4', 'a1', 'a3']);
  });

  it('forgets what ended before the day, and never what still runs', () => {
    const log = logOf(agent(0, 'a1', 'old end'), queued(1, notice('a1', 'completed', 'Agent "old end" finished')), agent(0, 'a2', 'long run'), reply(1, 'See `/tmp/x/a.md`'), reply(9, 'See `/tmp/x/b.md`'));
    forgetBefore(log, ms(5));
    expect([...log.tasks.keys()]).toEqual(['a2']);
    expect(handedOver(log).map((n) => n.target)).toEqual(['/tmp/x/b.md']);
  });

  it('is found by a cheap look at the raw line', () => {
    const raw = (r: unknown) => mayHoldWork(Buffer.from(JSON.stringify(r)));
    for (const r of [agent(0, 'a1', 'x'), command(0, 'b1'), again(0, 'a1', 'u'), queued(0, notice('a1', 'completed', 'x')), bash(0, 'u', { command: 'ls' }), reply(0, 'hi'), result(0, 's', { task_id: 'b1', task_type: 'local_bash' })]) expect(raw(r)).toBe(true);
    expect(raw({ type: 'user', message: { content: 'hello' } })).toBe(false);
    expect(raw(result(0, 'r', { stdout: 'a long output' }))).toBe(false);
  });
});

describe('what it handed over', () => {
  it('is what its replies name, not what it says on the way', () => {
    const log = logOf(reply(1, 'I write to `/tmp/x/draft.md` first', 'tool_use'), reply(2, 'Done: `/tmp/x/map.png`'));
    expect(handedOver(log).map((n) => n.target)).toEqual(['/tmp/x/map.png']);
  });

  it('has the newest reply first, each in its own order, and a thing once', () => {
    const log = logOf(reply(1, 'The map: `/tmp/x/map.png`'), reply(2, 'Two films: `/tmp/x/1.mp4`, `/tmp/x/2.mp4`'), reply(3, '`/tmp/x/map.png` is still there'));
    expect(handedOver(log).map((n) => [n.target, n.at])).toEqual([
      ['/tmp/x/map.png', ms(3)],
      ['/tmp/x/1.mp4', ms(2)],
      ['/tmp/x/2.mp4', ms(2)],
    ]);
  });

  it('has a pull request only when this session made it', () => {
    const mine = 'https://github.com/acme/api/pull/12';
    const made = result(1, 'g', { stdout: mine, gitOperation: { pr: { number: 12, url: mine, action: 'created' } } });
    const merged = result(1, 'g', { stdout: '', gitOperation: { pr: { number: 7, url: 'https://github.com/acme/api/pull/7', action: 'commented' } } });
    const log = logOf(made, merged, reply(2, 'Opened [#12](https://github.com/acme/api/pull/12/files), and [#7](https://github.com/acme/api/pull/7) is in'));
    expect(handedOver(log).map((n) => n.target)).toEqual([mine]);
  });
});
