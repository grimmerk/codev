import { describe, expect, it } from 'vitest';

import { type Choice, noChoice, type Question } from '../pill-question';
import { createAskDrafts, digitOf, isAnswerKey, isComplete, isSameAsk, nextQuestion, pickByNumber, usedChoices, wasOvertaken } from './ask-choices';

const q = (over: Partial<Question> = {}): Question => ({
  question: 'Which color?', header: '', multiSelect: false, hasPreviews: false,
  options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }], ...over,
});
const several = q({ question: 'Which fruits?', multiSelect: true });

describe('choosing by number', () => {
  it('chooses, replaces, and never takes back in a one-choice question', () => {
    let c: Choice[] = [noChoice()];
    c = pickByNumber([q()], c, 0, 1)!;
    expect(c).toEqual([{ picked: [1], text: '' }]);
    expect(pickByNumber([q()], c, 0, 1)).toEqual(c); // pressed twice
    expect(pickByNumber([q()], c, 0, 0)).toEqual([{ picked: [0], text: '' }]);
    expect(pickByNumber([q()], c, 0, 2)).toBeNull();
    expect(pickByNumber([q()], c, 1, 0)).toBeNull();
  });

  it('toggles where several can be chosen, and leaves the other questions alone', () => {
    const c = pickByNumber([q(), several], [{ picked: [0], text: '' }, noChoice()], 1, 1)!;
    expect(c).toEqual([{ picked: [0], text: '' }, { picked: [1], text: '' }]);
    expect(pickByNumber([q(), several], c, 1, 1)![1].picked).toEqual([]);
  });

  it('goes to the first question without an answer', () => {
    const all = [q(), several];
    expect(nextQuestion(all, [noChoice(), noChoice()])).toBe(0);
    expect(nextQuestion(all, [{ picked: [0], text: '' }, noChoice()])).toBe(1);
    expect(nextQuestion(all, [{ picked: [], text: 'teal' }, { picked: [0], text: '' }])).toBe(1);
  });

  it('knows the number keys of other layouts', () => {
    expect([{ key: '3' }, { key: '&', code: 'Digit1' }, { key: '9', code: 'Numpad9' }, { key: '0' }, { key: 'a', code: 'KeyA' }].map(digitOf)).toEqual([2, 0, 8, null, null]);
  });
});

describe('what is sent', () => {
  it('is complete only with an answer to every question', () => {
    const all = [q(), several];
    expect(isComplete(all, [{ picked: [0], text: '' }, noChoice()])).toBe(false);
    expect(isComplete(all, [{ picked: [], text: ' ' }, { picked: [0], text: '' }])).toBe(false);
    expect(isComplete(all, [{ picked: [], text: 'teal' }, { picked: [0], text: 'x' }])).toBe(true);
  });

  it('an own text next to a chosen option is not sent in a one-choice question', () => {
    expect(usedChoices([q()], [{ picked: [1], text: 'teal' }])).toEqual([{ picked: [1], text: '' }]);
  });

  it('keeps choices that were not sent, for the newest questions', () => {
    const askDrafts = createAskDrafts();
    for (let i = 0; i < 25; i++) askDrafts.set(`r${i}`, 's', [{ picked: [i], text: '' }]);
    expect(askDrafts.get('r0')).toBeUndefined();
    expect(askDrafts.get('r24')).toEqual([{ picked: [24], text: '' }]);
    askDrafts.drop('r24');
    expect(askDrafts.get('r24')).toBeUndefined();
  });

  it('gives back the words for a question that ended: not those of the open one, of another session, or on their way', () => {
    const drafts = createAskDrafts();
    drafts.set('open', 's', [{ picked: [], text: 'still writing' }]);
    drafts.set('chosen', 's', [{ picked: [1], text: ' ' }]);
    drafts.set('other', 'x', [{ picked: [], text: 'elsewhere' }]);
    drafts.set('ended', 's', [{ picked: [0], text: 'first ' }, { picked: [], text: 'second' }]);
    expect(drafts.left('s', 'open')).toEqual([{ id: 'ended', text: 'first\n\nsecond' }]);
    drafts.sending('ended', true);
    expect(drafts.left('s', 'open')).toEqual([]);
    drafts.sending('ended', false); // refused
    expect(drafts.left('s', undefined).map((l) => l.id)).toEqual(['open', 'ended']);
    drafts.drop('ended');
    expect(drafts.left('s', 'open')).toEqual([]);
  });
});

it('finds the open question in the transcript, also when it was cut there', () => {
  const long = 'x'.repeat(9000);
  expect(isSameAsk([{ question: `${long.slice(0, 4000)}\n… (5000 more characters)` }], { questions: [q({ question: long })] })).toBe(true);
  expect(isSameAsk([{ question: 'Which colour?' }], { questions: [q()] })).toBe(false);
  expect(isSameAsk([{ question: 'Which color?' }], { questions: [q(), several] })).toBe(false);
});

it('⌘↩ is for the question while it is open and for a moment after, else for the reply', () => {
  expect(isAnswerKey(true, 0, 5000)).toBe(true);
  expect(isAnswerKey(false, 4500, 5000)).toBe(true);
  expect(isAnswerKey(false, 3000, 5000)).toBe(false);
  expect(isAnswerKey(false, 0, 1_800_000_000_000)).toBe(false);
});

it('sees that the terminal was faster', () => {
  const sent = { 'Which color?': 'Blue' };
  expect(wasOvertaken(sent, { 'Which color?': 'Blue' })).toBe(false);
  expect(wasOvertaken(sent, { 'Which color?': 'Red' })).toBe(true);
  expect(wasOvertaken(sent, { 'An older question?': 'Yes' })).toBeNull();
});
