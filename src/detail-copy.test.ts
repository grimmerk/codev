import { describe, expect, it } from 'vitest';

import {
  detailRowKey,
  formatDetailLines,
  isCopyAllKey,
  linesLabel,
  markedRows,
  toggleMark,
} from './detail-copy';

const rows = [
  { key: 'title', label: 'Title', value: 'Fix the login bug' },
  { key: 'sessionId', label: 'Session ID', value: '11111111-2222-3333-4444-555555555555' },
  { key: 'account', label: 'Account', value: '' },
  { key: 'transcriptPath', label: 'Transcript', value: '/Users/me/.claude/projects/-x/1111.jsonl' },
];

describe('formatDetailLines', () => {
  it('writes one "Label: value" per line and skips empty rows', () => {
    expect(formatDetailLines(rows)).toBe(
      'Title: Fix the login bug\n' +
        'Session ID: 11111111-2222-3333-4444-555555555555\n' +
        'Transcript: /Users/me/.claude/projects/-x/1111.jsonl',
    );
  });
});

describe('marks', () => {
  it('toggles a row on and off, and never marks a row with no value', () => {
    let m: ReadonlySet<string> = new Set();
    m = toggleMark(m, rows[3]);
    m = toggleMark(m, rows[0]);
    m = toggleMark(m, rows[2]); // empty: ignored
    expect([...m].sort()).toEqual(['title', 'transcriptPath']);
    m = toggleMark(m, rows[0]);
    expect([...m]).toEqual(['transcriptPath']);
  });

  it('returns marked rows in the panel order, not the order they were marked', () => {
    let m: ReadonlySet<string> = new Set();
    m = toggleMark(m, rows[3]);
    m = toggleMark(m, rows[0]);
    expect(markedRows(rows, m).map((r) => r.key)).toEqual(['title', 'transcriptPath']);
    expect(formatDetailLines(markedRows(rows, m)).split('\n')[0]).toBe('Title: Fix the login bug');
  });
});

describe('detailRowKey', () => {
  it('Space marks when the host supports marks, else activates as before', () => {
    expect(detailRowKey({ key: ' ' }, true, 0).kind).toBe('toggleMark');
    expect(detailRowKey({ key: ' ' }, false, 0).kind).toBe('activate');
  });

  it('Enter copies the marked rows when any is marked, else activates the row', () => {
    expect(detailRowKey({ key: 'Enter' }, true, 2).kind).toBe('copyMarked');
    expect(detailRowKey({ key: 'Enter' }, true, 0).kind).toBe('activate');
    // A host without marks never copies "marked" rows, whatever the count.
    expect(detailRowKey({ key: 'Enter' }, false, 2).kind).toBe('activate');
  });

  it('in the overlay, leaves modified keys and other keys to the dialog', () => {
    expect(detailRowKey({ key: 'Enter', metaKey: true }, true, 2).kind).toBe('none');
    expect(detailRowKey({ key: ' ', altKey: true }, true, 0).kind).toBe('none');
    expect(detailRowKey({ key: 'Enter', shiftKey: true }, true, 0).kind).toBe('none');
    expect(detailRowKey({ key: ' ', ctrlKey: true }, true, 0).kind).toBe('none');
    expect(detailRowKey({ key: 'a' }, true, 0).kind).toBe('none');
  });

  it('in the overlay, a held Space or Enter acts once: repeats are swallowed', () => {
    expect(detailRowKey({ key: ' ', repeat: true }, true, 0).kind).toBe('consume');
    expect(detailRowKey({ key: 'Enter', repeat: true }, true, 2).kind).toBe('consume');
    // Even with the marks already cleared by the first Enter's copy.
    expect(detailRowKey({ key: 'Enter', repeat: true }, true, 0).kind).toBe('consume');
    // The host without marks keeps its old behaviour.
    expect(detailRowKey({ key: 'Enter', repeat: true }, false, 0).kind).toBe('activate');
  });

  it('in the host without marks, a modified Enter or Space still activates, as before', () => {
    expect(detailRowKey({ key: 'Enter', metaKey: true }, false, 0).kind).toBe('activate');
    expect(detailRowKey({ key: ' ', shiftKey: true }, false, 0).kind).toBe('activate');
    expect(detailRowKey({ key: 'a' }, false, 0).kind).toBe('none');
  });
});

describe('isCopyAllKey', () => {
  it('is ⌘A only', () => {
    expect(isCopyAllKey({ key: 'a', metaKey: true })).toBe(true);
    expect(isCopyAllKey({ key: 'A', metaKey: true })).toBe(true);
    expect(isCopyAllKey({ key: 'a' })).toBe(false);
    expect(isCopyAllKey({ key: 'a', metaKey: true, shiftKey: true })).toBe(false);
    expect(isCopyAllKey({ key: 'a', metaKey: true, ctrlKey: true })).toBe(false);
  });
});

it('labels the copy notice by line count', () => {
  expect(linesLabel(1)).toBe('1 line');
  expect(linesLabel(3)).toBe('3 lines');
});
