/**
 * last-assistant.ts must answer what the shell pipeline it replaced
 * answered — `tail -n 100 <file> | grep '"type":"assistant"' | tail -1`,
 * then the last non-empty text block — and keep that answer only while the
 * file is unchanged. Record shapes follow real transcript lines (`message`
 * before the top-level `type`); every value is invented.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SHELL } from './cli/shell-line';
import {
  assistantTextOf,
  createLastAssistantReader,
  findLastAssistantLine,
} from './last-assistant';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-last-asst-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const assistant = (...texts: string[]) =>
  JSON.stringify({
    parentUuid: 'p',
    message: {
      role: 'assistant',
      type: 'message',
      content: [
        { type: 'thinking', thinking: 'hm' },
        ...texts.map((text) => ({ type: 'text', text })),
      ],
    },
    type: 'assistant',
    uuid: 'u',
  });
const user = (text: string) =>
  JSON.stringify({ parentUuid: 'p', message: { role: 'user', content: text }, type: 'user' });
// A tool result whose text quotes an assistant record: the marker inside a user line.
const quoting = () =>
  JSON.stringify({
    message: { role: 'user', content: [{ type: 'tool_result', content: '{"type":"assistant"}' }] },
    type: 'user',
  });
const userTextQuoting = (text: string) =>
  JSON.stringify({ message: { content: [{ type: 'text', text }] }, note: '"type":"assistant"', type: 'user' });

/** What the replaced pipeline answered for `file`. Four programs: only where they themselves are asked. */
const pipelineAnswer = (file: string): string => {
  const out = execFileSync(
    SHELL,
    ['-c', `tail -n 100 "$1" | grep '"type":"assistant"' | tail -1; true`, 'sh', file],
    { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 },
  );
  return out.trim() ? assistantTextOf(out.trim()) : '';
};

/** The same in plain words, for many files. That it is the same is checked below. */
const plainAnswer = (file: string): string => {
  const lines = fs.readFileSync(file, 'utf-8').replace(/\n$/, '').split('\n').slice(-100);
  const line = lines.filter((l) => l.includes('"type":"assistant"')).pop();
  return line ? assistantTextOf(line) : '';
};

const inProcess = (file: string, chunk?: number, maxScan?: number): string => {
  const line = findLastAssistantLine(file, chunk, maxScan);
  if (line === 'fallback') return 'FALLBACK';
  return line ? assistantTextOf(line) : '';
};

describe('findLastAssistantLine + assistantTextOf', () => {
  it('answers what the pipeline answers, over random transcripts', () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let n = 0; n < 60; n++) {
      const count = Math.floor(rand() * 260);
      const lines: string[] = [];
      for (let i = 0; i < count; i++) {
        const r = rand();
        if (r < 0.2) lines.push(assistant(`answer ${n}.${i} ✓ 測試`));
        else if (r < 0.25) lines.push(assistant('   ')); // no text worth showing
        else if (r < 0.3) lines.push(assistant('first', 'second'));
        else if (r < 0.35) lines.push(quoting());
        else if (r < 0.38) lines.push(userTextQuoting(`user says ${i}`));
        else if (r < 0.4) lines.push(`{"type":"assistant", broken json ${i}`);
        else lines.push(user(`prompt ${i} ${'x'.repeat(Math.floor(rand() * 3000))}`));
      }
      const trailingNewline = rand() < 0.8;
      const file = path.join(tmp, `t${n}.jsonl`);
      fs.writeFileSync(file, lines.join('\n') + (trailingNewline && lines.length ? '\n' : ''));
      // Small chunks, so lines cross chunk boundaries.
      const chunk = 1 + Math.floor(rand() * 5000);
      expect(inProcess(file, chunk)).toBe(plainAnswer(file));
      if (n % 20 === 0) expect(plainAnswer(file)).toBe(pipelineAnswer(file));
    }
  }, 60_000);

  it('takes the last text block that is not blank, as the old code did', () => {
    expect(assistantTextOf(assistant('first', 'second'))).toBe('second');
    expect(assistantTextOf(assistant('kept', '  \n '))).toBe('kept');
    expect(assistantTextOf(assistant('  padded  '))).toBe('padded');
    expect(assistantTextOf(user('a prompt'))).toBe('');
    expect(assistantTextOf('{"type":"assistant"')).toBe('');
  });

  it('looks at the last 100 lines only', () => {
    const file = path.join(tmp, 'old.jsonl');
    const lines = [assistant('too old'), ...Array.from({ length: 100 }, (_, i) => user(`u${i}`))];
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    expect(inProcess(file)).toBe('');
    expect(pipelineAnswer(file)).toBe('');
    fs.writeFileSync(file, `${lines.slice(1).join('\n')}\n`.replace(user('u0'), assistant('just in')));
    expect(inProcess(file)).toBe('just in');
    expect(pipelineAnswer(file)).toBe('just in');
  });

  it('hands a search past its byte budget back to the pipeline', () => {
    const file = path.join(tmp, 'big.jsonl');
    fs.writeFileSync(file, `${assistant('before the big result')}\n${user('y'.repeat(50_000))}\n`);
    expect(inProcess(file, 4096, 20_000)).toBe('FALLBACK');
    expect(inProcess(file, 4096, 200_000)).toBe('before the big result');
  });

  it('an empty file has no answer', () => {
    const file = path.join(tmp, 'empty.jsonl');
    fs.writeFileSync(file, '');
    expect(inProcess(file)).toBe('');
  });
});

describe('createLastAssistantReader', () => {
  it('keeps an answer while the file is unchanged, and reads again when it changes', async () => {
    const file = path.join(tmp, 's.jsonl');
    fs.writeFileSync(file, `${assistant('one')}\n`);
    // A whole second, so that setting it again gives the same mtime exactly.
    const mtime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    fs.utimesSync(file, mtime, mtime);
    const reader = createLastAssistantReader();
    expect(await reader.read(file)).toBe('one');
    // Other bytes, same size, same modification time: the kept answer
    // stands (this is what makes an unchanged transcript cost one stat).
    fs.writeFileSync(file, `${assistant('two')}\n`);
    fs.utimesSync(file, mtime, mtime);
    expect(await reader.read(file)).toBe('one');
    // A new modification time is a change.
    const later = new Date(mtime.getTime() + 5000);
    fs.utimesSync(file, later, later);
    expect(await reader.read(file)).toBe('two');
    // So is a new size.
    fs.appendFileSync(file, `${assistant('three')}\n`);
    fs.utimesSync(file, later, later);
    expect(await reader.read(file)).toBe('three');
  });

  it('a missing file is no answer, and forgets what was kept', async () => {
    const file = path.join(tmp, 'gone.jsonl');
    const reader = createLastAssistantReader();
    expect(await reader.read(file)).toBe('');
    fs.writeFileSync(file, `${assistant('here')}\n`);
    const mtime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    fs.utimesSync(file, mtime, mtime);
    expect(await reader.read(file)).toBe('here');
    fs.rmSync(file);
    expect(await reader.read(file)).toBe('');
    fs.writeFileSync(file, `${assistant('back')}\n`);
    fs.utimesSync(file, mtime, mtime);
    expect(await reader.read(file)).toBe('back');
  });

  it('uses the pipeline when the in-process search gives up', async () => {
    const file = path.join(tmp, 'huge.jsonl');
    // More than MAX_SCAN_BYTES (8 MB) after the last assistant line.
    fs.writeFileSync(file, `${assistant('far back')}\n${user('z'.repeat(9 * 1024 * 1024))}\n`);
    const asked: string[] = [];
    const reader = createLastAssistantReader({
      pipeline: async (f) => {
        asked.push(f);
        return `${assistant('from the pipeline')}\n`;
      },
    });
    expect(await reader.read(file)).toBe('from the pipeline');
    expect(asked).toEqual([file]);
  });

  it('a pipeline without an answer keeps the last text, and is asked again', async () => {
    const file = path.join(tmp, 'huge2.jsonl');
    fs.writeFileSync(file, `${assistant('near')}\n`);
    const answers = [null, `${assistant('from the pipeline')}\n`];
    const reader = createLastAssistantReader({ pipeline: async () => answers.shift() ?? null });
    expect(await reader.read(file)).toBe('near');
    fs.appendFileSync(file, `${user('z'.repeat(9 * 1024 * 1024))}\n`);
    expect(await reader.read(file)).toBe('near');
    expect(await reader.read(file)).toBe('from the pipeline');
  });
});
