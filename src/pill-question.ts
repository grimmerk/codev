/**
 * A question with options (Claude Code's `AskUserQuestion` tool) on the notch
 * pill's card: reading it from the hook input, what the user has chosen so
 * far, and the answer that goes back. Pure, and shared by the page (is Send
 * possible yet?) and main (is what the page sent a valid answer to THIS
 * request?), so that the two cannot disagree.
 *
 * The page sends the numbers of the options, never their text: the answer is
 * built from the pending request's own options plus what the user typed.
 * Design: docs/pill-permission-approval-design.md § 4a.
 */

export const QUESTION_TOOL = 'AskUserQuestion';

export interface QuestionOption {
  label: string;
  description: string;
}

export interface Question {
  question: string;
  header: string;
  multiSelect: boolean;
  options: QuestionOption[];
  /** An option carries a `preview` (a mock-up, code): shown only in the terminal. */
  hasPreviews: boolean;
}

/** The longest text of the user's own that is passed on, in characters. */
export const MAX_ANSWER_TEXT = 4000;

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * The questions of a tool input, or null when the card could not answer them
 * unambiguously: then it only shows the input, with Open. The answers are
 * keyed by the question's text, so two questions with one text cannot be told
 * apart. Pure.
 */
export const parseQuestions = (toolInput: Record<string, unknown>): Question[] | null => {
  const raw = toolInput.questions;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: Question[] = [];
  const seen = new Set<string>();
  for (const q of raw) {
    if (!q || typeof q !== 'object') return null;
    const question = text(q.question);
    if (!question.trim() || seen.has(question)) return null;
    seen.add(question);
    if (!Array.isArray(q.options) || q.options.length === 0) return null;
    const options: QuestionOption[] = [];
    for (const o of q.options) {
      const label = text(o?.label);
      if (!label.trim()) return null;
      options.push({ label, description: text(o.description) });
    }
    out.push({
      question,
      header: text(q.header),
      multiSelect: q.multiSelect === true,
      options,
      hasPreviews: q.options.some((o: any) => text(o?.preview) !== ''),
    });
  }
  return out;
};

/** What the user has chosen for one question: option numbers, and their own text. */
export interface Choice {
  picked: number[];
  text: string;
}

export const noChoice = (): Choice => ({ picked: [], text: '' });

/**
 * A click on option `i`. One-choice questions: it replaces the choice (a
 * second click takes it back); the own text stays in the field, unused, so a
 * wrong click does not cost it. Several: it toggles. Pure.
 */
export const pickOption = (q: Question, c: Choice, i: number): Choice => {
  const on = c.picked.includes(i);
  if (!q.multiSelect) return { ...c, picked: on ? [] : [i] };
  const picked = on ? c.picked.filter((n) => n !== i) : [...c.picked, i].sort((a, b) => a - b);
  return { ...c, picked };
};

/** Typing in the own-text field. For a one-choice question it takes the place of the option. Pure. */
export const typeText = (q: Question, c: Choice, value: string): Choice => ({
  picked: q.multiSelect || !value.trim() ? c.picked : [],
  text: value,
});

/** What counts of a choice: with an option picked, a one-choice question ignores the own text. Pure. */
export const usedChoice = (q: Question, c: Choice): Choice =>
  !q.multiSelect && c.picked.length > 0 ? { ...c, text: '' } : c;

/**
 * The answers as Claude Code reads them (question text → answer; several
 * choices joined with ", ", the own text last), or null when `raw` is not a
 * complete, valid choice for these questions: a question left open, an option
 * that does not exist, two answers to a one-choice question, a text that is
 * too long. `raw` comes from the page. Pure.
 */
export const buildAnswers = (questions: Question[], raw: unknown): Record<string, string> | null => {
  if (!Array.isArray(raw) || raw.length !== questions.length) return null;
  const answers: [string, string][] = [];
  for (let n = 0; n < questions.length; n++) {
    const q = questions[n];
    const c = raw[n] as Partial<Choice> | null;
    if (!c || !Array.isArray(c.picked) || typeof c.text !== 'string') return null;
    const picked = [...new Set(c.picked)];
    if (picked.length !== c.picked.length) return null;
    if (!picked.every((i) => Number.isInteger(i) && i >= 0 && i < q.options.length)) return null;
    const own = c.text.trim();
    if (own.length > MAX_ANSWER_TEXT) return null;
    const parts = picked.sort((a, b) => a - b).map((i) => q.options[i].label);
    if (own) parts.push(own);
    if (parts.length === 0 || (!q.multiSelect && parts.length > 1)) return null;
    answers.push([q.question, parts.join(', ')]);
  }
  // fromEntries makes own properties, whatever the question's text is.
  return Object.fromEntries(answers);
};

// --- several requests waiting: which one is on the card ---

/**
 * The request the card shows after the list changed: the same one while it
 * waits; when it has gone, the one that took its place in the order (oldest
 * first), or the last. Pure.
 */
export const currentRequest = (
  before: readonly string[],
  current: string | null,
  now: readonly string[],
): string | null => {
  if (now.length === 0) return null;
  if (current !== null && now.includes(current)) return current;
  const at = current === null ? 0 : before.indexOf(current);
  // The first request after the one that left which still waits.
  const next = before.slice(at + 1).find((id) => now.includes(id));
  return next ?? now[Math.min(Math.max(at, 0), now.length - 1)];
};

/** `‹` and `›` around the ends. Pure. */
export const stepRequest = (ids: readonly string[], current: string | null, by: 1 | -1): string | null => {
  if (ids.length === 0) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return ids[0];
  return ids[(at + by + ids.length) % ids.length];
};

/** Folded stays folded, until a request arrives that was not there, or none is left. Pure. */
export const foldedAfter = (folded: boolean, before: readonly string[], now: readonly string[]): boolean =>
  folded && now.length > 0 && now.every((id) => before.includes(id));
