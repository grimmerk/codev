import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  lastMessages,
  messageFromLine,
  messageFromRecord,
  readLastActivity,
  readLastMessages,
  readTurnEvidence,
  scanLinesBackward,
  timestampOfLine,
} from './session-transcript';

// Shapes follow real transcript records read on 2026-11-20 (key order
// included); every value is invented.
const SID = '11111111-aaaa-4aaa-8aaa-000000000001';
const AT = '2026-11-01T10:00:00.000Z';

const user = (content: unknown, extra: Record<string, unknown> = {}) => ({
  parentUuid: null,
  isSidechain: false,
  promptId: 'p1',
  type: 'user',
  message: { role: 'user', content },
  uuid: '00000000-0000-4000-8000-00000000abcd',
  timestamp: AT,
  userType: 'external',
  entrypoint: 'cli',
  cwd: '/Users/dev/git/acme-app',
  sessionId: SID,
  version: '2.1.329',
  gitBranch: 'main',
  ...extra,
});

const assistant = (content: unknown, extra: Record<string, unknown> = {}) => ({
  parentUuid: 'x',
  isSidechain: false,
  message: {
    model: 'claude-test',
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    content,
  },
  requestId: 'req_1',
  type: 'assistant',
  uuid: '00000000-0000-4000-8000-00000000dcba',
  timestamp: AT,
  userType: 'external',
  entrypoint: 'cli',
  cwd: '/Users/dev/git/acme-app',
  sessionId: SID,
  version: '2.1.329',
  gitBranch: 'main',
  ...extra,
});

describe('the end of a turn', () => {
  const end = (durationMs: number) => ({ type: 'system', subtype: 'turn_duration', durationMs, timestamp: AT, isSidechain: false });
  const reply = assistant([{ type: 'text', text: 'done' }]);
  const call = assistant([{ type: 'tool_use', id: 't', name: 'Bash', input: {} }]);
  const ends = (...records: unknown[]) => lastMessages(records.map((r) => JSON.stringify(r)), 5).map((m) => m.turnEnd?.durationMs);
  it('goes to the reply it ended with, not one of a later turn that said nothing', () => {
    expect(ends(user('go'), call, reply, end(300_000))).toEqual([undefined, 300_000]);
    expect(ends(user('go'), reply, end(300_000), call, end(2000))).toEqual([undefined, 300_000]);
    expect(ends(user('go'), reply, call, end(2000))).toEqual([undefined, undefined]);
  });
});

describe('messageFromRecord', () => {
  it('takes a typed prompt and an assistant text block', () => {
    expect(messageFromRecord(user('fix the billing bug'))).toEqual({
      role: 'user',
      timestamp: AT,
      text: 'fix the billing bug',
    });
    expect(
      messageFromRecord(assistant([{ type: 'text', text: 'Done — two files.' }])),
    ).toEqual({ role: 'assistant', timestamp: AT, text: 'Done — two files.' });
  });

  it('keeps the text of a prompt that also carries an image', () => {
    expect(
      messageFromRecord(
        user([
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
          { type: 'text', text: 'what is wrong here?' },
        ]),
      )?.text,
    ).toBe('what is wrong here?');
  });

  it('skips tool calls, tool results and thinking', () => {
    expect(
      messageFromRecord(
        assistant([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }]),
      ),
    ).toBeNull();
    expect(
      messageFromRecord(
        assistant([{ type: 'thinking', thinking: 'let me think', signature: 'sig' }]),
      ),
    ).toBeNull();
    expect(
      messageFromRecord(
        user([{ tool_use_id: 't1', type: 'tool_result', content: 'a.txt' }], {
          toolUseResult: { stdout: 'a.txt' },
        }),
      ),
    ).toBeNull();
  });

  it('skips what the harness wrote in the user’s name', () => {
    expect(messageFromRecord(user('ok', { isMeta: true }))).toBeNull();
    expect(messageFromRecord(user('summary…', { isCompactSummary: true }))).toBeNull();
    expect(messageFromRecord(user('sub-agent prompt', { isSidechain: true }))).toBeNull();
    expect(
      messageFromRecord(user('<local-command-stdout>Set model</local-command-stdout>')),
    ).toBeNull();
    expect(
      messageFromRecord(user('<task-notification>\n<task-id>x</task-id>')),
    ).toBeNull();
    expect(
      messageFromRecord(user('<system-reminder>\nnote\n</system-reminder>')),
    ).toBeNull();
  });

  it('removes a reminder block but keeps what the user typed around it', () => {
    expect(
      messageFromRecord(
        user('please continue\n<system-reminder>\nnote\n</system-reminder>'),
      )?.text,
    ).toBe('please continue');
    // A slash command the user typed is theirs.
    expect(
      messageFromRecord(user('<command-name>/rename</command-name>'))?.text,
    ).toBe('/rename');
  });

  it('ignores every other record type and anything that is not a record', () => {
    expect(
      messageFromRecord({ type: 'custom-title', customTitle: 'x', sessionId: SID }),
    ).toBeNull();
    expect(messageFromRecord({ type: 'user' })).toBeNull();
    expect(messageFromRecord(null)).toBeNull();
    expect(messageFromLine('{"type":"user","message":{"content":"cut off')).toBeNull();
    expect(messageFromLine('')).toBeNull();
  });
});

// The Rust indexer (native/codev-index/src/extract.rs) ports messageFromLine
// for full-text search, and runs this same file in `cargo test`. One list of
// cases for both implementations is what keeps them from drifting: add a case
// to the fixture, not to one side. Where the index is known to lag behind what
// the views show, a case has a `view` answer of its own (null: nothing).
describe('shared extraction fixture (also run by native/codev-index)', () => {
  const cases: { name: string; line: string; expect: unknown; view?: unknown }[] = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../native/codev-index/fixtures/extraction-cases.json'),
      'utf-8',
    ),
  );
  // Rust strings cannot hold a lone surrogate; it reads one as U+FFFD — the
  // same character Node writes when it encodes such a string.
  const wellFormed = (s: string): string =>
    Array.from(s, (ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c >= 0xd800 && c <= 0xdfff ? String.fromCodePoint(0xfffd) : ch;
    }).join('');

  it('has enough cases to mean something', () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const got = messageFromLine(c.line);
    expect(got && { ...got, text: wellFormed(got.text) }).toEqual('view' in c ? c.view : c.expect);
  });
});

describe('last N', () => {
  const lines = [
    JSON.stringify(user('one')),
    JSON.stringify(assistant([{ type: 'thinking', thinking: 't', signature: 's' }])),
    JSON.stringify(assistant([{ type: 'text', text: 'two' }])),
    'garbage line',
    JSON.stringify(assistant([{ type: 'tool_use', id: 't', name: 'Read', input: {} }])),
    JSON.stringify(user([{ tool_use_id: 't', type: 'tool_result', content: 'x' }])),
    JSON.stringify(assistant([{ type: 'text', text: 'three — héllo 😀' }])),
    JSON.stringify(user('four')),
  ];
  const texts = (ms: { text: string }[]) => ms.map((m) => m.text);

  it('counts messages, not lines, and returns them oldest first', () => {
    expect(texts(lastMessages(lines, 2))).toEqual(['three — héllo 😀', 'four']);
    expect(texts(lastMessages(lines, 3))).toEqual(['two', 'three — héllo 😀', 'four']);
    expect(texts(lastMessages(lines, 99))).toEqual([
      'one',
      'two',
      'three — héllo 😀',
      'four',
    ]);
    expect(lastMessages(lines, 0)).toEqual([]);
  });

  describe('from a file, read backwards', () => {
    let tmp: string;
    beforeEach(() => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-tail-'));
    });
    afterEach(() => {
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    it('gives the same answer for any chunk size — including ones that split a line or a character', () => {
      const file = path.join(tmp, 't.jsonl');
      fs.writeFileSync(file, lines.join('\n') + '\n');
      for (const chunk of [1, 3, 50, 700, 1 << 20]) {
        for (const n of [1, 2, 3, 99]) {
          expect(readLastMessages(file, n, chunk)).toEqual(lastMessages(lines, n));
        }
      }
    });

    it('handles a file with no trailing newline, and an empty one', () => {
      const file = path.join(tmp, 't.jsonl');
      fs.writeFileSync(file, lines.join('\n'));
      expect(texts(readLastMessages(file, 1, 16))).toEqual(['four']);
      fs.writeFileSync(file, '');
      expect(readLastMessages(file, 5)).toEqual([]);
    });
  });
});

describe('last activity', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-act-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // Shapes follow real records (2.1.329, key order included); values invented.
  const lines = [
    JSON.stringify(user('hello')),
    JSON.stringify({
      parentUuid: 'x',
      isSidechain: false,
      type: 'system',
      subtype: 'turn_duration',
      durationMs: 1200,
      messageCount: 4,
      timestamp: '2026-11-01T12:00:00.000Z',
      uuid: '00000000-0000-4000-8000-00000000beef',
      isMeta: false,
      sessionId: SID,
    }),
    // Bookkeeping with no timestamp of its own — one nested inside does not count.
    JSON.stringify({ type: 'custom-title', customTitle: 'x', sessionId: SID }),
    JSON.stringify({
      type: 'cost-state',
      sessionId: SID,
      totalCostUSD: 1.5,
      modelUsage: { m: { timestamp: '2030-01-01T00:00:00.000Z' } },
    }),
    JSON.stringify({ type: 'bridge-session', sessionId: SID, bridgeSessionId: 'b', lastSequenceNum: 3 }),
  ];

  it('timestampOfLine reads only the record\'s own timestamp', () => {
    expect(timestampOfLine(lines[1])).toBe(Date.parse('2026-11-01T12:00:00.000Z'));
    expect(timestampOfLine(lines[3])).toBe(0);
    expect(timestampOfLine('{"timestamp":"not a date"}')).toBe(0);
    expect(timestampOfLine('{"timestamp":')).toBe(0);
  });

  it('skips the bookkeeping records a transcript ends in, for any chunk size', () => {
    const file = path.join(tmp, 't.jsonl');
    fs.writeFileSync(file, lines.join('\n') + '\n');
    for (const chunk of [1, 7, 100, 1 << 20]) {
      expect(readLastActivity(file, chunk)).toBe(Date.parse('2026-11-01T12:00:00.000Z'));
    }
  });

  it('is 0 for a file with no timestamp, an empty file and a missing one', () => {
    const file = path.join(tmp, 't.jsonl');
    fs.writeFileSync(file, lines.slice(2).join('\n'));
    expect(readLastActivity(file)).toBe(0);
    fs.writeFileSync(file, '');
    expect(readLastActivity(file)).toBe(0);
    expect(readLastActivity(path.join(tmp, 'missing.jsonl'))).toBe(0);
  });
});

describe('scanLinesBackward with a byte limit', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-cap-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('stops once the limit is read, and says so', () => {
    const file = path.join(tmp, 't.jsonl');
    // 100 lines of 100 bytes, none of them a message: a tool-heavy tail.
    fs.writeFileSync(file, Array.from({ length: 100 }, () => 'x'.repeat(99)).join('\n') + '\n');
    let seen = 0;
    expect(scanLinesBackward(file, () => (seen++, false), 1000, 2000)).toBe('limit');
    expect(seen).toBeLessThan(40);
    seen = 0;
    expect(scanLinesBackward(file, () => (seen++, false), 1000)).toBe('start');
    expect(seen).toBe(101);
    expect(scanLinesBackward(file, () => true, 1000, 2000)).toBe('stopped');
    // One line longer than the limit is not read to its start either.
    fs.writeFileSync(file, 'y'.repeat(50_000));
    expect(scanLinesBackward(file, () => false, 1000, 2000)).toBe('limit');
  });

  it('readLastMessages returns what the limit allowed', () => {
    const file = path.join(tmp, 't.jsonl');
    const lines = [
      JSON.stringify(user('early')),
      ...Array.from({ length: 50 }, () => JSON.stringify({ type: 'progress', data: 'z'.repeat(200) })),
      JSON.stringify(user('late')),
    ];
    fs.writeFileSync(file, lines.join('\n') + '\n');
    expect(readLastMessages(file, 5).map((m) => m.text)).toEqual(['early', 'late']);
    expect(readLastMessages(file, 5, 512, 2048).map((m) => m.text)).toEqual(['late']);
    // A limit smaller than one chunk is still the limit.
    expect(readLastMessages(file, 5, undefined, 2048).map((m) => m.text)).toEqual(['late']);
  });
});

describe('readTurnEvidence', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-turn-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const write = (recs: unknown[]) => {
    const file = path.join(tmp, 't.jsonl');
    fs.writeFileSync(file, recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    return file;
  };
  const ended = (at: string) => {
    const a = assistant([{ type: 'text', text: 'done' }], { timestamp: at });
    (a.message as Record<string, unknown>).stop_reason = 'end_turn';
    return a;
  };

  it('reads the last stop reason and the last spoken time, skipping bookkeeping records', () => {
    const file = write([
      user('go', { timestamp: '2026-11-01T10:00:00.000Z' }),
      ended('2026-11-01T10:00:05.000Z'),
      { type: 'system', subtype: 'turn_duration', timestamp: '2026-11-01T11:00:00.000Z' },
      { type: 'summary', summary: 'x' },
    ]);
    expect(readTurnEvidence(file)).toEqual({
      lastAssistantStop: 'end_turn',
      lastConversationMs: Date.parse('2026-11-01T10:00:05.000Z'),
    });
  });

  it('sees a turn still open: a tool call, or something said after the last answer', () => {
    const open = assistant([{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }], {
      timestamp: '2026-11-01T10:00:05.000Z',
    });
    (open.message as Record<string, unknown>).stop_reason = 'tool_use';
    expect(readTurnEvidence(write([open]))).toMatchObject({ lastAssistantStop: 'tool_use' });
    const file = write([ended('2026-11-01T10:00:05.000Z'), user('<task-notification>', { timestamp: '2026-11-01T10:09:00.000Z' })]);
    expect(readTurnEvidence(file)).toEqual({
      lastAssistantStop: 'end_turn',
      lastConversationMs: Date.parse('2026-11-01T10:09:00.000Z'),
    });
  });

  it('is null without an assistant record, or without a file', () => {
    expect(readTurnEvidence(write([user('hi')]))).toBeNull();
    expect(readTurnEvidence(path.join(tmp, 'missing.jsonl'))).toBeNull();
  });
});
