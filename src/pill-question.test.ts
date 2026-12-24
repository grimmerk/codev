import { describe, expect, it } from 'vitest';

import {
  buildAnswers,
  type Choice,
  currentRequest,
  foldedAfter,
  MAX_ANSWER_TEXT,
  noChoice,
  parseQuestions,
  pickOption,
  type Question,
  stepRequest,
  typeText,
  usedChoice,
} from './pill-question';

const raw = (over = {}) => ({ question: 'Which?', header: 'H', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }], ...over });
const one = (parseQuestions({ questions: [raw()] }) as Question[])[0];
const many = (parseQuestions({ questions: [raw({ multiSelect: true })] }) as Question[])[0];
const c = (picked: number[], text = ''): Choice => ({ picked, text });

describe('parseQuestions', () => {
  it('reads questions, and says when an option has a preview', () => {
    expect(parseQuestions({ questions: [raw({ options: [{ label: 'A', description: 'd', preview: 'x' }] })] })).toEqual([
      { question: 'Which?', header: 'H', multiSelect: false, options: [{ label: 'A', description: 'd' }], hasPreviews: true },
    ]);
  });

  it('refuses what could not be answered unambiguously', () => {
    for (const questions of [undefined, {}, [], [null], [raw({ question: ' ' })], [raw({ options: [] })], [raw({ options: [{ label: '' }] })], [raw({ options: [null] })],
      // Answers are keyed by the text.
      [raw(), raw({ header: 'other' })]]) {
      expect(parseQuestions({ questions })).toBeNull();
    }
  });
});

describe('choosing', () => {
  it('one choice: the last thing the user did counts, an option or their own text', () => {
    let x = pickOption(one, noChoice(), 0);
    x = pickOption(one, x, 2);
    expect(x).toEqual(c([2]));
    x = typeText(one, x, 'mine');
    expect(x).toEqual(c([], 'mine'));
    x = pickOption(one, x, 1);
    expect(buildAnswers([one], [usedChoice(one, x)])).toEqual({ 'Which?': 'B' });
    // A wrong click does not cost the text: taking it back makes the text count again.
    expect(buildAnswers([one], [usedChoice(one, pickOption(one, x, 1))])).toEqual({ 'Which?': 'mine' });
    expect(usedChoice(many, c([1], 'mine'))).toEqual(c([1], 'mine'));
  });

  it('several: options toggle and the own text comes on top', () => {
    let x = pickOption(many, noChoice(), 2);
    x = typeText(many, pickOption(many, x, 0), 'mine');
    expect(x).toEqual(c([0, 2], 'mine'));
    expect(pickOption(many, x, 0)).toEqual(c([2], 'mine'));
  });
});

describe('buildAnswers', () => {
  it('joins the labels in the order of the options, the own text last', () => {
    expect(buildAnswers([many], [c([2, 0], ' x, y ')])).toEqual({ 'Which?': 'A, C, x, y' });
    expect(buildAnswers([one], [c([], 'own')])).toEqual({ 'Which?': 'own' });
  });

  it('refuses everything that is not a complete choice from these options', () => {
    for (const bad of [
      null, {}, [], [null], [c([0]), c([0])], [c([])], [c([], '  \n')], [c([0], 'both')], [c([0, 1])],
      [c([3])], [c([-1])], [c([0.5])], [{ picked: ['0'], text: '' }], [{ picked: [0] }], [c([], 'x'.repeat(MAX_ANSWER_TEXT + 1))],
    ]) {
      expect(buildAnswers([one], bad), JSON.stringify(bad)?.slice(0, 60)).toBeNull();
    }
    expect(buildAnswers([many], [c([1, 1])])).toBeNull();
  });

  it('a question named like an object property is a question', () => {
    const q = { ...one, question: '__proto__' };
    expect(JSON.stringify(buildAnswers([q], [c([0])]))).toBe('{"__proto__":"A"}');
  });
});

describe('several requests waiting', () => {
  it('a new request does not take the place of the one being read', () => {
    expect(currentRequest(['a'], 'a', ['a', 'b'])).toBe('a');
    expect(currentRequest(['a', 'b'], 'a', ['a', 'b'])).toBe('a');
    expect(currentRequest([], null, ['a', 'b'])).toBe('a');
  });

  it('an answered one makes room for the next, the last for the one before it', () => {
    expect(currentRequest(['a', 'b', 'c'], 'b', ['a', 'c'])).toBe('c');
    expect(currentRequest(['a', 'b'], 'b', ['a'])).toBe('a');
    expect(currentRequest(['a', 'b', 'c'], 'a', ['c', 'd'])).toBe('c');
    expect(currentRequest(['a'], 'a', [])).toBeNull();
  });

  it('steps through all of them, around the ends', () => {
    expect(stepRequest(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(stepRequest(['a', 'b', 'c'], 'a', -1)).toBe('c');
    expect(stepRequest(['a', 'b'], 'gone', 1)).toBe('a');
  });

  it('stays folded through a republish and an answer, until something new asks', () => {
    expect(foldedAfter(true, ['a', 'b'], ['b'])).toBe(true);
    expect(foldedAfter(true, ['a'], ['a', 'b'])).toBe(false);
    expect(foldedAfter(true, ['a'], ['b'])).toBe(false);
    expect(foldedAfter(true, ['a'], [])).toBe(false);
    expect(foldedAfter(false, ['a'], ['a'])).toBe(false);
  });
});
