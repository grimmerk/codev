/**
 * The question a session waits with, for every view that can answer it: the
 * conversation view (⌘O), the side panel, a card of decide mode and the phone
 * page. The notch pill's card comes here for its decision too. So there is one
 * list of open requests (`PermissionBroker`), one rule for a stale one
 * (`look`, right before a decision is applied) and one place that applies it.
 *
 * These views get questions only. A permission prompt (Allow / Deny) stays in
 * the pill and in the terminal; they are told that there is one.
 *
 * No Electron imports. Design: docs/pill-permission-approval-design.md § 4b.
 */
import type { DecideResult, HowEnded, PermissionBroker } from './permission-approval';
import type { Question } from './pill-question';

/** An open question, with what an answer to it must carry. */
export interface OpenAsk {
  id: string;
  nonce: string;
  questions: Question[];
  startedMs: number;
  /** Then only the terminal can answer it. */
  expiresMs: number;
}

export interface SessionAsk {
  ask: OpenAsk | null;
  /** Why a session that waits cannot be answered from here; for one that does not wait it says nothing. */
  why: string;
  /** The question the caller showed is not open any more: what came of it. */
  over?: string;
}

export type AnswerResult =
  | { ok: true; answers: Record<string, string> }
  /** `open`: it still waits, only this answer was not complete. */
  | { ok: false; open: boolean; message: string };

const IN_CODEV = 'It was answered from CodeV: the pill, another window or a phone.';
const OVER: Record<HowEnded, string> = {
  answer: IN_CODEV,
  allow: IN_CODEV,
  deny: 'The turn was stopped from the pill.',
  'answered-elsewhere': 'It was answered in the terminal.',
  timeout: 'The time to answer from CodeV is over. The terminal still asks.',
  'hook-gone': 'The session does not wait for this any more.',
  'session-ended': 'The session has ended.',
  'turned-off': 'Answering from CodeV was turned off. The terminal still asks.',
};
const NOT_OPEN = 'This question is not open any more.';

export interface SessionAsksDeps {
  broker: PermissionBroker;
  /** End every request that is over by now (answered in the terminal, session gone). */
  look: () => void;
  /** Two paths of one transcript: an account's folder can be a link to another's. */
  isSameFile: (a: string, b: string) => boolean;
  /** Is CodeV asked at all (Settings → Sessions)? */
  isOn: () => boolean | Promise<boolean>;
  /** A decision went to this session. */
  onApplied: (sessionId: string) => void;
}

export const createSessionAsks = ({ broker, look, isSameFile, isOn, onApplied }: SessionAsksDeps) => {
  /**
   * Two accounts can each have a session with one id. The view shows one
   * transcript, and only a question from that one belongs under it.
   */
  const waitingWith = (sessionId: string, transcript?: string) => {
    const others = broker
      .list()
      .filter(({ request }) => transcript && request.transcriptPath && !isSameFile(transcript, request.transcriptPath))
      .map((p) => p.id);
    return broker.views().filter((r) => r.sessionId === sessionId && !others.includes(r.id));
  };

  const why = async (sessionId: string, transcript?: string): Promise<string> => {
    const [prompt] = waitingWith(sessionId, transcript);
    if (prompt && prompt.toolName === 'AskUserQuestion') return 'Only the terminal can show this question.';
    if (prompt) return `It asks for permission (${prompt.toolName}): answer in the notch pill or in the terminal.`;
    if (!prompt && waitingWith(sessionId).length > 0) return 'A session with the same id in another account asks: open that one.';
    if (!(await isOn())) {
      return 'To answer questions from CodeV, turn on Settings → Sessions → Answer permission prompts from the pill.';
    }
    if (broker.lastEnded(sessionId) === 'timeout') return OVER.timeout;
    return 'CodeV was not asked about this one: the session is older than the setting, or it is a dialog of the terminal.';
  };

  /** Every decision, wherever it was made, goes through here. */
  const decide = (id: unknown, sessionId: unknown, nonce: unknown, behavior: unknown, choices?: unknown): DecideResult => {
    look();
    const result = broker.decide(id, sessionId, nonce, behavior, choices);
    if (result === 'applied') onApplied(sessionId as string);
    return result;
  };

  const refusal = (id: unknown, result: DecideResult): AnswerResult => {
    if (result === 'bad-answer') {
      return { ok: false, open: true, message: 'Not sent: every question needs an answer.' };
    }
    const how = broker.ended(id);
    return { ok: false, open: false, message: `Nothing was sent. ${how ? OVER[how] : NOT_OPEN}` };
  };

  return {
    decide,

    /** What the session asks now. `transcript`: the one the caller shows; `shown`: the question on its screen, if any. */
    of: async (sessionId: string, transcript?: string, shown?: string): Promise<SessionAsk> => {
      const reason = await why(sessionId, transcript);
      const open = waitingWith(sessionId, transcript).find((r) => r.questions);
      const ask = open
        ? { id: open.id, nonce: open.nonce, questions: open.questions as Question[], startedMs: open.startedMs, expiresMs: open.expiresMs }
        : null;
      const how = shown && shown !== ask?.id ? broker.ended(shown) : null;
      return { ask, why: ask ? '' : reason, ...(shown && shown !== ask?.id ? { over: how ? OVER[how] : NOT_OPEN } : {}) };
    },

    /** The answers that `answer` would send; sends nothing (the phone's first tap). */
    check: (id: unknown, sessionId: unknown, nonce: unknown, choices: unknown): AnswerResult => {
      look();
      const answers = broker.answersFor(id, sessionId, nonce, choices);
      return typeof answers === 'string' ? refusal(id, answers) : { ok: true, answers };
    },

    /** Send the answers to the session that asked, once. */
    answer: (id: unknown, sessionId: unknown, nonce: unknown, choices: unknown): AnswerResult => {
      const answers = broker.answersFor(id, sessionId, nonce, choices);
      const result = decide(id, sessionId, nonce, 'answer', choices);
      return result === 'applied' && typeof answers !== 'string' ? { ok: true, answers } : refusal(id, result);
    },
  };
};

export type SessionAsks = ReturnType<typeof createSessionAsks>;
