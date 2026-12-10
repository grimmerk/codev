import { describe, expect, it } from 'vitest';

import type { FullTextSnippet } from './cli/full-text-view';
import { itemAtOffset, jumpOf, pickResultSnippets, snippetKindLabel } from './search-result-snippets';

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
    expect(snippetKindLabel(sn({ field: 'link', role: 'tool_result' }))).toBe('link in tool result');
    expect(snippetKindLabel(sn({ field: 'link', role: 'other' }))).toBe('link');
  });
});

describe('pickResultSnippets', () => {
  it('keeps the best ones, drops repeats of the same text', () => {
    const a = sn({ text: 'a' });
    const got = pickResultSnippets([a, sn({ text: 'a', offset: 9 }), sn({ text: 'b' }), sn({ text: 'c' })], 2);
    expect(got.map((s) => s.text)).toEqual(['a', 'b']);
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
