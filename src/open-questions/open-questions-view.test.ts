import { describe, expect, it } from 'vitest';

import type { OpenQuestion } from '../cli/open-questions';
import { quotesByKey } from './OpenQuestions';

const q = (quote: string, options?: string[]): OpenQuestion => ({ text: quote, quote, options, since: 1 });

describe('quotesByKey', () => {
  const asked = [q('Which one?', ['A. this', 'B. that']), q('And now?')];

  it('is each question, in the order shown', () => {
    expect(quotesByKey(asked, false)).toEqual(['Which one?', 'And now?']);
  });

  it('is the choices in decide mode, where one of them is the answer', () => {
    expect(quotesByKey(asked, true)).toEqual(['A. this', 'B. that', 'And now?']);
    expect(quotesByKey([q('x', [])], true)).toEqual(['x']);
  });

  it('ends at nine: there is no tenth key', () => {
    expect(quotesByKey(Array.from({ length: 12 }, (_, i) => q(`${i}`)), true)).toHaveLength(9);
  });
});
