import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  deserializeEnrichment,
  ENRICHMENT_CACHE_VERSION,
  EnrichmentState,
  assistantTextOfLine,
  minePrRefs,
  readEnrichmentCacheFile,
  serializeEnrichment,
  writeEnrichmentCacheFile,
} from './enrichment-cache';

const state = (): EnrichmentState => ({
  fileState: new Map([
    ['a', { mtimeMs: 1, size: 10 }],
    ['b', { mtimeMs: 2, size: 20 }],
    ['gone', { mtimeMs: 3, size: 30 }],
  ]),
  titles: new Map([['a', 'title a']]),
  branches: new Map([['a', 'main']]),
  prLinks: new Map([
    ['a', { prNumber: 7, prUrl: 'https://github.com/o/r/pull/7' }],
  ]),
  recaps: new Map([['b', { text: 'next: ship', at: '2026-09-05T00:00:00Z' }]]),
  prRefs: new Map([
    ['a', ['o/r#7', '#8']],
    ['b', []],
  ]),
  readMarks: new Map([
    ['a', { at: 10, ino: 5, size: 10, mtimeMs: 1, tail: 'abc' }],
    ['b', { at: 0, ino: 6, size: 20, mtimeMs: 2, tail: 'none' }],
  ]),
  forkedFrom: new Map(),
});

describe('serializeEnrichment / deserializeEnrichment', () => {
  it('round-trips every field and omits empties', () => {
    const file = serializeEnrichment(state());
    expect(file.version).toBe(ENRICHMENT_CACHE_VERSION);
    expect(file.sessions.a).toEqual({
      mtimeMs: 1,
      size: 10,
      title: 'title a',
      branch: 'main',
      prLink: { prNumber: 7, prUrl: 'https://github.com/o/r/pull/7' },
      prRefs: ['o/r#7', '#8'],
      prRefsScannedBytes: 10,
      read: { at: 10, ino: 5, size: 10, mtimeMs: 1, tail: 'abc' },
    });
    expect(file.sessions.b).toEqual({
      mtimeMs: 2,
      size: 20,
      recap: { text: 'next: ship', at: '2026-09-05T00:00:00Z' },
    });
    const back = deserializeEnrichment(JSON.parse(JSON.stringify(file)));
    expect(back.fileState).toEqual(state().fileState);
    expect(back.titles).toEqual(state().titles);
    expect(back.branches).toEqual(state().branches);
    expect(back.prLinks).toEqual(state().prLinks);
    expect(back.recaps).toEqual(state().recaps);
    expect(back.prRefs).toEqual(new Map([['a', ['o/r#7', '#8']]]));
    expect(back.readMarks).toEqual(new Map([['a', { at: 10, ino: 5, size: 10, mtimeMs: 1, tail: 'abc' }]]));
  });

  it('keeps a /branch parent, and "not a copy" as an answer of its own (#142 C1)', () => {
    const s = state();
    s.forkedFrom.set('a', '11111111-2222-4333-8444-555555555555');
    s.forkedFrom.set('b', '');
    const file = serializeEnrichment(s);
    expect(file.sessions.a.forkedFrom).toBe('11111111-2222-4333-8444-555555555555');
    // '' is written: it spares the next launch a read of b's head.
    expect(file.sessions.b.forkedFrom).toBe('');
    // gone has no answer yet: absent, so it is read.
    expect('forkedFrom' in file.sessions.gone).toBe(false);
    const back = deserializeEnrichment(JSON.parse(JSON.stringify(file)));
    expect(back.forkedFrom).toEqual(new Map([['a', '11111111-2222-4333-8444-555555555555'], ['b', '']]));
  });

  it('drops a forkedFrom that is not a session id, or is the session itself', () => {
    const id = '11111111-2222-4333-8444-555555555555';
    const back = deserializeEnrichment({
      version: ENRICHMENT_CACHE_VERSION,
      sessions: {
        x: { mtimeMs: 1, size: 1, forkedFrom: 'not-an-id' },
        y: { mtimeMs: 1, size: 1, forkedFrom: 42 },
        [id]: { mtimeMs: 1, size: 1, forkedFrom: id },
        z: { mtimeMs: 1, size: 1 },
      },
    });
    expect(back.forkedFrom.size).toBe(0);
  });

  it('prunes sessions outside `keep`, so deleted sessions leave the cache', () => {
    const file = serializeEnrichment(state(), new Set(['a', 'b']));
    expect(Object.keys(file.sessions).sort()).toEqual(['a', 'b']);
  });

  it('starts cold on a version mismatch, a non-object, or a malformed entry', () => {
    expect(deserializeEnrichment(null).fileState.size).toBe(0);
    expect(deserializeEnrichment('x').fileState.size).toBe(0);
    expect(
      deserializeEnrichment({
        version: 99,
        sessions: { a: { mtimeMs: 1, size: 1 } },
      }).fileState.size,
    ).toBe(0);
    const partial = deserializeEnrichment({
      version: ENRICHMENT_CACHE_VERSION,
      sessions: {
        ok: {
          mtimeMs: 1,
          size: 1,
          title: 'x',
          prLink: { prNumber: 'no', prUrl: 'u' },
          prRefs: ['#1', 2, ''],
          prRefsScannedBytes: 'many',
        },
        // A cursor past the file, or not a whole byte, cannot be resumed from.
        tooFar: { mtimeMs: 1, size: 10, prRefsScannedBytes: 11 },
        fractional: { mtimeMs: 1, size: 10, prRefsScannedBytes: 2.5 },
        atEnd: { mtimeMs: 1, size: 10, prRefsScannedBytes: 10 },
        badMark: { mtimeMs: 1, size: 10, prRefsScannedBytes: 10, read: { at: 11, ino: 1, size: 10, mtimeMs: 1, tail: 'x' } },
        bad: { mtimeMs: 'one', size: 1 },
        alsoBad: null,
      },
    });
    expect([...partial.fileState.keys()]).toEqual([
      'ok',
      'tooFar',
      'fractional',
      'atEnd',
      'badMark',
    ]);
    expect(partial.titles.get('ok')).toBe('x');
    expect(partial.prLinks.has('ok')).toBe(false);
    expect(partial.prRefs.get('ok')).toEqual(['#1']);
    expect(partial.readMarks.has('ok')).toBe(false);
    expect(partial.readMarks.has('tooFar')).toBe(false);
    expect(partial.readMarks.has('fractional')).toBe(false);
    // Written by an older version: no word on the text before it, so never gone on from.
    expect(partial.readMarks.get('atEnd')).toEqual({ at: 10, ino: 0, size: 10, mtimeMs: 1, tail: '' });
    // A mark that makes no sense falls back to that as well.
    expect(partial.readMarks.get('badMark')).toMatchObject({ at: 10, tail: '' });
  });
});

describe('minePrRefs', () => {
  // Record shapes copied from a real transcript (2026-09-05): an assistant
  // record carries `message` BEFORE its top-level `type`, and the message
  // has its own `"type":"message"`; a user record has `type` first.
  const assistant = (content: unknown) =>
    JSON.stringify({
      parentUuid: '1e20089d',
      isSidechain: false,
      message: {
        model: 'claude-fable-5',
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content,
      },
      requestId: 'req_1',
      type: 'assistant',
      uuid: 'u1',
      timestamp: '2026-09-05T00:00:00Z',
    });
  const user = (content: unknown) =>
    JSON.stringify({
      parentUuid: '137369c9',
      isSidechain: false,
      type: 'user',
      message: { role: 'user', content },
      uuid: 'u2',
    });

  it('reads only assistant records and canonicalises each form, lowercased and deduplicated', () => {
    const text = [
      user('see #1 and https://github.com/o/r/pull/2'),
      assistant([
        { type: 'thinking', thinking: 'maybe #99', signature: 'x' },
        {
          type: 'text',
          text: 'opened #3, https://GitHub.com/Grimmerk/CodeV/Pull/147, o/r#5, again #3',
        },
      ]),
      user([
        {
          type: 'tool_result',
          content: 'o/r#6 listed by gh; "type":"assistant" quoted',
        },
      ]),
      assistant([
        {
          type: 'tool_use',
          name: 'Bash',
          input: { command: 'gh pr view 7 (#7)' },
        },
      ]),
      '{"type":"system","subtype":"away_summary","content":"recap mentions #8"}',
      'not json at all #10',
    ].join('\n');
    expect(minePrRefs(text)).toEqual([
      '#3',
      'grimmerk/codev#147',
      'o/r#5',
      '#7',
    ]);
  });

  it('skips what `seen` already holds and reports only the new ones, in order', () => {
    const seen = new Set(['#3']);
    expect(minePrRefs(assistant('#3 then #4'), seen)).toEqual(['#4']);
    expect([...seen]).toEqual(['#3', '#4']);
  });

  it('never reads a bare number, an HTML entity, a leading zero, a hex-looking anchor, or a paste marker', () => {
    expect(
      minePrRefs(
        assistant(
          '15980 and &#38; and #0 and #012 and a#9 and x/y#1a and [Image #4] but #5',
        ),
      ),
    ).toEqual(['#5']);
  });

  // The matcher had these boundaries and the miner did not: `#147abc` was
  // persisted as `#147`, and `notgithub.com/…/pull/9` as `o/r#9`.
  // Every invalid form carries its own number, so a boundary that stops
  // working shows up as an extra entry rather than being masked by a valid
  // mention of the same number.
  it('applies the same right-side and host boundaries as the query matcher', () => {
    expect(
      minePrRefs(
        assistant(
          '#141abc #142_x /pull/143abc o/r#144abc https://notgithub.com/o/r/pull/145 https://evil.github.com/o/r/pull/146 not_github.com/o/r/pull/147 https://example.com/github.com/o/r/pull/148 then #151, and https://github.com/o/r/pull/152 and https://www.github.com/o/r/issues/153',
        ),
      ),
    ).toEqual(['#151', 'o/r#152', 'o/r#153']);
  });

  // #155: a tool input with a newline before `owner/repo#N`. The record
  // line is built with JSON.stringify, as Claude Code writes it, so the
  // newline is the two characters `\` `n` on disk. Re-stringifying the
  // parsed input put that `n` in front of the owner (`nacme/…`).
  it('mines a clean owner after a newline in a tool input, and never glues a letter onto an owner', () => {
    const line = assistant([
      {
        type: 'tool_use',
        name: 'Bash',
        input: {
          command: 'gh issue comment 1 --body "see\nacme/service#4242"',
          nested: { list: ['x\nacme/other#7'] },
        },
      },
    ]);
    expect(line).toContain('\\nacme/service#4242');
    expect(minePrRefs(line)).toEqual(['acme/service#4242', 'acme/other#7']);
    // The left boundary (the matcher's): an owner never starts inside a
    // longer name or path, so no tail of one is read as a reference.
    expect(
      minePrRefs(assistant('p/acme/z#8, x.acme/y#6, _acme/q#9, (acme/ok#5)')),
    ).toEqual(['acme/ok#5']);
  });

  it('assistantTextOfLine joins text and tool inputs, and rejects everything else', () => {
    expect(
      assistantTextOfLine(
        assistant([
          { type: 'text', text: 'a' },
          { type: 'tool_use', input: { command: 'b' } },
          { type: 'thinking', thinking: 'c' },
        ]),
      ),
    ).toBe('a\nb');
    expect(assistantTextOfLine(assistant('plain'))).toBe('plain');
    expect(assistantTextOfLine(user('"type":"assistant"'))).toBeNull();
    expect(assistantTextOfLine('{"type":"assistant"')).toBeNull();
    expect(assistantTextOfLine('')).toBeNull();
  });
});

describe('enrichment cache file layer', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-enrich-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes and reads back; a missing or corrupt file is a cold start', () => {
    const file = path.join(dir, 'enrichment-cache.json');
    expect(readEnrichmentCacheFile(file).fileState.size).toBe(0);
    writeEnrichmentCacheFile(file, state(), new Set(['a']));
    const back = readEnrichmentCacheFile(file);
    expect([...back.fileState.keys()]).toEqual(['a']);
    expect(back.titles.get('a')).toBe('title a');
    fs.writeFileSync(file, '{not json');
    expect(readEnrichmentCacheFile(file).fileState.size).toBe(0);
  });
});
