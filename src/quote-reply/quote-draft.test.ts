import { describe, expect, it } from 'vitest';

import { addQuote, addQuotes, behindSent, cleanQuote, editBetween, nextAnswer, withQuotes } from './quote-draft';

/** Quotes and answers typed one after another, as in the box. */
const written = (...pairs: [quote: string, answer: string][]): string =>
  pairs.reduce((draft, [quote, answer]) => {
    const { text, caret } = addQuote(draft, quote);
    return text.slice(0, caret) + answer + text.slice(caret);
  }, '');

describe('behindSent', () => {
  it('finds what was written behind a reply that is on its way, and loses no letter of it', () => {
    expect(behindSent('yes\nmore', 'yes')).toEqual({ sent: 'yes\n', rest: 'more' });
    expect(behindSent('yesno', 'yes')).toEqual({ sent: 'yes\n', rest: 'no' });
    expect(behindSent('yes', 'yes')).toEqual({ sent: 'yes\n', rest: '' });
    expect(behindSent('yes\n\n  more', 'yes').rest).toBe('\n  more');
    expect(behindSent('no', 'yes')).toEqual({ sent: '', rest: 'no' });
    expect(behindSent('yes')).toEqual({ sent: '', rest: 'yes' });
  });
});

describe('cleanQuote', () => {
  it('drops blank lines and spaces around the text, and keeps the lines', () => {
    expect(cleanQuote('\n  First part. \n\n\nSecond part.\u00a0\n')).toBe('First part.\nSecond part.');
  });

  it('keeps the indentation of code', () => {
    expect(cleanQuote('if (a) {\r\n  run();\r\n\r\n\tlog();\r\n}')).toBe('if (a) {\n  run();\n\tlog();\n}');
  });

  it('drops only the indentation that all lines share', () => {
    expect(cleanQuote('    if ready:\n        start()\n')).toBe('if ready:\n    start()');
    expect(cleanQuote('\tif ok {\n\t\tstop()\n\t}')).toBe('if ok {\n\tstop()\n}');
  });

  it('puts a bar between table cells, and leaves code beside the table alone', () => {
    expect(cleanQuote('retry\tthree times\ntimeout\t30 s', { cells: true })).toBe('retry | three times\ntimeout | 30 s');
    expect(cleanQuote('func run() {\n\tif ok {\n\t\tstop()\nretry\t3', { cells: true })).toBe('func run() {\n\tif ok {\n\t\tstop()\nretry | 3');
  });

  it('is empty for a selection of blanks', () => {
    expect(cleanQuote(' \n\u00a0\n')).toBe('');
  });
});

describe('addQuote', () => {
  it('writes one quote without a number, and the cursor behind it', () => {
    expect(addQuote('', '要先開 PR 嗎？')).toEqual({ text: '"要先開 PR 嗎？" ', caret: 12 });
  });

  it('numbers both from the second quote on, without blank lines', () => {
    expect(written(['Shall I open it?', 'yes'], ['the flag stays', 'two weeks'], ['第三點', '好'])).toBe(
      '1. "Shall I open it?" yes\n2. "the flag stays" two weeks\n3. "第三點" 好',
    );
  });

  it('goes on after the own points of a list, at its mark', () => {
    expect(addQuote('1. looks good\n2. one more thing\n', 'rename it').text).toBe('1. looks good\n2. one more thing\n3. "rename it" ');
    expect(addQuote('4) as before', 'rename it').text).toBe('4) as before\n5) "rename it" ');
  });

  it('knows a list written without spaces, and no list in a number', () => {
    expect(addQuote('1、好\n2、可以', '檔名').text).toBe('1、好\n2、可以\n3、"檔名" ');
    expect(addQuote('1.好', '檔名').text).toBe('1.好\n2."檔名" ');
    expect(addQuote('1.5 GB is fine', 'the size').text).toBe('1. 1.5 GB is fine\n2. "the size" ');
  });

  it('counts a line of the person\'s own as the first point', () => {
    expect(addQuote('mostly fine', 'rename it').text).toBe('1. mostly fine\n2. "rename it" ');
  });

  it('starts a list under a longer text and leaves the text alone', () => {
    expect(addQuote('Thanks.\nTwo things:', 'rename it').text).toBe('Thanks.\nTwo things:\n1. "rename it" ');
  });

  it('does not count nested points', () => {
    expect(addQuote('1. "a name" ok, but\n   1. shorter\n   2. in English', 'the date').text).toBe(
      '1. "a name" ok, but\n   1. shorter\n   2. in English\n2. "the date" ',
    );
  });

  it('does not take the numbers inside a quoted list for its own', () => {
    expect(written(['1. build\n2. test\n7. ship', 'skip 2'], ['when?', 'now'], ['who?', 'you'])).toBe(
      '1. "1. build\n2. test\n7. ship" skip 2\n2. "when?" now\n3. "who?" you',
    );
  });

  it('knows a quoted list also after it was shortened by hand', () => {
    expect(addQuote('"2. test\n7. ship" skip', 'when?').text).toBe('1. "2. test\n7. ship" skip\n2. "when?" ');
  });

  it('keeps an answer of several lines with its quote', () => {
    expect(written(['a', 'first\nsecond'], ['b', 'ok'])).toBe('1. "a" first\nsecond\n2. "b" ok');
  });

  it('keeps the space for an answer that comes later', () => {
    expect(written(['a', ''], ['b', ''])).toBe('1. "a" \n2. "b" ');
    expect(written(['a', 'yes  '], ['b', ''])).toBe('1. "a" yes\n2. "b" ');
  });
});

describe('addQuotes', () => {
  const at = ({ text, caret }: { text: string; caret: number }) => `${text.slice(0, caret)}^${text.slice(caret)}`;

  it('puts the cursor behind the first of them', () => {
    expect(at(addQuotes('', ['a', 'b', 'c']))).toBe('1. "a" ^\n2. "b" \n3. "c" ');
    expect(at(addQuotes('"x" ok', ['a', 'b']))).toBe('1. "x" ok\n2. "a" ^\n3. "b" ');
    expect(at(addQuotes('1. "a" no\n', ['a']))).toBe('1. "a" no\n2. "a" ^');
    expect(at(addQuotes('"x" ', ['x']))).toBe('1. "x" \n2. "x" ^');
  });

  it('does not take the numbers of one of them for the draft\'s', () => {
    expect(addQuotes('', ['7. x\n8. y', 'b']).text).toBe('1. "7. x\n8. y" \n2. "b" ');
  });
});

describe('withQuotes', () => {
  const LOG = 'a log\nof\nfour\nlines';
  const after = (was: { text: string; foreign: [number, number][] }, quotes: string[], foreign?: string) => {
    const w = withQuotes(was, addQuotes(was.text, quotes).text, 0, foreign);
    return w.foreign.map(([a, b]) => w.text.slice(a, b));
  };

  it('keeps the foreign parts of the draft, also when the first item gets its number', () => {
    expect(after({ text: `${LOG} why?`, foreign: [[0, LOG.length]] }, ['x'])).toEqual([LOG]);
    expect(after({ text: `1. a\n2. ${LOG}\n`, foreign: [[8, 9 + LOG.length]] }, ['x', 'y'])).toEqual([LOG]);
  });

  it('marks a longer quote of what others wrote, and nothing of the session\'s own', () => {
    expect(after({ text: '', foreign: [] }, [LOG])).toEqual([]);
    expect(after({ text: '', foreign: [] }, [LOG], LOG)).toEqual([LOG]);
    expect(after({ text: `${LOG} why?`, foreign: [[0, LOG.length]] }, [LOG], LOG)).toEqual([LOG, LOG]);
    expect(after({ text: '', foreign: [] }, ['a few words'], 'a few words')).toEqual([]);
  });
});

describe('nextAnswer', () => {
  const draft = '1. "a" yes\n2. "b" \n3. "c" ';
  const first = draft.indexOf('\n');
  const second = draft.indexOf('\n', first + 1);

  it('goes to the end of the next item, and back', () => {
    expect(nextAnswer(draft, 0, 1)).toBe(first);
    expect(nextAnswer(draft, first, 1)).toBe(second);
    expect(nextAnswer(draft, second, 1)).toBe(draft.length);
    expect(nextAnswer(draft, draft.length, -1)).toBe(second);
  });

  it('is nowhere after the last, before the first, or without a list', () => {
    expect(nextAnswer(draft, draft.length, 1)).toBeNull();
    expect(nextAnswer(draft, first, -1)).toBeNull();
    expect(nextAnswer('"a" yes', 0, 1)).toBeNull();
  });

  it('does not stop at the numbers of a quoted list', () => {
    const list = '1. build\n2. test';
    const text = `1. "${list}" ok\n2. "b" `;
    expect(nextAnswer(text, 0, 1)).toBe(text.indexOf('\n2. "b"'));
  });
});

describe('editBetween', () => {
  const applied = (before: string, after: string): string => {
    const { start, end, insert } = editBetween(before, after);
    return before.slice(0, start) + insert + before.slice(end);
  };

  it('replaces only from the first difference on', () => {
    expect(editBetween('1. "a" yes', '1. "a" yes\n2. "b" ')).toEqual({ start: 10, end: 10, insert: '\n2. "b" ' });
    expect(applied('"a" yes  \n', '1. "a" yes\n2. "b" ')).toBe('1. "a" yes\n2. "b" ');
  });

  it('never cuts a character in half', () => {
    const { start, insert } = editBetween('ok 😀', 'ok 😁 "b"');
    expect(start).toBe(3);
    expect(insert).toBe('😁 "b"');
  });
});
