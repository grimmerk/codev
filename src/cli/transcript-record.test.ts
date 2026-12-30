import { describe, expect, it } from 'vitest';

import { messageFromRecord } from './session-transcript';
import { chosenOptions, mayHavePieces, NO_TURN, piecesOfRecord, TurnClock, turnClock } from './transcript-record';

// Record shapes copied from real transcripts, the words made up.
const user = (content: unknown, extra: Record<string, unknown> = {}) => ({
  isSidechain: false,
  message: { role: 'user', content },
  type: 'user',
  timestamp: '2026-12-01T00:00:00.000Z',
  ...extra,
});
const assistant = (content: unknown[], extra: Record<string, unknown> = {}) => ({
  isSidechain: false,
  message: { type: 'message', role: 'assistant', content },
  type: 'assistant',
  timestamp: '2026-12-01T00:00:00.000Z',
  ...extra,
});
const queued = (attachment: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  isSidechain: false,
  attachment: { type: 'queued_command', commandMode: 'prompt', ...attachment },
  type: 'attachment',
  timestamp: '2026-12-01T00:00:00.000Z',
  ...extra,
});
const thinking = (text: string, extra: Record<string, unknown> = {}) =>
  assistant([{ type: 'thinking', thinking: text, signature: 'x' }], extra);

describe('progress messages and thinking', () => {
  it('shows the text of a progress update', () => {
    expect(piecesOfRecord(thinking('reading the config', { thinkingDisplay: 'updates' }))).toEqual([
      { type: 'said', role: 'assistant', text: 'reading the config', interim: true },
    ]);
    // `codev session view` prints what was said, not the progress.
    expect(messageFromRecord(thinking('reading the config', { thinkingDisplay: 'updates' }))).toBeNull();
  });
  it('keeps real thinking hidden: no thinkingDisplay (older versions), omitted, or empty', () => {
    expect(piecesOfRecord(thinking('private reasoning'))).toEqual([]);
    expect(piecesOfRecord(thinking('private reasoning', { thinkingDisplay: 'omitted' }))).toEqual([]);
    expect(piecesOfRecord(thinking('private reasoning', { thinkingDisplay: 'full' }))).toEqual([]);
    expect(piecesOfRecord(thinking('', { thinkingDisplay: 'updates' }))).toEqual([]);
  });
});

describe('typed while a turn ran', () => {
  it("is the user's own message, marked", () => {
    expect(piecesOfRecord(queued({ prompt: 'also check the tests', origin: { kind: 'human' } }))).toEqual([
      { type: 'said', role: 'user', text: 'also check the tests', midTurn: true },
    ]);
    // Older versions wrote no origin; with an image the prompt is a list.
    expect(
      piecesOfRecord(queued({ prompt: [{ type: 'text', text: 'like [Image #1]' }, { type: 'image', source: {} }] })),
    ).toMatchObject([{ type: 'said', role: 'user', text: 'like [Image #1]' }]);
  });
  it('the queue’s own log of the same prompt says nothing: it would show twice', () => {
    expect(piecesOfRecord({ type: 'queue-operation', operation: 'enqueue', content: 'also check the tests' })).toEqual([]);
  });
  it('other attachments and a sub-agent’s queue say nothing', () => {
    expect(piecesOfRecord({ type: 'attachment', attachment: { type: 'date', content: 'x' } })).toEqual([]);
    expect(piecesOfRecord(queued({ prompt: 'x', origin: { kind: 'human' } }, { isSidechain: true }))).toEqual([]);
    expect(piecesOfRecord(queued({ prompt: 'x', isMeta: true }))).toEqual([]);
  });
});

describe('messages that are not the user’s', () => {
  const peer = {
    kind: 'peer',
    from: 'uds:/tmp/s.sock',
    name: 'release notes',
    body: 'the build is green\nsee the log',
  };
  const task =
    '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "run tests" completed (exit code 0)</summary>\n</task-notification>';
  const cases: [string, unknown, string, string][] = [
    [
      'plugin',
      user('The notes plugin sent a message:\nre-read the plan', { origin: { kind: 'plugin', name: 'notes' }, turnOrigin: 'system' }),
      'Plugin notes',
      're-read the plan',
    ],
    [
      'peer, between turns (isMeta)',
      user('Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/s.sock">…</cross-session-message>', { origin: peer, isMeta: true }),
      'release notes',
      'the build is green see the log',
    ],
    ['peer, mid-turn', queued({ prompt: '<cross-session-message>…</cross-session-message>', origin: peer, isMeta: true }), 'release notes', 'the build is green see the log'],
    [
      'peer without a body field',
      queued({ prompt: '<agent-message from="helper">done</agent-message>', origin: { kind: 'peer', name: 'helper' } }),
      'helper',
      'done',
    ],
    ['task, between turns', user(task, { origin: { kind: 'task-notification' } }), 'Background task', 'Background command "run tests" completed (exit code 0)'],
    ['task, mid-turn, older record without origin', queued({ prompt: task, commandMode: 'task-notification' }), 'Background task', 'Background command "run tests" completed (exit code 0)'],
    ['scheduled prompt', user('check the queue', { isMeta: true, turnOrigin: 'scheduled' }), 'Scheduled prompt', 'check the queue'],
    ['an origin this code does not know', user('hello', { origin: { kind: 'pager' } }), 'pager', 'hello'],
  ];
  it.each(cases)('%s: named, folded, never the user', (_name, record, sender, text) => {
    const pieces = piecesOfRecord(record);
    expect(pieces).toMatchObject([{ type: 'from', sender, text }]);
    expect(messageFromRecord(record)).toBeNull();
  });
  it('a skill’s own text and other meta records stay hidden', () => {
    expect(piecesOfRecord(user('Base directory for this skill: …', { isMeta: true }))).toEqual([]);
    expect(piecesOfRecord(user('[2 prior /loop turns]', { isMeta: true, origin: { kind: 'human' } }))).toEqual([]);
  });
});

describe('commands', () => {
  const effort =
    '<command-name>/effort</command-name>\n            <command-message>effort</command-message>\n            <command-args>max</command-args>';
  it('are one line, their output the next piece, from either record type', () => {
    expect(piecesOfRecord(user(effort))).toEqual([{ type: 'command', text: '/effort max' }]);
    expect(piecesOfRecord({ type: 'system', subtype: 'local_command', content: effort })).toEqual([
      { type: 'command', text: '/effort max' },
    ]);
    expect(
      piecesOfRecord(user('<local-command-stdout>Set effort to \u001b[1mmax\u001b[22m</local-command-stdout>')),
    ).toEqual([{ type: 'command-output', text: 'Set effort to max' }]);
    expect(piecesOfRecord(user('<local-command-stdout></local-command-stdout>'))).toEqual([]);
    expect(messageFromRecord(user(effort))?.text).toBe('/effort max');
  });
  it('a prompt that quotes a tag and goes on is the user speaking, whole', () => {
    for (const text of [
      '<bash-stdout>boom</bash-stdout>\nwhy does this fail?',
      '<command-name>/effort</command-name> what does this do?',
      '<local-command-caveat> what is this tag?',
      '<task-notification>\n<summary>x</summary>\n</task-notification>\nwhy did I get this?',
    ]) {
      expect(piecesOfRecord(user(text, { origin: { kind: 'human' } }))).toEqual([{ type: 'said', role: 'user', text }]);
    }
  });
  it('strips colour codes only, not text in brackets', () => {
    expect(piecesOfRecord(user('<local-command-stdout>Set model to opus[1m]</local-command-stdout>'))).toEqual([
      { type: 'command-output', text: 'Set model to opus[1m]' },
    ]);
  });
  it('is not slow on a long text of unclosed tags', () => {
    const t0 = Date.now();
    for (const tag of ['command-name', 'system-reminder', 'summary']) {
      const text = `<${tag}> `.repeat(100_000);
      piecesOfRecord(user(text));
      piecesOfRecord(user(`<task-notification>${text}</task-notification>`));
    }
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('a loop prompt puts command-message first', () => {
    expect(
      piecesOfRecord(user('<command-message>loop</command-message>\n<command-name>/loop</command-name>\n<command-args>check\nCI</command-args>', { turnOrigin: 'scheduled' })),
    ).toEqual([{ type: 'command', text: '/loop check\nCI' }]);
  });
  it('a shell command and what it printed', () => {
    expect(piecesOfRecord(user('<bash-input>git status</bash-input>'))).toEqual([{ type: 'command', text: '! git status' }]);
    expect(piecesOfRecord(user('<bash-stdout>clean</bash-stdout><bash-stderr></bash-stderr>'))).toEqual([
      { type: 'command-output', text: 'clean' },
    ]);
  });
});

it('recap, interruption, compaction', () => {
  expect(piecesOfRecord({ type: 'system', subtype: 'away_summary', content: 'Two tests left. (turn off recaps in /config)' })).toEqual([{ type: 'recap', text: 'Two tests left.' }]);
  expect(piecesOfRecord({ type: 'system', subtype: 'away_summary', content: 'Two tests left. (disable recaps in /config)' })).toEqual([
    { type: 'recap', text: 'Two tests left.' },
  ]);
  expect(piecesOfRecord({ type: 'system', subtype: 'turn_duration', content: 'x' })).toEqual([]);
  expect(piecesOfRecord(user([{ type: 'text', text: '[Request interrupted by user for tool use]' }]))).toEqual([{ type: 'interrupted' }]);
  expect(piecesOfRecord(user('long', { isCompactSummary: true }))).toEqual([{ type: 'compacted' }]);
});

describe('questions and edits', () => {
  const questions = [
    { question: 'Which jam?', header: 'Jam', multiSelect: false, options: [{ label: 'Plum', description: 'tart' }, { label: 'Fig' }] },
  ];
  it('reads the options of a question, and the answers of its result', () => {
    expect(piecesOfRecord(assistant([{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions } }]))).toMatchObject([
      { type: 'tool', id: 't1', questions: [{ header: 'Jam', options: [{ label: 'Plum', description: 'tart' }, { label: 'Fig', description: '' }] }] },
    ]);
    expect(
      piecesOfRecord(
        user([{ type: 'tool_result', tool_use_id: 't1', content: 'answered' }], { toolUseResult: { questions, answers: { 'Which jam?': 'Fig' }, annotations: { 'Which jam?': { preview: 'p', notes: 'the small jar' } } } }),
      ),
    ).toMatchObject([{ type: 'tool-result', toolUseId: 't1', answers: { 'Which jam?': 'Fig' }, notes: { 'Which jam?': 'the small jar' } }]);
  });
  it('a malformed question is an ordinary tool call', () => {
    const [p] = piecesOfRecord(assistant([{ type: 'tool_use', id: 't', name: 'AskUserQuestion', input: { questions: 'x' } }]));
    expect(p).toMatchObject({ type: 'tool' });
    expect(p).not.toHaveProperty('questions');
  });
  it('turns the recorded patch into diff text', () => {
    const structuredPatch = [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' a', '-b', '+c'] }];
    expect(
      piecesOfRecord(user([{ type: 'tool_result', tool_use_id: 't', content: 'ok' }], { toolUseResult: { filePath: '/x', structuredPatch } })),
    ).toMatchObject([{ change: { added: 1, removed: 1, patch: '@@ -3,2 +3,2 @@\n a\n-b\n+c' } }]);
    const created = { type: 'create', filePath: '/x', content: 'one\ntwo\n', structuredPatch: [] as unknown[] };
    expect(piecesOfRecord(user([{ type: 'tool_result', tool_use_id: 't', content: 'ok' }], { toolUseResult: created }))).toMatchObject([
      { change: { added: 2, removed: 0, patch: '@@ -0,0 +1,2 @@\n+one\n+two' } },
    ]);
  });
  it('finds what was chosen, labels with commas and typed text included', () => {
    const q = (multiSelect: boolean, ...labels: string[]) => ({
      header: '',
      question: '',
      multiSelect,
      options: labels.map((label) => ({ label, description: '' })),
    });
    expect(chosenOptions(q(false, 'Plum', 'Fig'), 'Fig')).toEqual({ labels: ['Fig'], other: '' });
    expect(chosenOptions(q(false, 'Plum', 'Fig'), 'neither')).toEqual({ labels: [], other: 'neither' });
    expect(chosenOptions(q(true, 'Rye', 'Oat', 'Spelt'), 'Rye, Spelt')).toEqual({ labels: ['Rye', 'Spelt'], other: '' });
    expect(chosenOptions(q(true, 'Rye', 'Rye, toasted'), 'Rye, toasted')).toEqual({ labels: ['Rye, toasted'], other: '' });
    expect(chosenOptions(q(true, 'Rye', 'Oat'), 'Rye, no crusts')).toEqual({ labels: ['Rye'], other: 'no crusts' });
  });
});

it('the cheap line test lets every kind of record through', () => {
  const shown = [
    user('x'),
    thinking('x', { thinkingDisplay: 'updates' }),
    queued({ prompt: 'x', origin: { kind: 'human' } }),
    { type: 'system', subtype: 'away_summary', content: 'x' },
    { type: 'system', subtype: 'local_command', content: '<command-name>/x</command-name>' },
  ];
  for (const r of shown) {
    expect(piecesOfRecord(r)).not.toEqual([]);
    expect(mayHavePieces(JSON.stringify(r))).toBe(true);
  }
  expect(mayHavePieces('{"type":"custom-title","customTitle":"x"}')).toBe(false);
});

describe('the end of a turn', () => {
  const end = (extra: Record<string, unknown> = {}) => ({
    isSidechain: false, type: 'system', subtype: 'turn_duration', durationMs: 6000, messageCount: 4, timestamp: '2026-12-01T00:01:00.000Z', isMeta: false, ...extra,
  });
  it('is a piece with its length; a sub-agent’s or a broken one is not', () => {
    expect(piecesOfRecord(end())).toEqual([{ type: 'turn-end', durationMs: 6000 }]);
    expect(mayHavePieces(JSON.stringify(end()))).toBe(true);
    expect(piecesOfRecord(end({ isSidechain: true }))).toEqual([]);
    expect(piecesOfRecord(end({ durationMs: undefined }))).toEqual([]);
  });

  describe('turnClock: when the running turn began', () => {
    const at = (n: number) => `2026-12-01T00:00:0${n}.000Z`;
    const run = (...records: unknown[]) => records.reduce<TurnClock>(turnClock, NO_TURN).startedAt;
    const human = { origin: { kind: 'human' } };
    const result = user([{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }], { timestamp: at(5) });
    it('a prompt starts it, and what the turn writes itself does not move it', () => {
      expect(run(
        user('go', { ...human, timestamp: at(1) }),
        user('the text of a skill', { isMeta: true, timestamp: at(2) }),
        queued({ prompt: 'one more thing', origin: { kind: 'human' } }, { timestamp: at(3) }),
        user('a report', { isMeta: true, origin: { kind: 'peer', name: 'other' }, timestamp: at(4) }),
        result,
      )).toBe(at(1));
    });
    it('a new prompt starts a new one even when the last wrote no end', () => {
      expect(run(user('one', { timestamp: at(1) }), user('two', { timestamp: at(2) }))).toBe(at(2));
    });
    it('its end and an interrupt stop it; a background task that reports starts the next', () => {
      const go = user('go', { timestamp: at(1) });
      expect(run(go, end())).toBeNull();
      expect(run(go, user('[Request interrupted by user]', { timestamp: at(2) }))).toBeNull();
      expect(run(go, end(), user('<task-notification><summary>done</summary></task-notification>', { origin: { kind: 'task-notification' }, timestamp: at(3) }))).toBe(at(3));
    });
    it('a slash command that only prints starts none; a skill does', () => {
      const command = user('<command-name>/effort</command-name><command-args>high</command-args>', { timestamp: at(1) });
      expect(run(command, user('<local-command-stdout>Set</local-command-stdout>', { timestamp: at(2) }))).toBeNull();
      expect(run(command, user('the text of a skill', { isMeta: true, timestamp: at(2) }), result)).toBe(at(1));
      // As really written: a caveat first. The next turn is another session's.
      const caveat = user('<local-command-caveat>Caveat: …</local-command-caveat>', { isMeta: true, timestamp: at(0) });
      const report = user('a report', { isMeta: true, origin: { kind: 'peer', name: 'other' }, timestamp: at(9) });
      expect(run(caveat, command, user('<local-command-stdout>Set</local-command-stdout>', { timestamp: at(2) }), report)).toBe(at(9));
      // Typed while a turn runs, it leaves that turn alone.
      expect(run(user('go', { timestamp: at(0) }), command, user('<local-command-stdout>Set</local-command-stdout>', { timestamp: at(2) }))).toBe(at(0));
    });
  });
});
