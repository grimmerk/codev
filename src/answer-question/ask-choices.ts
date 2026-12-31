/**
 * What a person has chosen on the card of an open question, and which key
 * does what there. Pure. What a choice means and when it is complete is
 * `pill-question.ts`, the same rules as on the notch pill.
 */
import type { OpenAsk } from '../session-asks';
import { buildAnswers, type Choice, noChoice, pickOption, type Question, usedChoice } from '../pill-question';

/**
 * A card takes nothing for this long after it came up: a click or a key that
 * was meant for the question before it must not answer this one.
 */
export const SETTLE_MS = 600;

/** Two presses closer than this are one that was made twice. */
export const DOUBLE_PRESS_MS = 300;

/** The choices as they would be sent. */
export const usedChoices = (questions: readonly Question[], choices: readonly Choice[]): Choice[] =>
  questions.map((q, n) => usedChoice(q, choices[n] ?? noChoice()));

export const isAnswered = (q: Question, c: Choice | undefined): boolean =>
  !!c && buildAnswers([q], [usedChoice(q, c)]) !== null;

export const isComplete = (questions: readonly Question[], choices: readonly Choice[]): boolean =>
  buildAnswers([...questions], usedChoices(questions, choices)) !== null;

/** The question a number is for, with the keyboard on none of them: the first without an answer, else the last. */
export const nextQuestion = (questions: readonly Question[], choices: readonly Choice[]): number => {
  const at = questions.findIndex((q, n) => !isAnswered(q, choices[n]));
  return at < 0 ? questions.length - 1 : at;
};

/**
 * Number `i + 1` was pressed for question `n`. In a one-choice question it
 * chooses and never takes back: a second press must not undo the first.
 * Null: there is no such option.
 */
export const pickByNumber = (questions: readonly Question[], choices: readonly Choice[], n: number, i: number): Choice[] | null => {
  const q = questions[n];
  const c = choices[n] ?? noChoice();
  if (!q || !q.options[i]) return null;
  const next = !q.multiSelect && c.picked.includes(i) ? c : pickOption(q, c, i);
  return questions.map((_, m) => (m === n ? next : choices[m] ?? noChoice()));
};

/** 1 to 9 as 0 to 8, by the key's place, so that other layouts and input methods have it too; else null. */
export const digitOf = (e: { key: string; code?: string }): number | null => {
  const d = /^[1-9]$/.test(e.key) ? e.key : /^(?:Digit|Numpad)([1-9])$/.exec(e.code ?? '')?.[1];
  return d ? Number(d) - 1 : null;
};

/**
 * Does ⌘↩ belong to a question now? Also for a moment after it went: the key
 * may have been pressed for it. `wentAt`: epoch ms, 0 when none did.
 */
export const isAnswerKey = (isOpen: boolean, wentAt: number, now: number): boolean => isOpen || now - wentAt < 1000;

interface Draft {
  sessionId: string;
  choices: Choice[];
  /** The answer is on its way. */
  isSending?: true;
}

/** Words that were written for a question which is not open any more. */
export interface LeftWords {
  id: string;
  text: string;
}

/**
 * What was chosen or written and not sent, by request: the view can be closed
 * and opened again, and a question can end in the middle of a sentence.
 */
export const createAskDrafts = (keep = 20) => {
  const drafts = new Map<string, Draft>();
  return {
    get: (id: string): Choice[] | undefined => drafts.get(id)?.choices,
    set: (id: string, sessionId: string, choices: Choice[]): void => {
      drafts.delete(id);
      drafts.set(id, { sessionId, choices });
      if (drafts.size > keep) drafts.delete(drafts.keys().next().value as string);
    },
    sending: (id: string, on: boolean): void => {
      const draft = drafts.get(id);
      if (!draft) return;
      if (on) draft.isSending = true;
      else delete draft.isSending;
    },
    drop: (id: string): void => void drafts.delete(id),
    /** The own words for questions of this session other than the open one. What was only chosen is not worth keeping. */
    left: (sessionId: string, openId: string | undefined): LeftWords[] =>
      [...drafts]
        .filter(([id, d]) => d.sessionId === sessionId && id !== openId && !d.isSending)
        .map(([id, d]) => ({ id, text: d.choices.map((c) => c.text.trim()).filter(Boolean).join('\n\n') }))
        .filter((l) => l.text),
  };
};
export const askDrafts = createAskDrafts();

/** "Red · Apple, Pear": the answers in one line. */
export const answersLine = (answers: Record<string, string>): string =>
  Object.values(answers).join(' · ').replace(/\s+/g, ' ');

/** Is this question of the transcript the one that is open? Long texts are cut there. */
export const isSameAsk = (asked: readonly { question: string }[], ask: Pick<OpenAsk, 'questions'>): boolean =>
  asked.length === ask.questions.length &&
  asked.every((q, n) => q.question.slice(0, 1000) === ask.questions[n].question.slice(0, 1000));

/**
 * The transcript has another answer than the one that was sent: the terminal
 * was answered at the same moment, and Claude Code took that one. Null while
 * the transcript has none for these questions.
 */
export const wasOvertaken = (sent: Record<string, string>, got: Record<string, string>): boolean | null => {
  const texts = Object.keys(sent);
  if (!texts.length || !texts.every((q) => got[q] !== undefined)) return null;
  return texts.some((q) => got[q] !== sent[q]);
};
