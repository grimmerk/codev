import { describe, expect, it } from 'vitest';

import {
  confirmExtra,
  offersAttach,
  pendingActionLabel,
  quickReplyKey,
  quickReplyKeyOpens,
  replyStep,
  rowKeyActs,
  selectionAfterReset,
  sendingLabel,
  textAfterSent,
  type KeyLike,
} from './reply-sender';

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

const facts = (over: Partial<Parameters<typeof quickReplyKeyOpens>[0]> = {}) => ({
  e: key('r'),
  searchText: '',
  selectedIndex: 3,
  pickedByKeyboard: true,
  replyable: true,
  ...over,
});

describe('quickReplyKeyOpens: `r` never steals typing', () => {
  it('opens on a keyboard-selected, replyable row with an empty search box', () => {
    expect(quickReplyKeyOpens(facts())).toBe(true);
  });

  it('is the next letter of a search once the box has text', () => {
    expect(quickReplyKeyOpens(facts({ searchText: 'p' }))).toBe(false);
    // Even whitespace: the person is typing.
    expect(quickReplyKeyOpens(facts({ searchText: ' ' }))).toBe(false);
  });

  it('types when the row was not picked by the keyboard (mouse, click), or nothing is selected', () => {
    expect(quickReplyKeyOpens(facts({ pickedByKeyboard: false }))).toBe(false);
    expect(quickReplyKeyOpens(facts({ selectedIndex: -1 }))).toBe(false);
  });

  it('types with a modifier or while an IME composes', () => {
    expect(quickReplyKeyOpens(facts({ e: key('r', { shiftKey: true }) }))).toBe(false);
    expect(quickReplyKeyOpens(facts({ e: key('R', { shiftKey: true }) }))).toBe(false);
    expect(quickReplyKeyOpens(facts({ e: key('r', { metaKey: true }) }))).toBe(false);
    expect(quickReplyKeyOpens(facts({ e: key('r', { ctrlKey: true }) }))).toBe(false);
    // ⌥ alone, without the physical R key, is not the shortcut.
    expect(quickReplyKeyOpens(facts({ e: key('®', { altKey: true }) }))).toBe(false);
    expect(quickReplyKeyOpens(facts({ e: key('r', { isComposing: true }) }))).toBe(false);
    // An IME key Chromium reports by keyCode only.
    expect(quickReplyKeyOpens(facts({ e: key('r', { keyCode: 229 }) }))).toBe(false);
  });

  it('⌥R opens on the highlighted row even while a search or filter has text', () => {
    const optR = key('®', { altKey: true, code: 'KeyR' });
    expect(quickReplyKeyOpens(facts({ e: optR, searchText: 'odin' }))).toBe(true);
    expect(quickReplyKeyOpens(facts({ e: optR, searchText: 'odin', pickedByKeyboard: false }))).toBe(true);
    expect(quickReplyKeyOpens(facts({ e: optR, selectedIndex: -1 }))).toBe(false);
    expect(quickReplyKeyOpens(facts({ e: optR, replyable: false }))).toBe(false);
    expect(quickReplyKeyOpens(facts({ e: key('®', { altKey: true, code: 'KeyR', shiftKey: true }) }))).toBe(false);
    expect(quickReplyKeyOpens(facts({ e: key('®', { altKey: true, code: 'KeyR', isComposing: true }) }))).toBe(false);
  });

  it('does nothing on a row that cannot be replied to, or for another letter', () => {
    expect(quickReplyKeyOpens(facts({ replyable: false }))).toBe(false);
    expect(quickReplyKeyOpens(facts({ e: key('t') }))).toBe(false);
  });
});

describe('rowKeyActs: `d` in "Waiting for you" follows the rule of `r`', () => {
  const d = (over: Partial<Parameters<typeof rowKeyActs>[1]> = {}) =>
    rowKeyActs('d', { e: key('d', { code: 'KeyD' }), searchText: '', selectedIndex: 0, pickedByKeyboard: true, actsOn: true, ...over });

  it('acts on a row picked with the keys, and else is a letter', () => {
    expect(d()).toBe(true);
    for (const no of [{ searchText: 'p' }, { pickedByKeyboard: false }, { selectedIndex: -1 }, { actsOn: false }, { e: key('r', { code: 'KeyR' }) }]) expect(d(no)).toBe(false);
    for (const mods of [{ metaKey: true }, { shiftKey: true }, { ctrlKey: true }, { isComposing: true }, { keyCode: 229 }]) expect(d({ e: key('d', { code: 'KeyD', ...mods }) })).toBe(false);
  });

  it('has no ⌥ form: other apps take ⌥D for themselves', () => {
    expect(d({ e: key('∂', { altKey: true, code: 'KeyD' }) })).toBe(false);
    expect(d({ e: key('d', { altKey: true, code: 'KeyD' }) })).toBe(false);
  });
});

describe('selectionAfterReset: `r` follows the same rule on every row', () => {
  it('highlights no row on an empty box, the best match with text', () => {
    expect(selectionAfterReset('')).toBe(-1);
    expect(selectionAfterReset('cod')).toBe(0);
    expect(selectionAfterReset(' ')).toBe(0);
  });

  // The first-row bug: a reset left row 0 highlighted on an empty box, `r`
  // typed into the search, while ↓ then `r` replied on every other row.
  // Invariant: after any reset, a highlighted row on an empty box is one
  // `r` replies on — so a reset never highlights a row there — and ↓ from
  // the reset reaches the first row like any other.
  it('never leaves a highlight on an empty box that `r` would type past', () => {
    for (const text of ['', 'r', 'review', ' ', 'is:live']) {
      const index = selectionAfterReset(text);
      const highlighted = index >= 0;
      const opens = quickReplyKeyOpens(
        facts({ searchText: text, selectedIndex: index, pickedByKeyboard: false }),
      );
      if (text === '') expect(highlighted).toBe(opens);
      // With text, `r` is always the next letter of the query.
      if (text !== '') expect(opens).toBe(false);
      // ↓ (the switcher's own step: min(i + 1, last)) lands on the first row.
      if (text === '') expect(Math.min(index + 1, 9)).toBe(0);
    }
  });

  it('the first row picked with ↓ replies like any other row', () => {
    const first = Math.min(selectionAfterReset('') + 1, 9);
    expect(quickReplyKeyOpens(facts({ selectedIndex: first, pickedByKeyboard: true }))).toBe(true);
  });
});

describe('quickReplyKey: the keys of the quick reply box', () => {
  it('Enter sends, ⇧Enter and ⌥Enter make a new line, Esc closes', () => {
    expect(quickReplyKey(key('Enter'))).toBe('send');
    expect(quickReplyKey(key('Enter', { metaKey: true }))).toBe('send');
    expect(quickReplyKey(key('Enter', { shiftKey: true }))).toBe('newline');
    expect(quickReplyKey(key('Enter', { altKey: true }))).toBe('newline');
    expect(quickReplyKey(key('Escape'))).toBe('close');
  });

  it('an IME Enter picks a candidate and an IME Esc cancels it: neither sends nor closes', () => {
    expect(quickReplyKey(key('Enter', { isComposing: true }))).toBe('type');
    expect(quickReplyKey(key('Escape', { isComposing: true }))).toBe('type');
    expect(quickReplyKey(key('Enter', { keyCode: 229 }))).toBe('type');
    expect(quickReplyKey(key('Enter', { keyCode: 13 }))).toBe('send');
  });

  it('after a send, keeps what was typed meanwhile and clears only the sent text', () => {
    expect(textAfterSent('fix the test', 'fix the test')).toBe('');
    expect(textAfterSent('fix the test\nand the docs', 'fix the test')).toBe('fix the test\nand the docs');
    expect(textAfterSent('', 'fix the test')).toBe('');
    // A quote added meanwhile is the next reply.
    expect(textAfterSent('fix the test\n"the old flag" keep it', 'fix the test')).toBe('"the old flag" keep it');
    expect(textAfterSent('fix the test\n1. "a" yes\n2. "b" no', 'fix the test')).toBe('1. "a" yes\n2. "b" no');
    // Also with a line of the person's own before it.
    expect(textAfterSent('fix the test\n1. and the docs\n2. "b" no', 'fix the test')).toBe('1. and the docs\n2. "b" no');
  });

  it('letters, including r, are typed', () => {
    expect(quickReplyKey(key('r'))).toBe('type');
    expect(quickReplyKey(key('Tab'))).toBe('type');
  });
});

describe('replyStep: which answers become a second button', () => {
  it('busy, stopped and background-without-viewer ask; the rest are outcomes', () => {
    for (const via of ['confirm-busy', 'confirm-resume', 'background', 'background-waiting', 'background-unconfirmed']) {
      expect(replyStep({ ok: false, via, message: 'm' }).kind).toBe('pending');
    }
    for (const via of ['not-foreground', 'ambiguous', 'unsupported', 'expired', 'pasted-not-sent', 'error']) {
      expect(replyStep({ ok: false, via, message: 'm' }).kind).toBe('outcome');
    }
    expect(replyStep({ ok: true, via: 'ghostty', message: 'Sent.' }).kind).toBe('outcome');
  });

  it('the background answers offer to attach; a sent background reply is an outcome', () => {
    for (const via of ['background', 'background-waiting', 'background-unconfirmed']) {
      expect(pendingActionLabel(via)).toBe('Attach in a new tab');
    }
    expect(pendingActionLabel('confirm-busy')).toBe('Send anyway');
    // A Send-anyway question about a background session also offers Attach;
    // one about a session in a tab (no pid) does not.
    expect(offersAttach({ ok: false, via: 'confirm-busy', message: 'm', confirmKey: 'working', pid: 39839 })).toBe(true);
    expect(offersAttach({ ok: false, via: 'confirm-busy', message: 'm', confirmKey: 'working' })).toBe(false);
    expect(offersAttach({ ok: false, via: 'background', message: 'm', pid: 1 })).toBe(false);
    expect(replyStep({ ok: true, via: 'background-resume', message: 'Sent.' }).kind).toBe('outcome');
    expect(sendingLabel(false)).toBe('Sending…');
    expect(sendingLabel(true)).toMatch(/background session takes ~8 s/);
  });

  it('a successful attach answer is never mistaken for a background refusal', () => {
    expect(replyStep({ ok: true, via: 'background', message: 'm' }).kind).toBe('outcome');
  });
});

describe('confirming a pending answer', () => {
  it('sends back exactly the state it was asked for, or resumes', () => {
    expect(confirmExtra({ ok: false, via: 'confirm-busy', message: 'm', confirmKey: 'working' })).toEqual({
      confirmBusy: 'working',
    });
    expect(confirmExtra({ ok: false, via: 'confirm-resume', message: 'm' })).toEqual({ resumeIfNotRunning: true });
  });

  it('labels the button by what it does', () => {
    expect(pendingActionLabel('confirm-busy')).toBe('Send anyway');
    expect(pendingActionLabel('confirm-resume')).toBe('Resume with this message');
    expect(pendingActionLabel('background')).toBe('Attach in a new tab');
  });
});
