import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readTurnEnd, createEarlierTextsVisitor } from './turn-end';

// Record shapes follow real transcripts (Claude Code 2.1.356); values are invented.
const AT = '2026-12-22T10:00:00.000Z';
const user = (content: unknown, extra: object = {}) => ({
  type: 'user',
  isSidechain: false,
  timestamp: '2026-12-22T09:00:00.000Z',
  message: { role: 'user', content },
  ...extra,
});
const typed = (text: string) =>
  user(text, { turnOrigin: 'human', promptSource: 'typed' });
const said = (text: string, id = 'm1', extra: object = {}) => ({
  type: 'assistant',
  isSidechain: false,
  timestamp: AT,
  entrypoint: 'cli',
  message: {
    id,
    role: 'assistant',
    model: 'claude-x',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text }],
  },
  ...extra,
});
const called = (name: string, input: object) => ({
  type: 'assistant',
  isSidechain: false,
  timestamp: AT,
  entrypoint: 'cli',
  message: {
    id: 'm2',
    role: 'assistant',
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: 't1', name, input }],
  },
});

let dir: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-turn-'));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const recap = (content: string) => ({ type: 'system', subtype: 'away_summary', isSidechain: false, timestamp: AT, content });

const end = (...records: object[]) => {
  const file = path.join(dir, 't.jsonl');
  fs.writeFileSync(
    file,
    records.map((r) => JSON.stringify(r)).join('\n') + '\n',
  );
  return readTurnEnd(file);
};

describe('the recap after the last turn', () => {
  it('comes with the end, without Claude Code\'s hint; one from before the last turn does not', () => {
    const now = recap('Two files are converted. Next: you decide on the third. (turn off recaps in /config)');
    expect(end(typed('go'), said('Done.'), now)).toMatchObject({ kind: 'text', text: 'Done.', recap: 'Two files are converted. Next: you decide on the third.' });
    expect(end(recap('Old news.'), typed('go'), said('Done.'))).not.toHaveProperty('recap');
    // Two of them: the newer one.
    expect(end(said('Done.'), recap('First.'), recap('Second.'))?.recap).toBe('Second.');
    // A prompt after it: somebody was there.
    expect(end(said('Done.'), now, typed('thanks'))).toMatchObject({ kind: 'open' });
  });
});

describe('readTurnEnd', () => {
  it('the last message, all of it and nothing before it', () => {
    expect(
      end(
        typed('go'),
        said('looking', 'm0'),
        user([{ type: 'tool_result', tool_use_id: 't0' }]),
        said('part one'),
        said('part two'),
        {
          type: 'last-prompt',
          sessionId: 'x',
        },
      ),
    ).toEqual({
      kind: 'text',
      text: 'part one\n\npart two',
      at: Date.parse(AT),
      entrypoint: 'cli',
    });
  });

  it('a command typed after it, or a reminder, does not answer it', () => {
    for (const r of [
      user('<command-name>/effort</command-name>'),
      user('<local-command-stdout>Set effort to low</local-command-stdout>'),
      user('<bash-input>ls</bash-input>'),
      user('<system-reminder>date changed</system-reminder>', { isMeta: true }),
      user('<system-reminder>date changed</system-reminder>'),
    ]) {
      expect(end(said('keep it?'), r)?.kind).toBe('text');
    }
  });

  it('a prompt after it does: typed, from another session, or scheduled', () => {
    for (const r of [
      typed('yes'),
      user('hello from a session', {
        isMeta: true,
        turnOrigin: 'peer',
        promptSource: 'system',
      }),
      user('<command-message>loop</command-message>', {
        turnOrigin: 'scheduled',
      }),
      user('<command-message>review</command-message>', {
        turnOrigin: 'human',
      }),
      user('[Request interrupted by user]'),
      user('<system-reminder>date changed</system-reminder>\nyes'),
      user([{ type: 'image', source: {} }]),
      user('This session is being continued', { isCompactSummary: true }),
    ]) {
      expect(end(said('keep it?'), r)?.kind).toBe('open');
    }
  });

  it('says whether the model still had to go on: a prompt or a result without an answer', () => {
    const result = user([{ type: 'tool_result', tool_use_id: 't1' }]);
    const over = { type: 'system', subtype: 'turn_duration', durationMs: 5, isSidechain: false, timestamp: AT };
    expect(end(said('Done.'), typed('go on'))).toMatchObject({ kind: 'open', unanswered: true });
    expect(end(typed('go'), called('Bash', { command: 'ls' }), result)).toMatchObject({ kind: 'open', unanswered: true });
    for (const last of [
      [result, over], // a tool that ends the turn
      [result, user('[Request interrupted by user for tool use]')],
      [result, user('This session is being continued', { isCompactSummary: true })],
    ]) {
      expect(end(typed('go'), called('Bash', { command: 'ls' }), ...last)).toEqual(expect.not.objectContaining({ unanswered: true }));
    }
  });

  it('many unclosed reminders take no time to speak of', () => {
    const started = Date.now();
    expect(
      end(said('keep it?'), user('<system-reminder>'.repeat(60_000)))?.kind,
    ).toBe('open');
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 60_000);

  it('a tool call without a result, and with one', () => {
    const call = called('Bash', { command: 'ls' });
    expect(end(typed('go'), call)).toMatchObject({
      kind: 'tool',
      name: 'Bash',
      input: { command: 'ls' },
    });
    expect(
      end(typed('go'), call, user([{ type: 'tool_result', tool_use_id: 't1' }]))
        ?.kind,
    ).toBe('open');
  });

  it('calls made at once: the one without a result, whichever finished', () => {
    const call = (id: string, name: string, message = 'm3') => ({
      ...called(name, { id }),
      message: {
        id: message,
        role: 'assistant',
        content: [{ type: 'tool_use', id, name, input: { id } }],
      },
    });
    const result = (id: string) =>
      user([{ type: 'tool_result', tool_use_id: id }]);
    expect(
      end(typed('go'), call('a', 'Bash'), call('b', 'Read'), result('b')),
    ).toMatchObject({ kind: 'tool', name: 'Bash' });
    expect(
      end(
        typed('go'),
        call('a', 'Bash'),
        result('a'),
        call('b', 'Read'),
        result('b'),
      )?.kind,
    ).toBe('open');
    // One of an earlier message was cut off, not left waiting.
    expect(
      end(typed('go'), call('a', 'Bash', 'm2'), call('b', 'Read'), result('b'))
        ?.kind,
    ).toBe('open');
    expect(end(result('b'))?.kind).toBe('open');
  });

  it('an API error, told apart from a usage limit', () => {
    const failed = (error: string, text: string) =>
      said(text, 'e', {
        isApiErrorMessage: true,
        error,
        message: { model: '<synthetic>', content: [{ type: 'text', text }] },
      });
    expect(
      end(typed('go'), failed('rate_limit', 'limit reached')),
    ).toMatchObject({ kind: 'error', limit: true, text: 'limit reached' });
    expect(
      end(typed('go'), failed('authentication_failed', 'Please run /login')),
    ).toMatchObject({ kind: 'error', limit: false });
  });

  it("skips a subagent's records, thinking and Claude Code's own filler", () => {
    expect(
      end(
        said('keep it?'),
        said('sub', 's', { isSidechain: true }),
        said('', 'm9', {
          message: {
            id: 'm9',
            content: [{ type: 'thinking', thinking: 'hm' }],
          },
        }),
        said('No response requested.', 'f', {
          message: {
            model: '<synthetic>',
            content: [{ type: 'text', text: 'No response requested.' }],
          },
        }),
      ),
    ).toMatchObject({ kind: 'text', text: 'keep it?' });
  });

  it('null for no turn, no file, or one further back than it may read', () => {
    expect(end({ type: 'custom-title' })).toBeNull();
    expect(readTurnEnd(path.join(dir, 'none.jsonl'))).toBeNull();
    end(said('keep it?'), { type: 'progress', data: 'x'.repeat(5000) });
    expect(readTurnEnd(path.join(dir, 't.jsonl'), 1000, 500)).toBeNull();
  });
});

describe('createEarlierTextsVisitor', () => {
  const says = (id: string, text: string, stop = 'end_turn') => ({
    type: 'assistant', timestamp: '2026-12-22T10:00:00.000Z',
    message: { id, stop_reason: stop, content: [{ type: 'text', text }] },
  });
  const starts = (turnOrigin: string, kind?: string) => ({
    type: 'user', turnOrigin, ...(kind ? { origin: { kind } } : {}), message: { content: 'x' },
  });
  const run = (...records: object[]) => {
    const v = createEarlierTextsVisitor();
    for (const r of [...records].reverse()) if (v.visit(JSON.stringify(r))) break;
    return v.result().map((e) => e.text);
  };
  const task = starts('task_notification', 'task-notification');

  it('goes back over turns nobody started, to the last thing somebody wrote', () => {
    expect(run(says('0', 'before'), starts('human', 'human'), says('1', 'asked?'), task, says('2', 'ci'), starts('scheduled'), says('3', 'last'))).toEqual(['ci', 'asked?']);
    expect(run(says('1', 'asked?'), starts('human', 'human'), says('2', 'last'))).toEqual([]);
  });

  it('a message from another session may be the answer: it goes no further', () => {
    expect(run(says('1', 'asked?'), { ...starts('peer', 'peer'), isMeta: true }, says('2', 'last'))).toEqual([]);
    // However Claude Code files it.
    for (const peer of [
      { type: 'user', isMeta: true, origin: { kind: 'peer' }, message: { content: 'yes' } },
      { type: 'user', turnOrigin: 'peer', promptSource: 'system', message: { content: 'yes' } },
    ]) {
      expect(run(says('1', 'asked?'), peer, says('2', 'last'))).toEqual([]);
    }
  });

  it('since the user wrote: the last text too, and past other sessions, marking what came before them', () => {
    const v = createEarlierTextsVisitor(true);
    const peer = { type: 'user', isMeta: true, origin: { kind: 'peer' }, message: { content: 'done' } };
    const queued = { type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'peer' }, prompt: 'done' } };
    const human = starts('human', 'human');
    const records = [says('0', 'before'), human, says('1', 'first?'), peer, says('2', 'second?'), task, queued, says('3', 'last')];
    for (const r of [...records].reverse()) if (v.visit(JSON.stringify(r))) break;
    expect(v.result().map((e) => [e.text, !!e.peerSince])).toEqual([['last', false], ['second?', true], ['first?', true]]);
  });

  it('since the user wrote: a compaction in between is nobody writing', () => {
    const summary = { type: 'user', isCompactSummary: true, message: { content: 'so far' } };
    const human = starts('human', 'human');
    const read = (sinceUser: boolean) => {
      const v = createEarlierTextsVisitor(sinceUser);
      for (const r of [says('0', 'before'), human, says('1', 'asked?'), summary, says('2', 'last')].reverse()) if (v.visit(JSON.stringify(r))) break;
      return v.result().map((e) => e.text);
    };
    expect(read(true)).toEqual(['last', 'asked?']);
    expect(read(false)).toEqual([]);
  });

  it('neither does it past what the person typed while a turn ran', () => {
    const typed = { type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'human' }, prompt: 'yes' } };
    const note = { type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'task-notification' }, prompt: 'done' } };
    expect(run(says('1', 'asked?'), task, typed, says('2', 'last'))).toEqual([]);
    expect(run(says('1', 'asked?'), task, note, says('2', 'last'))).toEqual(['asked?']);
  });

  it('nor past a question tool the person answered in between', () => {
    const ask = (name: string) => ({ type: 'assistant', message: { id: 'q', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name }] } });
    const result = (is_error?: boolean) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error }] } });
    expect(run(says('1', 'asked?'), task, ask('AskUserQuestion'), result(), says('2', 'last'))).toEqual([]);
    expect(run(says('1', 'asked?'), task, ask('AskUserQuestion'), result(true), says('2', 'last'))).toEqual(['asked?']);
    expect(run(says('1', 'asked?'), task, ask('Bash'), result(), says('2', 'last'))).toEqual(['asked?']);
  });

  it('knows a notification that names no origin, and stops at a compaction', () => {
    const bare = { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: 'x' } };
    const system = { type: 'user', isMeta: true, promptSource: 'system', message: { content: 'x' } };
    expect(run(says('1', 'asked?'), system, bare, says('2', 'last'))).toEqual(['asked?']);
    expect(run(says('1', 'asked?'), { type: 'user', isCompactSummary: true, message: { content: 'sum' } }, says('2', 'last'))).toEqual([]);
  });

  it('takes closing texts only, whole, and not of a sub-agent', () => {
    expect(
      run(says('1', 'part one'), says('1', 'part two?'), { ...says('s', 'side?'), isSidechain: true }, task, says('2', 'step?', 'tool_use'), says('3', 'last')),
    ).toEqual(['part one\n\npart two?']);
  });
});
