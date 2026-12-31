/**
 * What a key press in the live Rex view becomes. Named keys and Ctrl chords
 * go to Rex as key events, and Rex turns them into what the program asked
 * for (⇧↩ is `ESC [13;2u` in one program, `ESC [27;2;13~` in another). Text
 * is left to the text field that has the focus, so that input methods,
 * dead keys and the emoji picker work, and is sent as text.
 */
import type { PaneInput } from './pane-view';

export type KeyPlan =
  | { kind: 'send'; input: PaneInput }
  /** Stop typing into the pane. */
  | { kind: 'stop' }
  /** Copy what is selected in the picture. */
  | { kind: 'copy' }
  /** The text field takes it: text, ⌘V, an input method. */
  | { kind: 'field' }
  /** CodeV's own: ⌘1, ⌃Tab and so on. */
  | { kind: 'app' };

export interface KeyPress {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  /** 229: an input method has it. */
  keyCode?: number;
}

const NAMED: Record<string, string> = {
  Enter: 'enter',
  Escape: 'escape',
  Tab: 'tab',
  Backspace: 'backspace',
  Delete: 'delete',
  ArrowUp: 'arrow_up',
  ArrowDown: 'arrow_down',
  ArrowLeft: 'arrow_left',
  ArrowRight: 'arrow_right',
  Home: 'home',
  End: 'end',
  PageUp: 'page_up',
  PageDown: 'page_down',
  Insert: 'insert',
};

/** Keys that have a character, by their W3C code: Rex's name and the character without Shift. */
const SYMBOLS: Record<string, [string, string]> = {
  Backquote: ['backquote', '`'],
  Backslash: ['backslash', '\\'],
  BracketLeft: ['bracket_left', '['],
  BracketRight: ['bracket_right', ']'],
  Comma: ['comma', ','],
  Equal: ['equal', '='],
  Minus: ['minus', '-'],
  Period: ['period', '.'],
  Quote: ['quote', "'"],
  Semicolon: ['semicolon', ';'],
  Slash: ['slash', '/'],
  Space: ['space', ' '],
};

const characterKey = (e: KeyPress): { key: string; codepoint: number } | null => {
  // The letter by the layout, not by the place of the key.
  const letter = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : (/^Key([A-Z])$/.exec(e.code)?.[1].toLowerCase() ?? '');
  if (letter) return { key: `key_${letter}`, codepoint: letter.charCodeAt(0) };
  const digit = /^Digit(\d)$/.exec(e.code)?.[1];
  if (digit) return { key: `digit_${digit}`, codepoint: digit.charCodeAt(0) };
  const symbol = SYMBOLS[e.code];
  return symbol ? { key: symbol[0], codepoint: symbol[1].charCodeAt(0) } : null;
};

const ctrl = (letter: string): KeyPlan => ({
  kind: 'send',
  input: { kind: 'key', key: `key_${letter}`, mods: 'ctrl', codepoint: letter.charCodeAt(0) },
});

export const planKey = (e: KeyPress): KeyPlan => {
  if (e.isComposing || e.keyCode === 229) return { kind: 'field' };
  if (e.metaKey) {
    if (!e.ctrlKey && !e.altKey && !e.shiftKey) {
      if (e.key === '.') return { kind: 'stop' };
      if (e.key === 'c') return { kind: 'copy' };
      if (e.key === 'v') return { kind: 'field' };
      // As in the Term tab: to the ends of the line.
      if (e.key === 'ArrowLeft') return ctrl('a');
      if (e.key === 'ArrowRight') return ctrl('e');
      if (e.key === 'Backspace') return ctrl('u');
    }
    return { kind: 'app' };
  }
  if (e.ctrlKey && e.key === 'Tab') return { kind: 'app' };
  const mods = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift'].filter(Boolean).join('+');
  const named = NAMED[e.key] ?? (/^F([1-9]|1\d|2[0-4])$/.test(e.key) ? e.key.toLowerCase() : undefined);
  if (named) return { kind: 'send', input: { kind: 'key', key: named, mods } };
  if (e.ctrlKey) {
    const c = characterKey(e);
    // A bare Ctrl, or a key Rex has no name for: nothing to send, nothing for the field.
    return c ? { kind: 'send', input: { kind: 'key', ...c, mods } } : { kind: 'app' };
  }
  return { kind: 'field' };
};
