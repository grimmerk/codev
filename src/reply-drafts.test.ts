import { describe, expect, it } from 'vitest';
import { createDraftStore } from './reply-drafts';

describe('reply drafts', () => {
  it('gives a session back the text typed before the view closed', () => {
    const d = createDraftStore();
    d.set('a', 'half a reply');
    expect(d.get('a')).toBe('half a reply');
    expect(d.get('b')).toBe('');
  });

  it('forgets a draft once it is sent or emptied', () => {
    const d = createDraftStore();
    d.set('a', 'x');
    d.clear('a');
    expect(d.get('a')).toBe('');
    d.set('b', 'y');
    d.set('b', '   ');
    expect(d.get('b')).toBe('');
    expect(d.size()).toBe(0);
  });

  it('keeps a bounded number, dropping the least recently written', () => {
    const d = createDraftStore(2);
    d.set('a', '1');
    d.set('b', '2');
    d.set('a', '1 more'); // a is now the newest
    d.set('c', '3');
    expect(d.get('b')).toBe('');
    expect(d.get('a')).toBe('1 more');
    expect(d.get('c')).toBe('3');
    expect(d.size()).toBe(2);
  });
});
