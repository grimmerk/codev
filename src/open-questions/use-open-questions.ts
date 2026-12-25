/** The questions a session has asked since the user last wrote to it, for the block above its reply box. */
import { useEffect, useState } from 'react';

import type { OpenQuestion } from '../cli/open-questions';

/** Settings → Sessions → Open questions. */
export const QUESTIONS_SETTING_KEY = 'codev-open-questions';
/** The block is one line until it is opened, and stays as it was left. */
export const QUESTIONS_UNFOLDED_KEY = 'codev-open-questions-unfolded';

const stored = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

export const store = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Best effort, like the row density.
  }
};

export const readQuestionsSetting = (): boolean => stored(QUESTIONS_SETTING_KEY) !== 'off';
export const readUnfolded = (): boolean => stored(QUESTIONS_UNFOLDED_KEY) === '1';

const NONE: OpenQuestion[] = [];

export const useOpenQuestions = (
  /** The transcript; null for one that takes no reply. */
  file: string | null,
  /** Changes when something was said: only then is the file read again. */
  said: string,
  /** What is asked when the file shows nothing more exact (decide mode, which has questions also with the setting off). */
  known: OpenQuestion | null = null,
): {
  questions: OpenQuestion[];
  /** A reply was sent at `at`: what was asked before is answered, also before the transcript says so. */
  answered: (at: number) => void;
} => {
  // Read when a view opens: a change in Settings counts from the next one.
  const [on] = useState(readQuestionsSetting);
  const [asked, setAsked] = useState<OpenQuestion[] | null>(null);
  const [answeredAt, setAnsweredAt] = useState(0);
  useEffect(() => {
    if ((!on && !known) || !file) return;
    let here = true;
    window.electronAPI.openQuestions(file).then(
      // No answer is not "none": what is shown stays, and the next turn asks again.
      (got) => here && setAsked((was) => got ?? was ?? NONE),
      () => undefined,
    );
    return () => {
      here = false;
    };
  }, [on, file, said]);
  // Not before the file was read: the exact ones would push it aside a moment later.
  const all = asked?.length || !asked || !known ? (asked ?? NONE) : [known];
  return {
    questions: answeredAt ? all.filter((q) => q.since > answeredAt) : all,
    answered: setAnsweredAt,
  };
};
