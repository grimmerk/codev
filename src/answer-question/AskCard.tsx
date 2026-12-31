/**
 * An open question with its options, where the conversation is read (⌘O, the
 * side panel, decide mode): choose by click or number, or write an answer,
 * then one Send. The rules are those of the notch pill's card
 * (pill-question.ts); what is sent is checked and built in main
 * (session-asks.ts), from the request itself.
 */
import { FC, KeyboardEvent, MutableRefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { MAX_ANSWER_TEXT, noChoice, pickOption, typeText, usedChoice } from '../pill-question';
import type { Choice } from '../pill-question';
import { isImeKey } from '../reply-sender';
import type { AnswerResult, OpenAsk } from '../session-asks';
import { ACCENT, buttonStyle, chipStyle, FONT, HINT_TEXT_COLOR, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import { askDrafts, digitOf, DOUBLE_PRESS_MS, isComplete, nextQuestion, pickByNumber, SETTLE_MS, usedChoices } from './ask-choices';

/** For the keys of the view around it. */
export interface AskCardHandle {
  /** ⌘1 to ⌘9 from anywhere in the view: choose, and take the keyboard to the card. */
  pick: (i: number) => void;
  focus: () => void;
}

const RING = `0 0 0 2px ${ACCENT.base}`;
const ring = (on: boolean) => (e: { currentTarget: HTMLElement }) => {
  e.currentTarget.style.boxShadow = on ? RING : 'none';
};

const remaining = (expiresMs: number, now: number): string => {
  const s = Math.max(0, Math.ceil((expiresMs - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** How long CodeV can still answer. It counts by itself, so that the card is not drawn each second. */
const TimeLeft: FC<{ expiresMs: number }> = ({ expiresMs }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span title="Then only the terminal can answer it" style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}>
      {remaining(expiresMs, now)}
    </span>
  );
};

/** Mount it with the request's id as its key: a choice belongs to one question. */
export const AskCard: FC<{
  ask: OpenAsk;
  handleRef: MutableRefObject<AskCardHandle | null>;
  send: (choices: Choice[]) => Promise<AnswerResult>;
  onDone: (result: AnswerResult) => void;
  /** The card is being used. */
  onEngaged: () => void;
  /** The card goes, and the keyboard was on it. */
  onFocusLost: () => void;
  onOpenTerminal: () => void;
}> = ({ ask, handleRef, send, onDone, onEngaged, onFocusLost, onOpenTerminal }) => {
  const { questions } = ask;
  const [choices, setChoices] = useState<Choice[]>(() => askDrafts.get(ask.id) ?? questions.map(noChoice));
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState('');
  const cardRef = useRef<HTMLDivElement | null>(null);
  const shownAt = useRef(Date.now());
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  // Before the card leaves the page: after that the focus is nowhere, and no key reaches the view.
  useLayoutEffect(() => () => { if (cardRef.current?.contains(document.activeElement)) onFocusLost(); }, []);
  const isSettled = () => Date.now() - shownAt.current > SETTLE_MS;

  const change = (next: Choice[]) => {
    askDrafts.set(ask.id, next);
    setChoices(next);
    setProblem('');
  };
  const optionAt = (n: number, i: number) => cardRef.current?.querySelector<HTMLElement>(`[data-ask-option="${n}:${i}"]`);
  /** The option of a question that Tab stops at: the chosen one, else the first. */
  const stopOf = (n: number): number => choices[n]?.picked[0] ?? 0;

  /** The number that took the keyboard to the next question, and when. */
  const movedOn = useRef({ by: -1, at: 0 });
  const byNumber = (n: number, i: number) => {
    if (sending || !isSettled()) return;
    // The second press of a double press is not the next question's answer; another number is.
    if (movedOn.current.by === i && Date.now() - movedOn.current.at < DOUBLE_PRESS_MS) return;
    const next = pickByNumber(questions, choices, n, i);
    if (!next) return;
    change(next);
    // One choice is made: on to the next question that has none.
    const to = questions[n].multiSelect ? n : nextQuestion(questions, next);
    const goOn = to !== n && to > n;
    if (goOn) movedOn.current = { by: i, at: Date.now() };
    optionAt(goOn ? to : n, goOn ? next[to].picked[0] ?? 0 : i)?.focus();
  };
  const click = (n: number, i: number) => {
    if (sending || !isSettled()) return;
    change(choices.map((c, m) => (m === n ? pickOption(questions[n], c, i) : c)));
  };

  const complete = isComplete(questions, choices);
  // Not the state: a second press can come before the card is drawn again.
  const onItsWay = useRef(false);
  const go = async (): Promise<void> => {
    if (onItsWay.current || !isSettled()) return;
    if (!complete) return setProblem(questions.length > 1 ? 'Every question needs an answer.' : 'Choose an option, or write an answer.');
    onItsWay.current = true;
    setSending(true);
    const result = await send(usedChoices(questions, choices)).catch(
      (): AnswerResult => ({ ok: false, open: true, message: 'No answer from CodeV. Look at the session before you send again.' }),
    );
    onItsWay.current = false;
    if (alive.current) setSending(false);
    if (result.ok === false && result.open && alive.current) return setProblem(result.message);
    if (result.ok || !(result as { open?: boolean }).open) askDrafts.drop(ask.id);
    return onDone(result);
  };

  // After each draw, and taken back only by its owner: the card of the next question is there before this one has gone.
  useLayoutEffect(() => {
    const mine: AskCardHandle = {
      pick: (i) => {
        const at = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-ask-question]');
        byNumber(at && cardRef.current?.contains(at) ? Number(at.dataset.askQuestion) : nextQuestion(questions, choices), i);
      },
      focus: () => {
        const n = nextQuestion(questions, choices);
        optionAt(n, stopOf(n))?.focus();
      },
    };
    handleRef.current = mine;
    return () => {
      if (handleRef.current === mine) handleRef.current = null;
    };
  });

  /** ↑ ↓ inside one question: its options, then the own text. */
  const step = (n: number, from: number, by: 1 | -1) => {
    const to = from + by;
    if (to < 0) return;
    if (to >= questions[n].options.length) cardRef.current?.querySelector<HTMLElement>(`[data-ask-own="${n}"]`)?.focus();
    else optionAt(n, to)?.focus();
  };
  const onOptionKey = (e: KeyboardEvent, n: number, i: number) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const digit = digitOf(e);
    if (e.key === 'ArrowDown') step(n, i, 1);
    else if (e.key === 'ArrowUp') step(n, i, -1);
    else if (digit !== null) void (e.repeat || byNumber(n, digit));
    else if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) click(n, i);
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={cardRef}
      data-ask-card
      role="group"
      aria-label="Claude asks"
      onFocus={onEngaged}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !e.metaKey || e.repeat || isImeKey(e.nativeEvent)) return;
        e.preventDefault();
        void go();
      }}
      style={{ margin: '8px 0', padding: '8px 12px 10px', fontSize: FONT.md, lineHeight: 1.45, wordBreak: 'break-word', background: SURFACE.list, border: `1px solid ${STATE.attention.text}`, borderRadius: RADIUS.panel }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
        <span style={{ flex: 1, fontSize: FONT.sm, fontWeight: 600, color: STATE.attention.text }}>Claude asks</span>
        <TimeLeft expiresMs={ask.expiresMs} />
      </div>
      {questions.map((q, n) => {
        const c = choices[n];
        const own = usedChoice(q, c).text.trim() !== '';
        return (
          <div key={n} data-ask-question={n} style={{ marginTop: '8px' }}>
            <div style={{ whiteSpace: 'pre-wrap', color: TEXT.primary }}>
              {q.header && <span style={{ ...chipStyle(), color: STATE.info.text, marginRight: '6px' }}>{q.header}</span>}
              <span data-quote-text="session">{q.question}</span>
              {q.multiSelect && <span style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR }}> (choose one or more)</span>}
            </div>
            <div role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
              {q.options.map((o, i) => {
                const on = c.picked.includes(i);
                return (
                  <div
                    key={i}
                    data-ask-option={`${n}:${i}`}
                    role={q.multiSelect ? 'checkbox' : 'radio'}
                    aria-checked={on}
                    aria-disabled={sending}
                    tabIndex={i === stopOf(n) ? 0 : -1}
                    onFocus={ring(true)}
                    onBlur={ring(false)}
                    onClick={() => click(n, i)}
                    onKeyDown={(e) => onOptionKey(e, n, i)}
                    style={{ display: 'flex', gap: '7px', marginTop: '4px', padding: '3px 8px', cursor: 'pointer', outline: 'none', borderRadius: RADIUS.control, border: `1px solid ${on ? ACCENT.base : LINE.subtle}`, background: on ? SURFACE.cursor : 'transparent' }}
                  >
                    <span aria-hidden style={{ flexShrink: 0, color: on ? ACCENT.text : HINT_TEXT_COLOR }}>{q.multiSelect ? (on ? '☑' : '☐') : on ? '◉' : '○'}</span>
                    <span aria-hidden style={{ flexShrink: 0, width: '10px', color: TEXT.secondary }}>{i < 9 ? i + 1 : ''}</span>
                    <span style={{ minWidth: 0 }}>
                      <span style={{ fontWeight: on ? 600 : 400, color: TEXT.primary }}>{o.label}</span>
                      {o.description && <span style={{ display: 'block', fontSize: FONT.sm, color: TEXT.secondary }}>{o.description}</span>}
                    </span>
                  </div>
                );
              })}
            </div>
            <textarea
              data-ask-own={n}
              aria-label={`Your own answer: ${q.question}`}
              value={c.text}
              rows={Math.min(5, Math.max(1, c.text.split('\n').length))}
              maxLength={MAX_ANSWER_TEXT}
              // Not disabled: that would drop the keyboard while the answer is on its way.
              readOnly={sending}
              placeholder={q.multiSelect ? 'Other: add your own text' : 'Other: write your own answer'}
              onFocus={ring(true)}
              onBlur={ring(false)}
              onChange={(e) => change(choices.map((was, m) => (m === n ? typeText(q, was, e.target.value) : was)))}
              onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent)) return;
                // Back to the options, and not out of the view with half an answer.
                if (e.key === 'Escape' || (e.key === 'ArrowUp' && e.currentTarget.selectionEnd === 0)) {
                  e.preventDefault();
                  e.stopPropagation();
                  optionAt(n, e.key === 'Escape' ? stopOf(n) : q.options.length - 1)?.focus();
                }
              }}
              style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '5px', padding: '4px 8px', resize: 'none', background: SURFACE.field, border: `1px solid ${own ? ACCENT.base : LINE.default}`, borderRadius: RADIUS.control, color: TEXT.primary, fontSize: FONT.md, fontFamily: 'inherit', outline: 'none' }}
            />
            {q.hasPreviews && <div style={{ fontSize: FONT.xs, color: HINT_TEXT_COLOR, marginTop: '3px' }}>Its options have previews: only the terminal shows them.</div>}
          </div>
        );
      })}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '10px' }}>
        <span role="status" style={{ flex: 1, minWidth: 0, fontSize: FONT.sm, color: problem ? STATE.warn.text : HINT_TEXT_COLOR }}>
          {problem || '1–9 chooses (⌘1–⌘9 from the reply box) · ↑↓ and Tab move · ⌘↩ sends'}
        </span>
        <button type="button" onFocus={ring(true)} onBlur={ring(false)} onClick={onOpenTerminal} title="Go to the session; the question stays open there" style={{ ...buttonStyle('quiet'), outline: 'none' }}>
          To its terminal
        </button>
        <button
          type="button"
          data-ask-send
          onFocus={ring(true)}
          onBlur={ring(false)}
          onClick={() => void go()}
          disabled={!complete}
          aria-disabled={sending || !complete}
          title="Send your answer to the session (⌘↩)"
          style={{ ...buttonStyle('primary'), padding: '4px 14px', outline: 'none', opacity: sending || !complete ? 0.45 : 1 }}
        >
          {sending ? 'Sending…' : 'Send ⌘↩'}
        </button>
      </div>
    </div>
  );
};
