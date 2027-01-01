/**
 * Who gets the keyboard is decided in keyboard.ts. Five places that decided
 * alone were behind the defects of four reviews, so this reads the source of
 * every view that can show a question: each line that sets the focus, or makes
 * something focusable, either does what `keyboardGoal` said or stands here with
 * its reason. A new one fails until somebody has thought about it.
 *
 * It sees only what is written as a focus. A call that moves the keys through
 * another function (`focusList`, `refocusRespectingLayers`, `onLeave`) is held
 * by tests of what happens: register-listeners.test.ts, use-session-panel.test.ts.
 */
import * as fs from 'fs';
import * as path from 'path';
import { expect, it } from 'vitest';

const SRC = path.join(__dirname, '..');
/** Whole folders, so that a new file is read too. */
const FOLDERS = ['answer-question', 'session-panel', 'decide', 'open-questions', 'quote-reply'];
const FILES = ['session-conversation-ui.tsx', 'conversation-items-ui.tsx', 'session-identity-ui.tsx', 'switcher/use-keyboard-layers.ts', 'switcher/register-listeners.ts', 'reply-images/use-reply-files.ts'];

const TOUCHES = /\.focus(?:\?\.)?\(|focusAtEnd\(|focusMessages\(|autoFocus|tab[iI]ndex/;

/** A piece of the line → why it may be there. `goal`: it does what keyboardGoal answered. */
const KNOWN: Record<string, [piece: string, reason: string][]> = {
  'session-conversation-ui.tsx': [
    ['return askRef.current?.focus();', 'goal: card'],
    ['return findRef.current?.focus();', 'goal: find'],
    ['focusAtEnd(replyRef.current);', 'goal: reply'],
    ['return focusMessages(messages);', 'goal: messages'],
    ['          findRef.current?.focus();', '⌘F names its place'],
    ['      tabIndex={-1}', 'a tool row: a click opens it, Tab passes it by'],
    ['        tabIndex={-1}', 'a memory commit: the same'],
    ['              tabIndex={-1}', 'a folded run of tools: the same'],
    ['tabIndex={inPanel && !isDeciding ? undefined : -1}', 'the messages: can have the keys, and scroll with them'],
  ],
  'conversation-items-ui.tsx': [['tabIndex={folds ? -1 : undefined}', 'a folded note: a click opens it, Tab passes it by']],
  'answer-question/AskCard.tsx': [
    ['spot.question, spot.at))?.focus();', 'inside the card, to where spotAfter said'],
    ['tabIndex={i === stopOf(n) ? 0 : -1}', 'one option of each question is a stop for Tab'],
  ],
  'answer-question/keyboard.ts': [
    ["if (messages && !messages.hasAttribute('tabindex')) {", 'in the panel only as long as they have them'],
    ["messages.setAttribute('tabindex', '-1');", 'the same'],
    ["messages.removeAttribute('tabindex')", 'the same'],
    ['messages?.focus({ preventScroll: true });', 'the same'],
  ],
  'session-panel/SessionPanel.tsx': [['    tabIndex={0}', 'the button ◨ in the chip row, outside the panel']],
  'session-panel/use-session-panel.ts': [
    ["closest('[data-session-panel]')) opts.searchBoxRef.current?.focus();", '⇧⌘P hides the panel: the person leaves it, and the list has the keys'],
    ['      box?.focus();', 'goal: sessions, by an arrow'],
    ['      opts.searchBoxRef.current?.focus();', 'goal: sessions, by a letter after another app'],
  ],
  'decide/DecideView.tsx': [
    ['main.current?.focus()', 'no card is left: a button that opens nothing but another round'],
    ['if (isPrompt) openRef.current?.focus();', 'a card that is only a prompt; a question that was open takes them from there (goal: card), and ⌘↩ presses no button'],
    ['      root.focus({ preventScroll: true });', 'the keys were nowhere: the frame has no box'],
    ['      tabIndex={-1}', 'the frame, for the line above'],
  ],
  'quote-reply/reply-box.ts': [
    ['  box.focus();', 'a quote by the mouse or q; a quote by number asks first (quote by number)'],
    ['  box.focus();', 'goal: reply, in focusAtEnd'],
  ],
  'quote-reply/QuoteLayer.tsx': [['tabIndex={-1}', 'the buttons beside selected text: for the mouse, the keys are q and t']],
  'session-identity-ui.tsx': [
    ['            tabIndex={empty ? -1 : 0}', 'a line of the details (⌘I), which has no question'],
    ['                e.currentTarget.focus({ preventScroll: true });', 'the details: the pointer moves the line that has the keys'],
    ['      ?.focus();', 'the details: ↑ ↓'],
    ['    else dialogRef.current?.focus();', 'the details open'],
    ['        tabIndex={-1}', 'the details, for the line above'],
    ['        tabIndex={0}', 'the right-click menu'],
    ['        ref={(el) => el?.focus()}', 'the right-click menu opens'],
  ],
  'switcher/use-keyboard-layers.ts': [
    ['paletteInputRef.current?.focus();', 'the command palette is open above the view'],
    ['return focusMessages(messages);', 'goal: messages (window came back)'],
    ["querySelector<HTMLElement>('[tabindex=\"0\"]')", 'a menu or the details: with a question on screen the line above has returned'],
    ['    target.focus({ preventScroll: true });', 'goal: reply (window came back), or the layer that is open'],
  ],
  'reply-images/use-reply-files.ts': [['e.currentTarget.focus();', 'files were dropped on this very box']],
};

const read = (): Record<string, string[]> => {
  const files = [...FILES, ...FOLDERS.flatMap((d) => fs.readdirSync(path.join(SRC, d)).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.')).map((f) => `${d}/${f}`))];
  return Object.fromEntries(
    files.flatMap((file) => {
      const lines = fs
        .readFileSync(path.join(SRC, file), 'utf-8')
        .split('\n')
        .filter((l) => TOUCHES.test(l) && !/^\s*(\/\/|\*|\/\*|import )/.test(l));
      return lines.length ? [[file, lines]] : [];
    }),
  );
};

it('nothing in these views sets the focus without having been thought about', () => {
  const found = read();
  const strange = Object.entries(found).flatMap(([file, lines]) => {
    // Each entry stands for one line: a second one like it is new.
    const left = [...(KNOWN[file] ?? [])];
    return lines.filter((line) => {
      const at = left.findIndex(([piece]) => (piece.startsWith(' ') ? line.startsWith(piece) : line.includes(piece)));
      if (at < 0) return true;
      left.splice(at, 1);
      return false;
    }).map((line) => `${file}: ${line.trim()}`);
  });
  expect(strange, 'ask keyboardGoal, or add the line here with its reason').toEqual([]);
});

it('the list has no line that is gone', () => {
  const found = read();
  const gone = Object.entries(KNOWN).flatMap(([file, known]) => {
    const lines = [...(found[file] ?? [])];
    return known.filter(([piece]) => {
      const at = lines.findIndex((line) => (piece.startsWith(' ') ? line.startsWith(piece) : line.includes(piece)));
      if (at >= 0) lines.splice(at, 1);
      return at < 0;
    }).map(([piece]) => `${file}: ${piece.trim()}`);
  });
  expect(gone).toEqual([]);
});
