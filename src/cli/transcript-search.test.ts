import * as path from 'path';
import { describe, expect, it } from 'vitest';

import {
  describeAge,
  findIndexBinary,
  indexAgeMs,
  indexBinaryCandidates,
  rootArgs,
  searchArgs,
  snippetPieces,
} from './transcript-search';

describe('finding the codev-index binary', () => {
  it('tries the override, then the app bundle, then a dev build', () => {
    const c = indexBinaryCandidates({
      override: '/custom/bin',
      resourcesPath: '/App/Contents/Resources',
      repoRoot: '/src/codev',
    });
    expect(c).toEqual([
      '/custom/bin',
      '/App/Contents/Resources/codev-index',
      path.join('/src/codev', 'native/codev-index/target/release/codev-index'),
      path.join('/src/codev', 'native/codev-index/target/debug/codev-index'),
    ]);
    const have = new Set([c[2], c[3]]);
    expect(findIndexBinary(c, (p) => have.has(p))).toBe(c[2]);
    expect(findIndexBinary(c, () => false)).toBeNull();
  });
});

describe('arguments', () => {
  it('names each account by label with its projects directory', () => {
    expect(rootArgs([{ label: 'main', dir: '/h/.claude' }, { label: 'w', dir: '/h/.claude-w' }])).toEqual([
      '--root',
      'main=/h/.claude/projects',
      '--root',
      'w=/h/.claude-w/projects',
    ]);
  });

  it('puts the query after --, so a word starting with dashes stays a word', () => {
    const a = searchArgs('/i', '--limit 5', 10);
    expect(a.slice(-2)).toEqual(['--', '--limit 5']);
  });
});

describe('snippetPieces', () => {
  it('splits text into plain and highlighted pieces', () => {
    expect(snippetPieces('fix the retry loop', [[8, 13]])).toEqual([
      { text: 'fix the ', hit: false },
      { text: 'retry', hit: true },
      { text: ' loop', hit: false },
    ]);
  });

  it('does not trust bad ranges: overlapping, reversed or out of bounds', () => {
    const pieces = snippetPieces('abcdef', [[4, 99], [1, 3], [2, 4], [5, 2], [-3, 1]]);
    expect(pieces.map((p) => p.text).join('')).toBe('abcdef');
    expect(pieces.filter((p) => p.hit).map((p) => p.text)).toEqual(['a', 'bc', 'd', 'ef']);
  });
});

describe('index age', () => {
  it('is infinite when never checked and readable otherwise', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(indexAgeMs(null, now)).toBe(Infinity);
    expect(indexAgeMs('2026-12-10T11:57:00Z', now)).toBe(3 * 60000);
    expect(describeAge(Infinity)).toBe('never built');
    expect(describeAge(3 * 60000)).toBe('3 min ago');
    expect(describeAge(3 * 3600000)).toBe('3 h ago');
  });
});
