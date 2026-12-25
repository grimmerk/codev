/**
 * What the session still wants to know, above the reply box: one line, and a
 * list when it is opened (docs/quote-reply-design.md, "Open questions").
 * "Quote" puts the words into the reply; nothing here sends or answers.
 */
import { FC } from 'react';

import type { OpenQuestion } from '../cli/open-questions';
import { FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';

const button = {
  background: 'transparent',
  border: `1px solid ${LINE.default}`,
  borderRadius: RADIUS.control,
  color: TEXT.body,
  fontFamily: 'inherit',
  fontSize: FONT.sm,
  padding: '0 6px',
  cursor: 'pointer',
  flexShrink: 0,
} as const;

/** "3 open questions", and how many more another session may have answered. Pure. */
export const questionsLabel = (questions: readonly OpenQuestion[]): string => {
  const maybe = questions.filter((q) => q.maybeAnswered).length;
  const sure = questions.length - maybe;
  const count = (n: number) => `${n} open question${n === 1 ? '' : 's'}`;
  if (!maybe) return count(sure);
  return sure ? `${count(sure)}, ${maybe} more maybe answered` : `${count(maybe)}, maybe answered`;
};

/**
 * What ⌘1 to ⌘9 put into the reply. In decide mode a question with choices is
 * answered by one of them, so they have the numbers. Pure.
 */
export const quotesByKey = (questions: readonly OpenQuestion[], deciding: boolean): string[] =>
  questions.flatMap((q) => (deciding && q.options?.length ? q.options : [q.quote])).slice(0, 9);

export const OpenQuestions: FC<{
  questions: readonly OpenQuestion[];
  /** The reply as it stands: what it quotes already has a ✓. */
  draft: string;
  unfolded: boolean;
  onFold: () => void;
  onQuote: (quotes: string[]) => void;
  /** On a card of decide mode: always open, larger, the choices with a number. */
  deciding?: boolean;
}> = ({ questions, draft, unfolded: opened, onFold, onQuote, deciding = false }) => {
  if (!questions.length) return null;
  const isQuoted = (quote: string) => draft.includes(`"${quote}"`);
  const unfolded = opened || deciding;
  const keys = quotesByKey(questions, deciding);
  const size = deciding ? FONT.md : FONT.sm;
  const left = questions.filter((q) => !q.maybeAnswered && !isQuoted(q.quote));
  const numberOf = (quote: string): number | undefined => keys.indexOf(quote) + 1 || undefined;
  const keyOf = (quote: string): string => (numberOf(quote) ? `⌘${numberOf(quote)}` : '');
  // A press here must not take the focus out of the reply box.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();

  const quoteButton = (quote: string, what: string, key?: number) =>
    isQuoted(quote) ? (
      <span style={{ color: STATE.live.text, fontSize: FONT.sm, padding: '0 6px', flexShrink: 0 }} title="Quoted in your reply">
        ✓
      </span>
    ) : (
      <button style={button} onMouseDown={keepFocus} onClick={() => onQuote([quote])} title={`Add ${what} to your reply${key ? ` (⌘${key})` : ''}`}>
        Quote
      </button>
    );

  return (
    <div data-open-questions style={{ borderTop: `1px solid ${LINE.subtle}`, padding: '3px 10px', fontSize: FONT.sm }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        <button
          aria-expanded={unfolded}
          onMouseDown={keepFocus}
          onClick={deciding ? undefined : onFold}
          title={deciding ? undefined : unfolded ? 'Fold the list' : 'What this session asked since your last message'}
          style={{ flex: 1, minWidth: 0, textAlign: 'left', background: 'transparent', border: 'none', padding: '1px 0', fontFamily: 'inherit', color: STATE.warn.text, fontSize: FONT.sm, cursor: deciding ? 'default' : 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
        >
          {deciding ? '' : unfolded ? '▾ ' : '▸ '}
          {questionsLabel(questions)}
          {!unfolded && <span style={{ color: HINT_TEXT_COLOR }}> · {questions[questions.length - 1].text}</span>}
        </button>
        {left.length > 1 && (
          <button style={button} onMouseDown={keepFocus} onClick={() => onQuote(left.map((q) => q.quote))} title="Add all of them to your reply; Tab goes from one answer to the next">
            Quote all
          </button>
        )}
      </div>
      {unfolded && (
        <ol style={{ listStyle: 'none', margin: '2px 0 3px', padding: 0, maxHeight: '28vh', overflowY: 'auto', background: SURFACE.list, borderRadius: RADIUS.control }}>
          {questions.map((q, i) => (
            <li key={`${q.since}:${i}:${q.quote}`} onMouseDown={keepFocus} style={{ padding: '3px 6px', opacity: q.maybeAnswered ? 0.65 : 1 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                <span style={{ color: HINT_TEXT_COLOR, width: deciding ? '22px' : '14px', flexShrink: 0, textAlign: 'right' }}>{deciding ? keyOf(q.quote) : i + 1}</span>
                <span
                  title={`${q.text}${q.maybeAnswered ? '\n\nAnother session wrote here after this was asked: it may be answered.' : ''}`}
                  style={{ flex: 1, minWidth: 0, color: deciding ? TEXT.primary : TEXT.body, fontSize: size, wordBreak: 'break-word', display: '-webkit-box', WebkitLineClamp: deciding ? 4 : 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
                >
                  {q.text}
                </span>
                {quoteButton(q.quote, 'the question', numberOf(q.quote))}
              </div>
              {q.options?.map((option, n) => (
                <div key={n} style={{ display: 'flex', alignItems: 'baseline', gap: '6px', padding: '2px 0 0 20px' }}>
                  {deciding && <span style={{ color: HINT_TEXT_COLOR, width: '22px', flexShrink: 0, textAlign: 'right' }}>{keyOf(option)}</span>}
                  <span title={option} style={{ flex: 1, minWidth: 0, color: deciding ? TEXT.body : TEXT.secondary, fontSize: size, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {option}
                  </span>
                  {quoteButton(option, 'this choice', numberOf(option))}
                </div>
              ))}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};
