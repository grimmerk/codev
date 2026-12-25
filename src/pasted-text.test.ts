import { describe, expect, it } from 'vitest';

import { createPastedStore, isLongPaste, sharesPiece } from './pasted-text';

const LOG = ['12:00 connect to db-1', '12:01 refused', '12:02 retry in 5 s', '12:07 refused'].join('\n');

describe('createPastedStore', () => {
  it('remembers only what a terminal could mark, without the blanks around it', () => {
    const s = createPastedStore();
    s.add('a', 'three\nshort\nlines');
    expect(s.of('a')).toEqual([]);
    s.add('a', `\r\n${LOG.replace(/\n/g, '\r\n')}\r\n`);
    s.add('a', LOG);
    s.add('b', 'x'.repeat(401));
    expect(s.of('a')).toEqual([LOG]);
    expect(s.of('b')).toHaveLength(1);
  });

  it('after a reply keeps what still stands in the box, also a piece of it', () => {
    const s = createPastedStore();
    s.add('a', LOG);
    s.sent('a', 'next: 12:02 retry in 5 s again?');
    expect(s.of('a')).toEqual([LOG]);
    s.sent('a', '');
    expect(s.of('a')).toEqual([]);
  });

  it('keeps the newest twenty', () => {
    const s = createPastedStore();
    for (let i = 0; i < 30; i++) s.add('a', `${LOG}\n${i}`);
    expect(s.of('a')).toHaveLength(20);
    expect(s.of('a')[19]).toBe(`${LOG}\n29`);
  });
});

describe('the rules', () => {
  it('a paste of up to three lines and 400 characters is nothing to remember', () => {
    expect(isLongPaste('a\nb\nc')).toBe(false);
    expect(isLongPaste('a\nb\nc\nd')).toBe(true);
    expect(isLongPaste('x'.repeat(400))).toBe(false);
    expect(isLongPaste('x'.repeat(401))).toBe(true);
  });

  it('finds sixteen characters in a row, and not fewer', () => {
    expect(sharesPiece('about: 12:02 retry in 5 s', LOG)).toBe(true);
    expect(sharesPiece('it says refused twice', LOG)).toBe(false);
    expect(sharesPiece('', LOG)).toBe(false);
  });
});
