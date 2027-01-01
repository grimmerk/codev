import { describe, expect, it } from 'vitest';

import { beginsNothing, type Goal, type Happened, type Holder, holderOf, keyboardGoal, spotAfter, type View } from './keyboard';

const VIEWS: View[] = ['window', 'panel', 'decide'];
const HOLDERS: Holder[] = ['card', 'own text', 'messages', 'reply', 'empty reply', 'nowhere', 'decide button', 'elsewhere'];
/** Neither on a question nor where one leaves the keys. */
const OFF_CARD = HOLDERS.filter((h) => h !== 'card' && h !== 'own text' && h !== 'messages');
const shown = (openBefore: boolean, touched: boolean): Happened => ({ what: 'question shown', openBefore, touched });

/** [what happened, who has the keyboard, where it goes in: ⌘O, side panel, decide mode] */
const TABLE: [Happened, Holder[], Goal, Goal, Goal][] = [
  [{ what: 'opened', canReply: true }, ['nowhere'], 'reply', 'stay', 'stay'],
  [{ what: 'opened', canReply: false }, ['nowhere'], 'find', 'stay', 'stay'],
  [{ what: 'reply asked for' }, HOLDERS, 'reply', 'reply', 'reply'],
  [shown(true, false), ['nowhere', 'empty reply', 'decide button'], 'card', 'stay', 'card'],
  [shown(true, false), ['card', 'own text', 'messages', 'reply', 'elsewhere'], 'stay', 'stay', 'stay'],
  [shown(true, true), HOLDERS, 'stay', 'stay', 'stay'],
  [shown(false, false), HOLDERS, 'stay', 'stay', 'stay'],
  [shown(false, true), HOLDERS, 'stay', 'stay', 'stay'],
  [{ what: 'question asked for' }, HOLDERS, 'card', 'card', 'card'],
  [{ what: 'question went' }, ['card', 'own text'], 'messages', 'messages', 'messages'],
  [{ what: 'question went' }, ['messages', 'reply', 'empty reply', 'nowhere', 'decide button', 'elsewhere'], 'stay', 'stay', 'stay'],
  [{ what: 'answered' }, ['nowhere'], 'messages', 'messages', 'next'],
  [{ what: 'answered' }, ['card', 'own text', 'messages', 'reply', 'empty reply', 'elsewhere'], 'stay', 'stay', 'next'],
  [{ what: 'reply came back', done: true, away: false }, OFF_CARD, 'reply', 'sessions', 'next'],
  [{ what: 'reply came back', done: true, away: true }, OFF_CARD, 'stay', 'sessions', 'next'],
  [{ what: 'reply came back', done: false, away: false }, OFF_CARD, 'reply', 'reply', 'reply'],
  [{ what: 'reply came back', done: false, away: true }, OFF_CARD, 'stay', 'stay', 'stay'],
  [{ what: 'reply came back', done: true, away: false }, ['card', 'own text'], 'stay', 'stay', 'stay'],
  [{ what: 'reply came back', done: false, away: false }, ['card', 'own text'], 'stay', 'stay', 'stay'],
  [{ what: 'reply came back', done: true, away: false }, ['messages'], 'stay', 'stay', 'next'],
  [{ what: 'reply came back', done: false, away: false }, ['messages'], 'stay', 'stay', 'stay'],
  [{ what: 'quote by number', afterCard: true }, HOLDERS, 'stay', 'stay', 'stay'],
  [{ what: 'quote by number', afterCard: false }, HOLDERS, 'reply', 'reply', 'reply'],
  [{ what: 'window came back', asked: true }, ['nowhere', 'elsewhere', 'decide button'], 'messages', 'sessions', 'messages'],
  [{ what: 'window came back', asked: false }, ['nowhere', 'elsewhere', 'decide button'], 'reply', 'sessions', 'reply'],
  [{ what: 'window came back', asked: true }, ['card', 'own text', 'messages', 'reply'], 'stay', 'stay', 'stay'],
  [{ what: 'window came back', asked: false }, ['card', 'own text', 'messages', 'reply'], 'stay', 'stay', 'stay'],
  [{ what: 'window came back', asked: false, justClicked: true }, ['empty reply'], 'stay', 'stay', 'stay'],
  [{ what: 'window came back', asked: false, justClicked: false }, ['empty reply'], 'stay', 'sessions', 'stay'],
  [{ what: 'search asked for' }, ['card', 'own text'], 'stay', 'stay', 'stay'],
  [{ what: 'search asked for' }, ['messages', 'reply', 'empty reply', 'nowhere', 'elsewhere'], 'sessions', 'sessions', 'sessions'],
  [{ what: 'panel clicked' }, ['nowhere', 'messages'], 'sessions', 'sessions', 'sessions'],
  [{ what: 'panel clicked' }, ['card', 'own text', 'reply', 'empty reply', 'elsewhere'], 'stay', 'stay', 'stay'],
  [{ what: 'arrow in the panel' }, ['nowhere', 'messages', 'empty reply'], 'sessions', 'sessions', 'sessions'],
  [{ what: 'arrow in the panel' }, ['card', 'own text', 'reply', 'elsewhere'], 'stay', 'stay', 'stay'],
  [{ what: 'letter after another app' }, ['messages'], 'stay', 'sessions', 'stay'],
  [{ what: 'letter after another app' }, ['card', 'own text', 'reply', 'empty reply', 'nowhere', 'decide button', 'elsewhere'], 'stay', 'stay', 'stay'],
];

describe('who gets the keyboard', () => {
  it.each(TABLE)('%j from %j', (event, holders, ...goals) => {
    for (const holder of holders) expect(VIEWS.map((view) => keyboardGoal(view, holder, event))).toEqual(goals);
  });

  const REPLIES = [true, false].flatMap((done) => [true, false].map((away) => ({ what: 'reply came back', done, away })));
  const BACK = [true, false].map((asked) => ({ what: 'window came back', asked }));
  // The two rules, over everything there is, so that a new line of the table cannot break them.
  it('a question that comes by itself never takes it', () => {
    for (const view of VIEWS) for (const holder of HOLDERS) for (const touched of [true, false]) expect(keyboardGoal(view, holder, shown(false, touched))).toBe('stay');
  });

  it('what leaves a card never lands in a box that can send, search or resume', () => {
    for (const view of VIEWS)
      for (const holder of ['card', 'own text', 'messages', 'nowhere'] as const)
        for (const event of [{ what: 'question went' }, { what: 'answered' }, { what: 'quote by number', afterCard: true }, ...(holder === 'nowhere' ? [] : [...REPLIES, ...BACK])] as Happened[]) {
          const goal = keyboardGoal(view, holder, event);
          expect(['reply', 'find', 'sessions']).not.toContain(goal);
          // Decide mode goes on to another session: a view that opens, with rules of its own for a key meant for the last one.
          if (goal === 'next') expect(view).toBe('decide');
        }
  });
});

it('a held modifier or the ↩ that opened the view begins nothing', () => {
  expect(['Meta', 'Enter', 'Shift'].every(beginsNothing)).toBe(true);
  expect(['1', 'a', 'ArrowUp', 'Escape', ' '].some(beginsNothing)).toBe(false);
});

describe('inside a card', () => {
  const step = (question: number, at: number | 'own', key: Parameters<typeof spotAfter>[3]) => spotAfter([3, 2], [1, 0], { question, at }, key);

  it('↑ and ↓ go through the options, the own text and on to the next question, and stop at the ends', () => {
    expect(step(0, 0, 'up')).toBeNull();
    expect(step(0, 1, 'up')).toEqual({ question: 0, at: 0 });
    expect(step(0, 1, 'down')).toEqual({ question: 0, at: 2 });
    expect(step(0, 2, 'down')).toEqual({ question: 0, at: 'own' });
    expect(step(0, 'own', 'up')).toEqual({ question: 0, at: 2 });
    expect(step(0, 'own', 'down')).toEqual({ question: 1, at: 0 });
    expect(step(1, 'own', 'down')).toBeNull();
  });

  it('Esc leaves the own text for the chosen option, and a number goes on to the next question', () => {
    expect(step(0, 'own', 'escape')).toEqual({ question: 0, at: 1 });
    expect(step(0, 2, 'escape')).toBeNull();
    expect(step(0, 2, { goTo: 1 })).toEqual({ question: 1, at: 0 });
    expect(step(0, 2, { goTo: 0 })).toBeNull();
  });
});

describe('holderOf', () => {
  /** An element that is inside, or is, what these selectors name. */
  const el = (is: string[], inside: string[] = [], value = '') => ({ value, matches: (s: string) => is.includes(s), closest: (s: string) => (is.includes(s) || inside.includes(s) ? {} : null) }) as unknown as Element;

  it('tells the places apart by their marks', () => {
    expect(holderOf(null)).toBe('nowhere');
    expect(holderOf(el([], ['[data-ask-card]']))).toBe('card');
    expect(holderOf(el(['[data-ask-own]'], ['[data-ask-card]']))).toBe('own text');
    expect(holderOf(el(['[data-messages]']))).toBe('messages');
    expect(holderOf(el(['[data-reply-box]']))).toBe('empty reply');
    expect(holderOf(el(['[data-reply-box]'], [], 'hi'))).toBe('reply');
    expect(holderOf(el(['[data-decide] button']))).toBe('decide button');
    expect(holderOf(el([]))).toBe('elsewhere');
  });
});
