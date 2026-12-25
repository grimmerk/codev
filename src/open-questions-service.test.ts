import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createQuestionsReader } from './open-questions-service';

let dir: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-questions-'));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let ids = 0;
const line = (o: object) => `${JSON.stringify(o)}\n`;
const human = (text = 'go on') => line({ type: 'user', turnOrigin: 'human', origin: { kind: 'human' }, message: { content: text } });
const woken = () => line({ type: 'user', turnOrigin: 'scheduled', message: { content: 'tick' } });
const says = (text: string) =>
  line({ type: 'assistant', timestamp: '2026-12-22T10:00:00.000Z', message: { id: `m${ids++}`, stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
const tool = (size: number) =>
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(size) }] } });
const file = (name: string, ...lines: string[]) => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, lines.join(''));
  return f;
};
const quotes = async (read: ReturnType<typeof createQuestionsReader>, f: string) => (await read(f)).map((q) => q.quote);

describe('createQuestionsReader', () => {
  it('finds what was asked since the user wrote, over many slices', async () => {
    const f = file('a.jsonl', says('Shall I drop the old table?'), human(), says('Shall I open the PR now?'), woken(), tool(5000), tool(5000), tool(5000), says('CI is green.'));
    expect(await quotes(createQuestionsReader(undefined, 3000), f)).toEqual(['Shall I open the PR now?']);
  });

  it('lets other work go between two slices', async () => {
    const f = file('b.jsonl', human(), says('Shall I open the PR now?'), ...Array.from({ length: 20 }, () => tool(2000)));
    let turns = 0;
    const count = setInterval(() => turns++, 0);
    const immediate = () => setImmediate(() => { turns++; if (turns < 1000) immediate(); });
    immediate();
    await createQuestionsReader(undefined, 2000)(f);
    clearInterval(count);
    expect(turns).toBeGreaterThan(5);
    turns = 1000;
  });

  it('stops at a message too long to parse, but not at a tool result', async () => {
    const long = (text: string) => line({ type: 'user', turnOrigin: 'human', message: { content: text + 'x'.repeat(5 * 1024 * 1024) } });
    const read = createQuestionsReader(64 * 1024 * 1024);
    expect(await quotes(read, file('c.jsonl', says('Shall I drop the old table?'), long('see the picture'), says('Shall I open the PR now?')))).toEqual(['Shall I open the PR now?']);
    expect(await quotes(read, file('d.jsonl', human(), says('Shall I drop the old table?'), tool(5 * 1024 * 1024), says('Shall I open the PR now?')))).toHaveLength(2);
  });

  it('reads again only when the file has grown, and sees the answer then', async () => {
    const f = file('e.jsonl', human(), says('Shall I open the PR now?'));
    const read = createQuestionsReader();
    const first = await read(f);
    expect(first).toHaveLength(1);
    expect(await read(f)).toBe(first);
    fs.appendFileSync(f, human('yes'));
    expect(await read(f)).toEqual([]);
  });

  it('gives up after its limit', async () => {
    const f = file('g.jsonl', human(), says('Shall I open the PR now?'), tool(20000));
    expect(await quotes(createQuestionsReader(10000, 2000), f)).toEqual([]);
  });

  it('rejects for a file that is gone', async () => {
    await expect(createQuestionsReader()(path.join(dir, 'none.jsonl'))).rejects.toThrow();
  });
});
