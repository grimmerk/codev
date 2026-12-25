import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  isReadableTranscriptFile,
  isReadableTranscriptPath,
  itemsFromRecord,
  MAX_PARSE_BYTES,
  PANEL_PAGE,
  readTranscriptPage,
  readTranscriptTail,
  toolSummary,
  TranscriptItem,
} from './transcript-pages';

// Record shapes copied from real transcripts: `message` comes BEFORE the
// top-level `type` (codev-live-test-lessons: a fixture that put `type` first
// once passed every test and matched nothing real).
let n = 0;
const ts = () => `2026-12-01T00:00:${String(n % 60).padStart(2, '0')}.000Z`;
const userText = (text: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    message: { role: 'user', content: text },
    type: 'user',
    uuid: `u${++n}`,
    timestamp: ts(),
    ...extra,
  });
const assistant = (content: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    parentUuid: 'p',
    isSidechain: false,
    message: { model: 'm', id: 'msg', type: 'message', role: 'assistant', content },
    type: 'assistant',
    uuid: `a${++n}`,
    timestamp: ts(),
    ...extra,
  });
const toolUse = (id: string, name: string, input: unknown) =>
  assistant([{ type: 'tool_use', id, name, input }]);
const toolResult = (id: string, content: unknown, isError = false) =>
  JSON.stringify({
    parentUuid: 'p',
    isSidechain: false,
    message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content, is_error: isError }] },
    type: 'user',
    uuid: `r${++n}`,
    timestamp: ts(),
  });
const bookkeeping = () => JSON.stringify({ type: 'custom-title', customTitle: 'x', sessionId: 's' });

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-transcript-pages-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
const write = (name: string, lines: string[], trailingNewline = true): string => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, lines.join('\n') + (trailingNewline ? '\n' : ''));
  return f;
};

/** Every page from the end back to the start, stitched oldest first. */
const allPages = (file: string, opts: { maxItems: number; chunkBytes: number }) => {
  let page = readTranscriptPage(file, opts);
  const items: TranscriptItem[] = [...page.items];
  const results = { ...page.results };
  let pages = 1;
  while (!page.atStart) {
    const before = page.start;
    page = readTranscriptPage(file, { ...opts, before });
    // Each page must end exactly where the previous one started.
    expect(page.end).toBe(before);
    items.unshift(...page.items);
    Object.assign(results, page.results);
    pages++;
  }
  return { items, results, pages };
};

describe('itemsFromRecord', () => {
  it('keeps spoken text, shows tool calls, hides thinking and harness records', () => {
    const think = itemsFromRecord(JSON.parse(assistant([{ type: 'thinking', thinking: 'secret' }])), 0);
    expect(think.items).toEqual([]);
    const meta = itemsFromRecord(JSON.parse(userText('caveat', { isMeta: true })), 0);
    expect(meta.items).toEqual([]);
    const side = itemsFromRecord(JSON.parse(toolUse('t1', 'Bash', { command: 'ls' }) .replace('"isSidechain":false', '"isSidechain":true')), 0);
    expect(side.items).toEqual([]);
    const wrapper = itemsFromRecord(JSON.parse(userText('<local-command-stdout>hi</local-command-stdout>')), 0);
    expect(wrapper.items).toEqual([{ kind: 'command-output', id: '0:0', timestamp: expect.any(String), text: 'hi' }]);
    const reminder = itemsFromRecord(JSON.parse(userText('hello <system-reminder>noise</system-reminder>')), 7);
    expect(reminder.items).toEqual([{ kind: 'user', id: '7:0', timestamp: expect.any(String), text: 'hello' }]);
  });

  it('turns a tool call into one collapsed item and its result into a keyed entry', () => {
    const use = itemsFromRecord(JSON.parse(toolUse('toolu_1', 'Bash', { command: 'git status\ngit log', description: 'd' })), 3);
    expect(use.items).toHaveLength(1);
    expect(use.items[0]).toMatchObject({ kind: 'tool', name: 'Bash', summary: 'git status', toolUseId: 'toolu_1' });
    const res = itemsFromRecord(JSON.parse(toolResult('toolu_1', [{ type: 'text', text: 'clean' }], true)), 9);
    expect(res.items).toEqual([]);
    expect(res.results).toEqual({ toolu_1: { text: 'clean', isError: true } });
  });

  it('cuts a huge question, and its answer still meets it', () => {
    const long = 'why '.repeat(5000);
    const questions = [{ question: long, header: 'h', multiSelect: false, options: [{ label: 'Yes', description: long }] }];
    const [q] = itemsFromRecord(JSON.parse(toolUse('q', 'AskUserQuestion', { questions })), 0).items;
    if (q.kind !== 'question') throw new Error(q.kind);
    expect(JSON.stringify(q).length).toBeLessThan(9000);
    const answered = { ...JSON.parse(toolResult('q', 'ok')), toolUseResult: { questions, answers: { [long]: 'Yes' } } };
    expect(itemsFromRecord(answered, 9).results.q.answers?.[q.questions[0].question]).toBe('Yes');
  });

  it('shows a prompt typed mid-turn once, where it was read, though the queue logs it too', () => {
    const file = path.join(dir, 'queued.jsonl');
    const prompt = 'also check the tests';
    const lines = [
      userText('run the build', { origin: { kind: 'human' } }),
      JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: ts(), content: prompt }),
      toolUse('t1', 'Bash', { command: 'make' }),
      JSON.stringify({ type: 'queue-operation', operation: 'remove', timestamp: ts(), content: prompt }),
      JSON.stringify({
        parentUuid: 'p',
        isSidechain: false,
        attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: 'human' }, source_uuid: 'q1' },
        type: 'attachment',
        timestamp: ts(),
      }),
      assistant([{ type: 'thinking', thinking: 'checking the tests too' }], { thinkingDisplay: 'updates' }),
      assistant([{ type: 'text', text: 'Both pass.' }]),
    ];
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const { items } = readTranscriptPage(file);
    expect(items.map((i) => [i.kind, 'text' in i ? i.text : ''])).toEqual([
      ['user', 'run the build'],
      ['tool', ''],
      ['user', prompt],
      ['assistant', 'checking the tests too'],
      ['assistant', 'Both pass.'],
    ]);
    expect(items[2]).toMatchObject({ midTurn: true });
    expect(items[3]).toMatchObject({ interim: true });
  });

  it('marks a compaction instead of showing its summary', () => {
    const c = itemsFromRecord(JSON.parse(userText('long summary', { isCompactSummary: true })), 0);
    expect(c.items).toHaveLength(1);
    expect(c.items[0].kind).toBe('note');
    expect((c.items[0] as { text: string }).text).not.toContain('long summary');
  });
});

describe('toolSummary', () => {
  it('names the field a person looks for', () => {
    expect(toolSummary('Read', { file_path: '/a/b.ts' })).toBe('/a/b.ts');
    expect(toolSummary('Grep', { pattern: 'foo', path: 'src' })).toBe('foo  in src');
    expect(toolSummary('mcp__x__y', { query: 'q', n: 3 })).toBe('q');
    expect(toolSummary('Bash', { command: '\n\n  echo hi  \nmore' })).toBe('echo hi');
  });
});

describe('readTranscriptPage / readTranscriptTail', () => {
  const conversation = () => {
    const lines: string[] = [];
    for (let i = 0; i < 25; i++) {
      lines.push(userText(`question ${i}`));
      lines.push(assistant([{ type: 'thinking', thinking: 'hmm' }]));
      lines.push(toolUse(`toolu_${i}`, 'Read', { file_path: `/f${i}` }));
      lines.push(toolResult(`toolu_${i}`, `content ${i}`));
      lines.push(bookkeeping());
      lines.push(assistant([{ type: 'text', text: `answer ${i}` }]));
    }
    return lines;
  };

  it('leaves a gap over the limit unread and says so; the next read is of the last page', () => {
    const file = write('gap.jsonl', conversation());
    const size = fs.statSync(file).size;
    expect(readTranscriptTail(file, 0, undefined, size - 1)).toEqual({ items: [], results: {}, end: 0, reset: true, gap: true });
    expect(readTranscriptTail(file, 0, undefined, size).items.length).toBeGreaterThan(0);
  });

  it('pages backwards to exactly what one forward read gives, across chunk boundaries', () => {
    const file = write('c.jsonl', conversation());
    // Tiny chunks: lines straddle every boundary.
    const back = allPages(file, { maxItems: 7, chunkBytes: 97 });
    const forward = readTranscriptTail(file, 0, 97);
    expect(back.pages).toBeGreaterThan(5);
    expect(back.items).toEqual(forward.items);
    expect(back.results).toEqual(forward.results);
    expect(back.items).toHaveLength(75); // 25 × (question, tool, answer)
    expect(new Set(back.items.map((i) => i.id)).size).toBe(75);
    expect(back.items[0]).toMatchObject({ kind: 'user', text: 'question 0' });
    expect(back.items[74]).toMatchObject({ kind: 'assistant', text: 'answer 24' });
    expect(back.results.toolu_3).toEqual({ text: 'content 3', isError: false });
  });

  it('leaves a half-written last line for the tail to pick up', () => {
    const lines = conversation().slice(0, 6);
    const partial = userText('still being written');
    const file = write('p.jsonl', [...lines, partial.slice(0, 30)], false);
    const page = readTranscriptPage(file);
    expect(page.items.map((i) => (i as { text?: string }).text)).not.toContain('still being written');
    expect(page.end).toBe(fs.statSync(file).size - 30);
    // Nothing complete has been added yet.
    expect(readTranscriptTail(file, page.end)).toMatchObject({ items: [], end: page.end });
    fs.appendFileSync(file, `${partial.slice(30)}\n`);
    const tail = readTranscriptTail(file, page.end);
    expect(tail.items).toMatchObject([{ kind: 'user', text: 'still being written' }]);
    expect(tail.end).toBe(fs.statSync(file).size);
  });

  it('never parses an oversized line, and still reads the lines around it', () => {
    const big = 'x'.repeat(MAX_PARSE_BYTES + 1000);
    const lines = [
      userText('before'),
      assistant([{ type: 'text', text: big }]),
      toolUse('toolu_big', 'Bash', { command: 'cat huge' }),
      toolResult('toolu_big', big),
      userText('after'),
    ];
    const file = write('big.jsonl', lines);
    const back = allPages(file, { maxItems: 2, chunkBytes: 256 * 1024 });
    expect(back.items.map((i) => i.kind)).toEqual(['user', 'note', 'tool', 'user']);
    expect((back.items[1] as { text: string }).text).toMatch(/MB assistant record is not shown/);
    expect(back.results.toolu_big.text).toMatch(/MB result, not shown/);
    expect(back.items[3]).toMatchObject({ text: 'after' });
    // Forward reading agrees.
    const fwd = readTranscriptTail(file, 0, 256 * 1024);
    expect(fwd.items).toEqual(back.items);
    expect(fwd.results).toEqual(back.results);
  });

  it('stops a page at its byte budget even with few items', () => {
    const lines = Array.from({ length: 40 }, () => bookkeeping());
    lines.unshift(userText('first'));
    const file = write('b.jsonl', lines);
    const page = readTranscriptPage(file, { maxItems: 100, maxBytes: 200 });
    expect(page.items).toEqual([]);
    expect(page.atStart).toBe(false);
    expect(page.start).toBeGreaterThan(0);
  });

  it('reports a file that shrank, so the view reloads', () => {
    const file = write('r.jsonl', conversation().slice(0, 3));
    const end = readTranscriptPage(file).end;
    fs.writeFileSync(file, `${userText('new file')}\n`.slice(0, 10));
    expect(readTranscriptTail(file, end).reset).toBe(true);
  });

  it('the side panel’s page reaches back to the prompt of the last turn', () => {
    const calls = Array.from({ length: 90 }, (_, i) => toolUse(`toolu_c${i}`, 'Bash', { command: `c${i}` }));
    const file = write('panel.jsonl', [
      ...conversation(),
      userText('the last prompt'),
      ...calls,
      assistant([{ type: 'text', text: 'the last reply' }], {}),
    ]);
    // ⌘O's fixed count stops among the tool calls.
    expect(readTranscriptPage(file).items.some((i) => i.kind === 'user')).toBe(false);
    const page = readTranscriptPage(file, PANEL_PAGE);
    expect(page.items[0]).toMatchObject({ kind: 'user', text: 'the last prompt' });
    expect(page.items).toHaveLength(92);
    // A message sent while that turn ran is not where it starts.
    const sent = JSON.stringify({ type: 'attachment', timestamp: '2026-01-01T00:00:00Z', attachment: { type: 'queued_command', prompt: 'one more thing', commandMode: 'prompt', origin: { kind: 'human' } } });
    const during = write('during.jsonl', [userText('the last prompt'), ...calls.slice(0, 30), sent, ...calls.slice(30, 60)]);
    const turn = readTranscriptPage(during, PANEL_PAGE).items;
    expect(turn[0]).toMatchObject({ kind: 'user', text: 'the last prompt' });
    expect(turn.find((i) => i.kind === 'user' && i.midTurn)).toMatchObject({ text: 'one more thing' });
    // A short last turn still brings some of the turns before it.
    const short = readTranscriptPage(write('short.jsonl', conversation()), PANEL_PAGE);
    expect(short.items.length).toBeGreaterThanOrEqual(PANEL_PAGE.untilPrompt!);
    // And the budgets still end a turn whose prompt is far away.
    expect(readTranscriptPage(file, { ...PANEL_PAGE, maxItems: 30 }).items).toHaveLength(30);
    expect(readTranscriptPage(file, { ...PANEL_PAGE, maxBytes: 2000 }).items.length).toBeLessThan(20);
  });

  it('names the model of the newest reply, not of one Claude Code wrote itself', () => {
    const by = (model: string) =>
      assistant([{ type: 'text', text: 'x' }], { message: { model, role: 'assistant', content: [{ type: 'text', text: 'x' }] } });
    const file = write('m.jsonl', [by('claude-old'), by('claude-new'), by('<synthetic>')]);
    expect(readTranscriptPage(file).engine).toEqual({ model: 'claude-new' });
    expect(readTranscriptTail(file, 0).engine).toEqual({ model: 'claude-new' });
    expect(readTranscriptPage(write('u.jsonl', [userText('hi')])).engine).toBeUndefined();
  });

  it('a compaction after the newest reply is told, one before it is not', () => {
    const reply = assistant([{ type: 'text', text: 'x' }], { message: { model: 'claude-new', role: 'assistant', content: [{ type: 'text', text: 'x' }] } });
    const compacted = JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 31000 } });
    const after = write('c1.jsonl', [reply, compacted]);
    const before = write('c2.jsonl', [compacted, reply]);
    for (const read of [readTranscriptPage, (f: string) => readTranscriptTail(f, 0)]) {
      expect(read(after)).toMatchObject({ engine: { model: 'claude-new' }, compactedTo: 31000 });
      expect(read(before)).toMatchObject({ engine: { model: 'claude-new' } });
      expect(read(before).compactedTo).toBeUndefined();
      const asked = write('m.jsonl', [reply, userText('<command-name>/model</command-name>')]);
      expect(read(asked).modelAsked).toBe(true);
      expect(read(write('m2.jsonl', [userText('<command-name>/model</command-name>'), reply])).modelAsked).toBeUndefined();
      const local = { type: 'system', subtype: 'local_command', content: '<command-name>/model</command-name>', uuid: 'lc', timestamp: '2026-12-25T01:00:00.000Z' };
      expect(read(write('m3.jsonl', [reply, JSON.stringify(local)])).modelAsked).toBe(true);
    }
  });

  it('handles an empty file', () => {
    const file = write('e.jsonl', [], false);
    expect(readTranscriptPage(file)).toEqual({ items: [], results: {}, start: 0, end: 0, atStart: true });
  });
});

describe('isReadableTranscriptPath', () => {
  const accounts = ['/Users/u/.claude', '/Users/u/.claude-work'];
  it('accepts transcripts under an account projects directory only', () => {
    expect(isReadableTranscriptPath('/Users/u/.claude/projects/-a/s.jsonl', accounts)).toBe(true);
    expect(isReadableTranscriptPath('/Users/u/.claude-work/projects/-b/s.jsonl', accounts)).toBe(true);
    expect(isReadableTranscriptPath('/Users/u/.claude/projects/../settings.jsonl', accounts)).toBe(false);
    expect(isReadableTranscriptPath('/Users/u/.claude/history.jsonl', accounts)).toBe(false);
    expect(isReadableTranscriptPath('/Users/u/.claude/projects/-a/s.json', accounts)).toBe(false);
    expect(isReadableTranscriptPath('/Users/u/.claude-other/projects/-a/s.jsonl', accounts)).toBe(false);
    expect(isReadableTranscriptPath('relative/projects/s.jsonl', accounts)).toBe(false);
    expect(isReadableTranscriptPath(42, accounts)).toBe(false);
  });

  it('accepts a file directly in the archive view cache, nothing deeper or beside it', () => {
    const view = ['/Users/u/.config/codev/transcript-archive/.view-cache'];
    const ok = '/Users/u/.config/codev/transcript-archive/.view-cache/s.jsonl';
    expect(isReadableTranscriptPath(ok, accounts, view)).toBe(true);
    expect(isReadableTranscriptPath(ok, accounts)).toBe(false);
    expect(
      isReadableTranscriptPath('/Users/u/.config/codev/transcript-archive/.view-cache/x/s.jsonl', accounts, view),
    ).toBe(false);
    expect(isReadableTranscriptPath('/Users/u/.config/codev/accounts.jsonl', accounts, view)).toBe(false);
    expect(
      isReadableTranscriptPath('/Users/u/.config/codev/transcript-archive/.view-cache/../s.jsonl', accounts, view),
    ).toBe(false);
  });
});

describe('isReadableTranscriptFile (symlinks resolved)', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-real-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('accepts a real transcript, refuses a .jsonl symlink that points outside', () => {
    // os.tmpdir() is itself behind a symlink on macOS (/var → /private/var),
    // which is the case of an account directory reached through a link.
    const account = path.join(tmp, 'account');
    const proj = path.join(account, 'projects', '-p');
    fs.mkdirSync(proj, { recursive: true });
    const real = path.join(proj, 's.jsonl');
    fs.writeFileSync(real, '{}\n');
    const secret = path.join(tmp, 'secret.txt');
    fs.writeFileSync(secret, 'private');
    const link = path.join(proj, 'evil.jsonl');
    fs.symlinkSync(secret, link);
    expect(isReadableTranscriptPath(link, [account])).toBe(true); // the textual check alone passes it
    expect(isReadableTranscriptFile(real, [account])).toBe(true);
    expect(isReadableTranscriptFile(link, [account])).toBe(false);
    // A linked directory under projects/ that leads out is refused too.
    fs.mkdirSync(path.join(tmp, 'elsewhere'));
    fs.writeFileSync(path.join(tmp, 'elsewhere', 'x.jsonl'), '{}\n');
    fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(account, 'projects', '-q'));
    expect(isReadableTranscriptFile(path.join(account, 'projects', '-q', 'x.jsonl'), [account])).toBe(false);
    // Missing files are refused.
    expect(isReadableTranscriptFile(path.join(proj, 'missing.jsonl'), [account])).toBe(false);
  });

  it('follows a link between two allowed places', () => {
    const account = path.join(tmp, 'account');
    const view = path.join(tmp, 'view');
    fs.mkdirSync(path.join(account, 'projects', '-p'), { recursive: true });
    fs.mkdirSync(view);
    fs.writeFileSync(path.join(view, 'a.jsonl'), '{}\n');
    const link = path.join(account, 'projects', '-p', 'a.jsonl');
    fs.symlinkSync(path.join(view, 'a.jsonl'), link);
    expect(isReadableTranscriptFile(link, [account], [view])).toBe(true);
    expect(isReadableTranscriptFile(link, [account])).toBe(false);
  });
});
