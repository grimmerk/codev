import { describe, expect, it } from 'vitest';

import { createWrittenStore, edited, isLong, Written } from './written-text';

const LOG = '12:00 connect\n12:01 refused\n12:02 retry\n12:07 refused';
/** The text with its foreign parts in brackets. */
const show = ({ text, foreign }: Written): string =>
  [...foreign].reverse().reduce((t, [a, b]) => `${t.slice(0, a)}[${t.slice(a, b)}]${t.slice(b)}`, text);
/** Edits one after another: `^` is the cursor or the ends of a selection, then what is put there. */
const type = (w: Written, at: number, to: number, put: string, undone = false): Written =>
  edited(w, w.text.slice(0, at) + put + w.text.slice(to), undone);
const START: Written = { text: '', foreign: [] };

describe('edited', () => {
  it('takes what comes in one go for foreign, and what is typed for typed', () => {
    let w = START;
    for (const c of 'line one\nline two\nline three\nline four') w = type(w, w.text.length, w.text.length, c);
    expect(w.foreign).toEqual([]);
    expect(show(type(w, 8, 8, LOG))).toBe(`line one[${LOG}]\nline two\nline three\nline four`);
  });

  it('counts line ends as a terminal does: three whole lines with the last line end are long', () => {
    expect(isLong('a\nb\nc')).toBe(false);
    expect(isLong('a\nb\nc\n')).toBe(true);
    expect(isLong('x'.repeat(400))).toBe(false);
    expect(isLong('x'.repeat(401))).toBe(true);
    expect(show(type(START, 0, 0, 'a\nb\nc\n'))).toBe('[a\nb\nc\n]');
  });

  it('keeps words typed inside a block in it, and words beside it out', () => {
    let w = type(START, 0, 0, LOG);
    w = type(w, 0, 0, 'look: ');
    w = type(w, w.text.length, w.text.length, ' why?');
    expect(show(w)).toBe(`look: [${LOG}] why?`);
    // An answer behind each line of it.
    const at = w.text.indexOf('\n12:01');
    w = type(w, at, at, ' ok');
    expect(show(w)).toBe(`look: [${LOG.replace('connect', 'connect ok')}] why?`);
  });

  it('follows deletions, over either end and of the whole block', () => {
    const w = type(type(START, 0, 0, 'ab '), 3, 3, LOG);
    expect(show(type(w, 1, 9, ''))).toBe(`a[${LOG.slice(6)}]`);
    expect(show(type(w, 1, 9, 'X'))).toBe(`aX[${LOG.slice(6)}]`);
    expect(show(type(w, 10, w.text.length, 'X!'))).toBe(`ab [${LOG.slice(0, 7)}]X!`);
    expect(show(type(w, 3, w.text.length, ''))).toBe('ab ');
  });

  it('knows a block again that undo or redo brings back, also in small pieces', () => {
    const w = type(START, 0, 0, LOG);
    const gone = type(w, 0, LOG.length, '');
    expect(show(type(gone, 0, 0, LOG, true))).toBe(`[${LOG}]`);
    // Two parts that touch are one: apart, each would be too short for the mark.
    const part = type(w, 20, LOG.length, '');
    expect(type(part, 20, 20, LOG.slice(20), true).foreign).toEqual([[0, LOG.length]]);
    // Undoing one's own words marks nothing when nothing foreign is there.
    expect(type({ text: 'yes', foreign: [] }, 3, 3, ' and no', true).foreign).toEqual([]);
  });

  it('counts a paste whole when it begins or ends like the text it replaces', () => {
    const old: Written = { text: '12:00 connect\n12:01 refused\nwhy?', foreign: [] };
    expect(edited(old, LOG, false, LOG).foreign).toEqual([[0, LOG.length]]);
    // Without its words only what differs can be seen: two line ends.
    expect(edited(old, LOG).foreign).toEqual([]);
    const text = `so: ${LOG}, right?`;
    expect(show(edited({ text: 'so: 12 used, right?', foreign: [] }, text, false, LOG))).toBe(`so: [${LOG}], right?`);
    // What the box says does not fit its text: the edit alone counts.
    expect(show(edited({ text: 'ab', foreign: [] }, `a${LOG}b`, false, 'something else'))).toBe(`a[${LOG}]b`);
    const s = createWrittenStore();
    s.note('a', old.text);
    s.note('a', LOG, 'insertFromPaste', LOG.replace(/\n/g, '\r\n'));
    expect(s.foreignIn('a', LOG)).toEqual([[0, LOG.length]]);
    // The paste itself says it, whatever the edit is called; and only for the next edit of that box.
    s.note('b', old.text);
    s.pasting('b', LOG);
    s.note('b', LOG);
    expect(s.foreignIn('b', LOG)).toEqual([[0, LOG.length]]);
    s.note('c', old.text);
    s.pasting('d', LOG);
    s.note('c', LOG);
    expect(s.foreignIn('c', LOG)).toEqual([]);
  });

  it('never cuts a character in half', () => {
    const paste = `😁${LOG}`;
    expect(edited({ text: '😀', foreign: [] }, paste).foreign).toEqual([[0, paste.length]]);
    // 😀 and 🤀 end in the same half.
    const over = `${LOG}\ud83e\ude00`;
    expect(edited({ text: '😀', foreign: [] }, over).foreign).toEqual([[0, over.length]]);
  });

  it('holds two blocks apart', () => {
    let w = type(START, 0, 0, LOG);
    w = type(w, w.text.length, w.text.length, ' and ');
    w = type(w, w.text.length, w.text.length, LOG);
    expect(show(w)).toBe(`[${LOG}] and [${LOG}]`);
  });
});

describe('createWrittenStore', () => {
  it('says nothing about a text that was not written in this box', () => {
    const s = createWrittenStore();
    s.note('a', 'hello');
    expect(s.foreignIn('a', 'hello')).toEqual([]);
    expect(s.foreignIn('a', 'hello!')).toBeUndefined();
    expect(s.foreignIn('b', 'hello')).toBeUndefined();
    expect(s.foreignIn('b', '')).toEqual([]);
  });

  it('after a reply knows what is left: nothing, all of it, or what stood behind it', () => {
    const s = createWrittenStore();
    s.note('a', LOG);
    s.sent('a', '');
    expect(s.foreignIn('a', LOG)).toBeUndefined();
    s.set('a', { text: `first\n${LOG}`, foreign: [[6, 6 + LOG.length]] });
    s.sent('a', `first\n${LOG}`);
    expect(s.foreignIn('a', `first\n${LOG}`)).toEqual([[6, 6 + LOG.length]]);
    s.sent('a', LOG);
    expect(s.foreignIn('a', LOG)).toEqual([[0, LOG.length]]);
    // Something else than was written here: all of it is foreign.
    s.sent('a', 'other');
    expect(s.foreignIn('a', 'other')).toEqual([[0, 5]]);
  });

  it('keeps as many texts as there are drafts', () => {
    const s = createWrittenStore(2);
    for (const box of ['a', 'b', 'a', 'c']) s.note(box, `${s.get(box).text}x`);
    expect([s.foreignIn('a', 'xx'), s.foreignIn('b', 'x'), s.foreignIn('c', 'x')]).toEqual([[], undefined, []]);
    s.note('a', '');
    expect(s.get('a')).toEqual({ text: '', foreign: [] });
  });

  it('takes no words of CodeV\'s for a paste, and leaves a paste around them one', () => {
    const s = createWrittenStore();
    const paths = `Image: /a/${'x'.repeat(250)}.png Image: /b/${'y'.repeat(250)}.png `;
    s.note('a', 'see ');
    s.own('a', 'see ', `see ${paths}`);
    s.note('a', `see ${paths}`, 'insertText');
    expect(s.foreignIn('a', `see ${paths}`)).toEqual([]);
    // Nothing is known about another text.
    s.own('a', 'other', `other ${paths}`);
    expect(s.foreignIn('a', `other ${paths}`)).toBeUndefined();
    s.note('b', LOG);
    s.own('b', LOG, `${LOG.slice(0, 5)}${paths}${LOG.slice(5)}`);
    expect(s.foreignIn('b', `${LOG.slice(0, 5)}${paths}${LOG.slice(5)}`)).toEqual([[0, LOG.length + paths.length]]);
  });

  it('CodeV\'s own insertion is known before the box reports it', () => {
    const s = createWrittenStore();
    const quote = `"${LOG}" `;
    s.set('a', { text: quote, foreign: [] });
    s.note('a', quote, 'insertText');
    expect(s.foreignIn('a', quote)).toEqual([]);
  });
});
