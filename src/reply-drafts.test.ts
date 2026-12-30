import { describe, expect, it } from 'vitest';
import { createDraftStore, draftAdded, draftNotes, noteAfterEdit, onDraftAdded } from './reply-drafts';

describe('draftAdded', () => {
  it('tells the boxes that are open, and no longer one that is gone', () => {
    const told: string[] = [];
    const [a, b] = [onDraftAdded((id) => told.push(`a ${id}`)), onDraftAdded((id) => told.push(`b ${id}`))];
    draftAdded('x');
    a();
    draftAdded('y');
    b();
    draftAdded('z');
    expect(told).toEqual(['a x', 'b x', 'b y']);
  });
});

describe('noteAfterEdit', () => {
  it('forgets the note with new words in an empty box, not when undo brings the old ones back', () => {
    draftNotes.set('n', 'Another account');
    expect(noteAfterEdit('n', 'some words', 'insertText')).toBe('Another account');
    expect(noteAfterEdit('n', 'some words', 'deleteContentBackward')).toBe('Another account');
    expect(noteAfterEdit('n', '', 'historyUndo')).toBe('Another account');
    expect(noteAfterEdit('n', ' ', 'insertText')).toBe('');
    // A letter was typed; ⌘Z takes it away, and the next one brings the old words back.
    expect(noteAfterEdit('n', 'x', 'historyUndo')).toBe('');
    expect(noteAfterEdit('n', '', 'historyUndo')).toBe('Another account');
    expect(noteAfterEdit('m', '', 'historyUndo')).toBe('');
    // ⌘⇧Z brings back what was typed last: it neither takes a note away nor finds an old one.
    expect(noteAfterEdit('n', '', 'historyRedo')).toBe('Another account');
    expect(noteAfterEdit('n', '', 'insertText')).toBe('');
    expect(noteAfterEdit('n', '', 'historyRedo')).toBe('');
  });
});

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
