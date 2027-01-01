import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as pages from '../cli/transcript-pages';
import { createPhoneReader, phoneAsk, phoneCall, withoutAsked } from './phone-items';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-phone-'));
  file = path.join(dir, 's.jsonl');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const rec = (type: string, content: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ isSidechain: false, message: { role: type, content }, type, timestamp: '2026-12-01T00:00:00.000Z', ...extra });
const tool = (id: string, name: string, input: unknown) => rec('assistant', [{ type: 'tool_use', id, name, input }]);
const result = (id: string, content: string, toolUseResult?: unknown) =>
  rec('user', [{ type: 'tool_result', tool_use_id: id, content }], { toolUseResult });
const write = (...lines: string[]) => fs.writeFileSync(file, lines.join('\n') + '\n');
const read = (limit = 60) => createPhoneReader(16 * 1024 * 1024)(file, limit);

const questions = [{ header: 'Jam', question: 'Which jam?', multiSelect: false, options: [{ label: 'Plum', description: 'tart' }, { label: 'Fig', description: 'sweet' }] }];

describe('what the phone gets', () => {
  it('a running turn: progress, tool calls in one line, what was typed meanwhile', () => {
    write(
      rec('user', 'fix the build', { origin: { kind: 'human' } }),
      rec('assistant', [{ type: 'thinking', thinking: 'reading the log' }], { thinkingDisplay: 'updates' }),
      tool('a', 'Bash', { command: 'make' }),
      result('a', 'x'),
      tool('b', 'Read', { file_path: '/home/dev/acme/build.log' }),
      JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'and the docs', origin: { kind: 'human' } }, timestamp: '' }),
      tool('c', 'Grep', { pattern: 'error', path: '/home/dev/acme' }),
    );
    expect(read().items).toMatchObject([
      { kind: 'user', text: 'fix the build' },
      { kind: 'progress', text: 'reading the log' },
      { kind: 'tools', count: 2, summary: 'Bash, Read', calls: ['Bash make', 'Read build.log'] },
      { kind: 'user', text: 'and the docs', midTurn: true },
      { kind: 'tools', count: 1, calls: ['Grep error'] },
    ]);
  });

  it('never a tool result, file contents, a diff, real thinking, or a whole message from someone else', () => {
    write(
      rec('assistant', [{ type: 'thinking', thinking: 'SECRET thinking' }]),
      tool('a', 'Write', { file_path: '/home/dev/acme/key.txt', content: 'SECRET contents' }),
      result('a', 'SECRET result', { type: 'create', content: 'SECRET contents', structuredPatch: [] }),
      tool('b', 'Edit', { file_path: '/home/dev/acme/a.ts', old_string: 'SECRET old', new_string: 'SECRET new' }),
      result('b', 'ok', { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-SECRET old', '+SECRET new'] }] }),
      tool('c', 'Bash', { command: 'cat <<EOF > x\nSECRET heredoc\nEOF' }),
      rec('user', `first words ${'and more '.repeat(40)} SECRET end`, { origin: { kind: 'plugin', name: 'notes' } }),
      rec('user', '<local-command-stdout>Context usage\nSECRET table</local-command-stdout>'),
    );
    const wire = JSON.stringify(read());
    expect(wire).toContain('first words');
    expect(wire).toContain('Context usage');
    expect(wire).not.toContain('SECRET');
    expect(wire).not.toContain('/home/dev');
  });

  it('a question while it is open, answered, and turned down', () => {
    const ask = tool('q', 'AskUserQuestion', { questions });
    write(ask);
    expect(read().items).toMatchObject([{ kind: 'question', state: 'open', questions: [{ header: 'Jam', options: [{ label: 'Plum', chosen: false }, { label: 'Fig' }] }] }]);
    write(ask, result('q', 'answered', { questions, answers: { 'Which jam?': 'Fig' }, annotations: { 'Which jam?': { notes: 'small jar' } } }));
    expect(read().items).toMatchObject([{ state: 'answered', questions: [{ note: 'small jar', options: [{ chosen: false }, { chosen: true }] }] }]);
    write(ask, result('q', 'The user doesn’t want to proceed', 'Error'));
    expect(read().items).toMatchObject([{ state: 'unanswered' }]);
  });

  it('clips a long message and a long run', () => {
    write(rec('user', 'x'.repeat(9000)), ...Array.from({ length: 50 }, (_, i) => tool(`t${i}`, 'Bash', { command: `step ${i}` })));
    const [m, run] = read().items as any[];
    expect([m.text.length, m.truncated]).toEqual([8000, true]);
    expect([run.count, run.calls.length, run.calls[29]]).toEqual([50, 30, 'Bash step 49']);
  });
});

describe('createPhoneReader', () => {
  it('reads past long tool runs until there are enough items, and says when there is more', () => {
    const turn = (n: number) => [rec('user', `prompt ${n}`), ...Array.from({ length: 80 }, (_, i) => tool(`${n}-${i}`, 'Bash', { command: 'x' }))];
    write(...turn(1), ...turn(2), ...turn(3));
    expect(read(4)).toMatchObject({ hasMore: true, items: [{ text: 'prompt 2' }, { count: 80 }, { text: 'prompt 3' }, { count: 80 }] });
    expect(read(6)).toMatchObject({ hasMore: false });
    expect(read(6).items).toHaveLength(6);
  });

  it('does not read an unchanged file again, and does read one that grew', () => {
    const spy = vi.spyOn(pages, 'readTranscriptPage');
    const reader = createPhoneReader(1024 * 1024);
    write(rec('user', 'one'));
    const first = reader(file, 10);
    expect(reader(file, 10)).toBe(first);
    expect(spy).toHaveBeenCalledTimes(1);
    fs.appendFileSync(file, tool('a', 'Bash', { command: 'make' }) + '\n');
    expect(reader(file, 10).items).toHaveLength(2);
    expect(reader(file, 1).items).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('a run keeps its id while it grows, also when the byte limit cuts off its first calls', () => {
    const calls = (n: number) => Array.from({ length: n }, (_, i) => tool(`t${i}`, 'Bash', { command: `step ${i}` }));
    write(rec('user', 'go'), ...calls(100));
    const reader = createPhoneReader(4000);
    const [run] = reader(file, 10).items as any[];
    expect(run.count).toBeLessThan(100);
    fs.appendFileSync(file, calls(5).join('\n') + '\n');
    const [grown] = reader(file, 10).items as any[];
    expect(grown.calls.at(-1)).toBe('Bash step 4');
    expect(grown.id).toBe(run.id);
  });

  it('stops at its byte limit', () => {
    write(rec('user', 'early'), ...Array.from({ length: 200 }, () => JSON.stringify({ type: 'progress', pad: 'x'.repeat(200) })), rec('user', 'late'));
    expect(createPhoneReader(2000)(file, 10)).toMatchObject({ hasMore: false, items: [{ text: 'late' }] });
  });
});

describe('an open question the page can answer', () => {
  const ask = {
    id: 'a', nonce: 'b', startedMs: 1, expiresMs: 2,
    questions: [{ ...questions[0], hasPreviews: false, options: [{ label: 'x'.repeat(500), description: 'tart' }, { label: 'Fig', description: '' }] }],
  };

  it('stands once: not in the conversation and below it', () => {
    write(rec('user', 'go', { origin: { kind: 'human' } }), tool('q', 'AskUserQuestion', { questions }));
    const { items } = read();
    expect(items.map((i) => i.kind)).toEqual(['user', 'question']);
    expect(withoutAsked(items, ask).map((i) => i.kind)).toEqual(['user']);
    expect(withoutAsked(items, null)).toHaveLength(2);
    expect(withoutAsked(items, { ...ask, questions: [{ ...ask.questions[0], question: 'Another?' }] })).toHaveLength(2);
    // An answered one stays.
    write(tool('q', 'AskUserQuestion', { questions }), result('q', 'ok', { questions, answers: { 'Which jam?': 'Fig' } }));
    expect(withoutAsked(read().items, ask)).toHaveLength(1);
  });

  it('goes out short; the options keep their number', () => {
    const { questions: [q], id, nonce } = phoneAsk(ask);
    expect([id, nonce, q.options.length, q.options[0].label.length]).toEqual(['a', 'b', 2, 160]);
    expect(Object.keys(phoneAsk(ask))).toEqual(['id', 'nonce', 'questions']);
  });
});

it('the running call goes out without the folder it works in', () => {
  const call = (name: string, what: string) => phoneCall({ name, what, since: 5 });
  expect(call('Edit', '/home/dev/acme/src/a.ts')).toEqual({ name: 'Edit', what: 'a.ts', since: 5 });
  expect(call('Grep', 'foo in bar  in /home/dev/acme').what).toBe('foo in bar');
  expect(call('Bash', 'yarn test').what).toBe('yarn test');
});
