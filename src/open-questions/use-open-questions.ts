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

export const useOpenQuestions = (
  /** The transcript; null for one that takes no reply. */
  file: string | null,
  /** Changes when something was said: only then is the file read again. */
  said: string,
): {
  questions: OpenQuestion[];
  /** A reply was sent at `at`: what was asked before is answered, also before the transcript says so. */
  answered: (at: number) => void;
} => {
  // Read when a view opens: a change in Settings counts from the next one.
  const [on] = useState(readQuestionsSetting);
  const [asked, setAsked] = useState<OpenQuestion[]>([]);
  const [answeredAt, setAnsweredAt] = useState(0);
  useEffect(() => {
    if (!on || !file) return;
    let here = true;
    window.electronAPI.openQuestions(file).then(
      // No answer is not "none": what is shown stays, and the next turn asks again.
      (got) => here && got && setAsked(got),
      () => undefined,
    );
    return () => {
      here = false;
    };
  }, [on, file, said]);
  return {
    questions: answeredAt ? asked.filter((q) => q.since > answeredAt) : asked,
    answered: setAnsweredAt,
  };
};
