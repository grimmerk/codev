import { describe, expect, it } from 'vitest';

import type { FullTextSnippet } from './cli/full-text-view';
import {
  displaySnippet,
  itemAtOffset,
  itemAtTime,
  jumpOf,
  pickResultSnippets,
  plainMatchLabel,
  promptJump,
  snippetKindLabel,
} from './search-result-snippets';

const sn = (over: Partial<FullTextSnippet>): FullTextSnippet => ({
  role: 'assistant',
  timestamp: '2026-11-02T10:00:00.000Z',
  score: 1,
  text: 'fixed the retry loop',
  highlights: [[10, 15]],
  ...over,
});

describe('snippetKindLabel', () => {
  it('names who said a message, and where a link was', () => {
    expect(snippetKindLabel(sn({ role: 'user' }))).toBe('you said');
    expect(snippetKindLabel(sn({}))).toBe('claude said');
    expect(snippetKindLabel(sn({ field: 'link', role: 'tool_result' }))).toBe('link · tool result');
    expect(snippetKindLabel(sn({ field: 'link', role: 'tool_use' }))).toBe('link · tool call');
    expect(snippetKindLabel(sn({ field: 'link', role: 'other' }))).toBe('link · other');
  });
});

describe('pickResultSnippets', () => {
  it('keeps the best ones, drops repeats of the same text from the same place', () => {
    const a = sn({ text: 'a' });
    const got = pickResultSnippets([a, sn({ text: 'a', offset: 9 }), sn({ text: 'b' }), sn({ text: 'c' })], 2);
    expect(got.map((s) => s.text)).toEqual(['a', 'b']);
    // The same link pasted by you and returned by a tool: two reasons.
    const two = pickResultSnippets([sn({ field: 'link', role: 'user', text: 'k' }), sn({ field: 'link', role: 'tool_result', text: 'k' })], 3);
    expect(two).toHaveLength(2);
  });

  it('shows both kinds when the result mixes text and link hits', () => {
    const text = [sn({ text: 't1' }), sn({ text: 't2' }), sn({ text: 't3' })];
    const link = sn({ field: 'link', text: 'gh:acme/app#12' });
    expect(pickResultSnippets([...text, link], 3).map((s) => s.text)).toEqual(['t1', 't2', 'gh:acme/app#12']);
    // One line only: the best, whatever its kind.
    expect(pickResultSnippets([...text, link], 1).map((s) => s.text)).toEqual(['t1']);
    expect(pickResultSnippets(text, 0)).toEqual([]);
  });
});

describe('displaySnippet', () => {
  const fmt = (ms: number) => new Date(ms).toISOString();
  it('turns canonical keys back into names and highlights them whole', () => {
    const d = displaySnippet(
      sn({ field: 'link', text: 'slack:c045abcde/1762179394.216534  gh:acme/app#12', highlights: [[0, 33], [40, 42]] }),
      fmt,
    );
    expect(d.text).toBe('Slack C045ABCDE · 2025-11-03T14:16:34.216Z  acme/app#12');
    expect(d.highlights.map(([a, b]) => d.text.slice(a, b))).toEqual([
      'Slack C045ABCDE · 2025-11-03T14:16:34.216Z',
      'acme/app#12',
    ]);
  });

  it('leaves written links and text snippets as they are', () => {
    const link = sn({ field: 'link', text: 'github.com/acme/app/pull/12  example.com/x', highlights: [[0, 5]] });
    const d = displaySnippet(link, fmt);
    expect(d.text).toBe(link.text);
    expect(d.highlights).toEqual([[0, 'github.com/acme/app/pull/12'.length]]);
    const text = sn({});
    expect(displaySnippet(text, fmt)).toEqual({ text: text.text, highlights: text.highlights });
  });
});

describe('jumpOf', () => {
  it('jumps to the line and finds the highlighted words of a message', () => {
    expect(jumpOf(sn({ offset: 120 }))).toEqual({ offset: 120, find: 'retry' });
  });

  it('jumps to a link line without a Find term (the key is normalised)', () => {
    expect(jumpOf(sn({ field: 'link', offset: 7, text: 'slack:c1/1.2', highlights: [[0, 12]] }))).toEqual({ offset: 7 });
  });

  it('cannot jump without an offset (an older index binary)', () => {
    expect(jumpOf(sn({}))).toBeNull();
    expect(jumpOf(sn({ offset: -1 }))).toBeNull();
  });
});

describe('itemAtOffset', () => {
  const ids = ['100:t', '250:0', '250:1', '400:t'];
  it('lands on the last item at or before the line', () => {
    expect(itemAtOffset(ids, 250)).toBe('250:1');
    // A tool result's own line renders no item: the call before it is shown.
    expect(itemAtOffset(ids, 300)).toBe('250:1');
    expect(itemAtOffset(ids, 100)).toBe('100:t');
  });

  it('is null when every loaded item is after the line', () => {
    expect(itemAtOffset(ids, 99)).toBeNull();
    expect(itemAtOffset([], 5)).toBeNull();
  });
});

describe('plain-search lines', () => {
  it('use the full-text names for the same ideas', () => {
    expect(plainMatchLabel('prompt')).toBe(snippetKindLabel({ role: 'user' }));
    expect(plainMatchLabel('assistant')).toBe(snippetKindLabel({ role: 'assistant' }));
    expect(plainMatchLabel('reply')).toBe('claude said');
    expect(plainMatchLabel('path')).toBe('path');
  });

  it('jump by the prompt time, with the first word in Find', () => {
    expect(promptJump(1000, ['retry', 'loop'])).toEqual({ at: 1000, find: 'retry' });
    expect(promptJump(1000, [])).toEqual({ at: 1000 });
    expect(promptJump(0, ['retry'])).toBeNull();
  });
});

describe('itemAtTime', () => {
  const items = [
    { id: '10:t', kind: 'user', timestamp: '2026-11-01T10:00:00.000Z' },
    { id: '20:t', kind: 'assistant', timestamp: '2026-11-01T10:00:00.400Z' },
    { id: '30:t', kind: 'user', timestamp: '2026-11-01T10:05:00.000Z' },
  ];
  it('lands on the user message nearest the prompt time', () => {
    expect(itemAtTime(items, Date.parse('2026-11-01T10:00:00.350Z'))).toBe('10:t');
    expect(itemAtTime(items, Date.parse('2026-11-01T10:04:59.990Z'))).toBe('30:t');
  });

  it('is null when no user message is within a minute', () => {
    expect(itemAtTime(items, Date.parse('2026-11-01T10:02:30.000Z'))).toBeNull();
    expect(itemAtTime([], 5)).toBeNull();
  });
});
