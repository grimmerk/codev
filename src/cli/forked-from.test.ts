import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FORKED_FROM_HEAD_BYTES,
  parseForkedFromHead,
  readForkedFrom,
  readForkedFromAsync,
} from './forked-from';

// Synthetic ids. The record shape is that of a real copied line (key order
// as Claude Code writes it, compact JSON, `forkedFrom` last); the content is
// invented.
const CHILD = 'aaaaaaaa-1111-4111-8111-111111111111';
const PARENT = 'bbbbbbbb-2222-4222-8222-222222222222';
const ROOT = 'cccccccc-3333-4333-8333-333333333333';

const line = (sessionId: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: 'user',
    message: { role: 'user', content: 'hello' },
    uuid: 'dddddddd-4444-4444-8444-444444444444',
    timestamp: '2026-12-10T00:00:00.000Z',
    entrypoint: 'cli',
    cwd: '/tmp/project',
    sessionId,
    version: '2.1.300',
    ...over,
  });

const copied = (from: string) =>
  line(CHILD, { forkedFrom: { sessionId: from, messageUuid: 'eeeeeeee-5555-4555-8555-555555555555' } });

describe('parseForkedFromHead', () => {
  it('finds the parent of a /branch copy', () => {
    expect(parseForkedFromHead(`${copied(PARENT)}\n${copied(PARENT)}\n`)).toBe(PARENT);
  });

  it('takes the FIRST mark: a child of a child names its own parent at the head', () => {
    expect(parseForkedFromHead(`${copied(PARENT)}\n${copied(ROOT)}\n`)).toBe(PARENT);
  });

  it('finds it below a first line that is not a copied message', () => {
    const title = JSON.stringify({ type: 'custom-title', customTitle: 'x', sessionId: CHILD });
    expect(parseForkedFromHead(`${title}\n${copied(PARENT)}\n`)).toBe(PARENT);
  });

  it('says "not a copy" for a whole line without the mark', () => {
    expect(parseForkedFromHead(`${line(ROOT)}\n`)).toBe('');
  });

  it('is not fooled by a message that quotes such a line', () => {
    // Pasted into a prompt, the record is a JSON string: its quotes are escaped.
    const quoted = line(ROOT, { message: { role: 'user', content: copied(PARENT) } });
    expect(quoted).toContain('forkedFrom');
    expect(parseForkedFromHead(`${quoted}\n`)).toBe('');
  });

  it('cannot tell yet from an empty head or one cut inside its first line', () => {
    expect(parseForkedFromHead('')).toBeNull();
    expect(parseForkedFromHead(line(ROOT).slice(0, 40))).toBeNull();
  });
});

describe('readForkedFrom / readForkedFromAsync', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-forked-from-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, text: string) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    return file;
  };

  it('reads the parent from a child transcript, sync and async alike', async () => {
    const big = 'x'.repeat(200 * 1024);
    // A long transcript: the mark is at the head, the rest is never read.
    const file = write('child.jsonl', `${copied(PARENT)}\n${line(CHILD, { pad: big })}\n`);
    expect(readForkedFrom(file)).toBe(PARENT);
    expect(await readForkedFromAsync(file)).toBe(PARENT);
  });

  it('says "not a copy" for a root transcript', async () => {
    const file = write('root.jsonl', `${line(ROOT)}\n${line(ROOT)}\n`);
    expect(readForkedFrom(file)).toBe('');
    expect(await readForkedFromAsync(file)).toBe('');
  });

  it('reads only the head', async () => {
    // A mark past the head is not looked for: the head held whole lines.
    const pad = line(ROOT, { pad: 'y'.repeat(FORKED_FROM_HEAD_BYTES) });
    const file = write('late.jsonl', `${line(ROOT)}\n${pad}\n${copied(PARENT)}\n`);
    expect(readForkedFrom(file)).toBe('');
    expect(await readForkedFromAsync(file)).toBe('');
  });

  it('has no answer for a file it cannot read', async () => {
    const missing = path.join(dir, 'missing.jsonl');
    expect(readForkedFrom(missing)).toBeNull();
    expect(await readForkedFromAsync(missing)).toBeNull();
  });
});
