import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SHELL } from './cli/shell-line';
import { createLineCounter, firstLines, lastLines } from './transcript-ends';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-ends-'));
  file = path.join(dir, 't.jsonl');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const WORD = '"type":"user"';
/** A repeatable random number below `n`. */
const dice = (seed: number) => (n: number) =>
  (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;

/** The answers in the simplest words. That these are the programs' answers is a test of its own. */
const plain = {
  first: (b: Buffer, lines: number, max: number) => {
    const all = b.toString('latin1').split(/(?<=\n)/);
    return Buffer.from(all.slice(0, lines).join(''), 'latin1').subarray(0, max);
  },
  last: (b: Buffer, lines: number, max: number) => {
    const all = b.toString('latin1').split(/(?<=\n)/);
    const text = Buffer.from(all.slice(-lines).join(''), 'latin1');
    return text.subarray(Math.max(0, text.length - max));
  },
  count: (b: Buffer) =>
    b.toString('utf-8').split('\n').filter((l) => l.includes(WORD)).length,
};

/** Lines of all lengths, some with the word once or twice, some empty, now and then one longer than what is read at once. */
const transcript = (seed: number): Buffer => {
  const roll = dice(seed);
  const lines = Array.from({ length: roll(160) }, (_, i) => {
    const size = roll(150) === 0 ? 70_000 : [0, 5, 80, 900][roll(4)];
    const fill = '測✓x'.repeat(Math.ceil(size / 7));
    return [fill, `${WORD}${fill}`, `${fill}${WORD}`, `${WORD} ${i} ${WORD}`][roll(4)];
  });
  return Buffer.from(lines.join('\n') + (roll(4) ? '\n' : ''));
};

describe('the ends of a transcript, and how many lines hold a word', () => {
  it('are right for many random files', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const data = transcript(seed);
      fs.writeFileSync(file, data as unknown as Uint8Array);
      const [lines, max] = [1 + (seed % 120), seed % 3 ? 1_000_000 : 1 + seed * 997];
      const of = `file ${seed}, ${lines} lines, ${max} bytes`;
      expect(await firstLines(file, lines, max), of).toBe(plain.first(data, lines, max).toString('utf-8'));
      expect(await lastLines(file, lines, max), of).toBe(plain.last(data, lines, max).toString('utf-8'));
      expect(await createLineCounter(WORD)(file), of).toBe(plain.count(data));
    }
  });

  // One shell for all of it: a dozen processes, which a busy machine starts slowly.
  it('are what head, tail and grep say', { timeout: 60_000 }, async () => {
    const files = [3, 9].map((seed) => {
      const f = path.join(dir, `${seed}.jsonl`);
      fs.writeFileSync(f, transcript(seed) as unknown as Uint8Array);
      return f;
    });
    const line = `for f; do
      head -n 20 "$f" | head -c 9000 > "$f.head"
      tail -n 100 "$f" | tail -c 9000 > "$f.tail"
      grep -c '${WORD}' "$f" > "$f.count"
    done; true`;
    execFileSync(SHELL, ['-c', line, 'sh', ...files]);
    for (const f of files) {
      const said = (what: string) => fs.readFileSync(`${f}.${what}`, 'utf-8');
      expect(await firstLines(f, 20, 9000)).toBe(said('head'));
      expect(await lastLines(f, 100, 9000)).toBe(said('tail'));
      expect(await createLineCounter(WORD)(f)).toBe(Number(said('count')));
    }
  });

  it('of an empty file are empty, and of one that cannot be read there are none', async () => {
    fs.writeFileSync(file, '');
    expect(await firstLines(file, 20, 100)).toBe('');
    expect(await lastLines(file, 20, 100)).toBe('');
    expect(await createLineCounter(WORD)(file)).toBe(0);
    fs.rmSync(file);
    await expect(firstLines(file, 20, 100)).rejects.toThrow('ENOENT');
    await expect(lastLines(file, 20, 100)).rejects.toThrow('ENOENT');
    await expect(createLineCounter(WORD)(file)).rejects.toThrow('ENOENT');
  });
});

it('what is no file gives no answer, instead of a wait without end', async () => {
  execFileSync('/usr/bin/mkfifo', [file]);
  await expect(firstLines(file, 20, 100)).rejects.toThrow('not a file');
  await expect(lastLines(dir, 20, 100)).rejects.toThrow('not a file');
}, 60_000);

describe('createLineCounter: a file that grows', () => {
  it('counts what is added, wherever the pieces were cut', async () => {
    const data = transcript(12).subarray(0, 60_000);
    const roll = dice(5);
    const count = createLineCounter(WORD);
    fs.writeFileSync(file, '');
    for (let at = 0; at < data.length; ) {
      const end = Math.min(data.length, at + 1 + roll(1500));
      fs.appendFileSync(file, data.subarray(at, end) as unknown as Uint8Array);
      at = end;
      expect(await count(file)).toBe(plain.count(data.subarray(0, at)));
    }
  });

  it('reads only what is new', async () => {
    const count = createLineCounter(WORD);
    // Longer than the text that is compared (transcript-mark.ts).
    const end = `${'end '.repeat(1100)}\n`;
    fs.writeFileSync(file, `${WORD}\n${WORD}\n${end}`);
    expect(await count(file)).toBe(2);
    // Changed far before its end, which no transcript is: that part is not read again.
    const other = '-'.repeat(WORD.length);
    fs.writeFileSync(file, `${other}\n${other}\n${end}${WORD}\n`);
    expect(await count(file)).toBe(3);
  });

  it('begins again when the last lines were taken back and others written', async () => {
    const count = createLineCounter(WORD);
    const record = (id: number) => `{${WORD},"id":"${id}"}\n`;
    fs.writeFileSync(file, record(1) + record(2) + record(3));
    expect(await count(file)).toBe(3);
    fs.truncateSync(file, record(1).length);
    fs.appendFileSync(file, `{"id":"no word, and long enough to pass the old end of the file"}\n${record(4)}`);
    expect(await count(file)).toBe(2);
  });

  it('begins again for a file that was replaced, or got shorter', async () => {
    const count = createLineCounter(WORD);
    fs.writeFileSync(file, `${WORD}\n`.repeat(5));
    expect(await count(file)).toBe(5);
    fs.writeFileSync(file, `${WORD}\n`);
    expect(await count(file)).toBe(1);
    fs.writeFileSync(`${file}.new`, `x\n`.repeat(50));
    fs.renameSync(`${file}.new`, file);
    expect(await count(file)).toBe(0);
  });
});
