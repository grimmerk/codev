/**
 * "Quote" for text selected in a conversation: a small button at the end of
 * the selection, and `q` (docs/quote-reply-design.md). It lies over the
 * scrolling list, listens by itself, and draws nothing until text is
 * selected, so the conversation does not render for it.
 */
import { FC, MutableRefObject, useEffect, useRef, useState } from 'react';

import { FONT, LINE, RADIUS, RAISED_HINT_TEXT_COLOR, SURFACE, TEXT } from '../ui-tokens';
import { MAX_SEND_TO_CHARS } from '../send-to/send-to';
import { isLeftBehind } from './left-behind';
import { MAX_QUOTE_CHARS } from './reply-box';
import { selectedQuote, selectionEnd } from './selection';

/** A letter alone, also while a keyboard layout without Latin letters is on. */
export const isPlainKey = (
  letter: string,
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing'>,
): boolean => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || e.isComposing) return false;
  // A capital without Shift: Caps Lock is on.
  return /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === letter : e.code === `Key${letter.toUpperCase()}`;
};

/** A menu, a dialog or the palette is open over the conversation: the keys are its own. */
export const isCovered = (list: HTMLElement): boolean => {
  const layers = document.querySelectorAll('[role="dialog"], [role="menu"], [data-command-palette]');
  return layers.length > 0 && !layers[layers.length - 1].contains(list);
};

const BUTTON = { width: 134, height: 24, gap: 4 };

export const QuoteLayer: FC<{
  /** The scrolling list. */
  listRef: MutableRefObject<HTMLDivElement | null>;
  /** `own`: the session said it itself; else others may have written it (a tool's output, a pasted message). */
  onQuote: (text: string, own: boolean) => void;
  /** For another session's reply (send-to/); missing: no such button. */
  onSendTo?: (text: string) => void;
  /** More was selected than can be taken. */
  onTooLong: (max: number) => void;
}> = ({ listRef, onQuote, onSendTo, onTooLong }) => {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  /** False when nothing is selected: the key is not ours then. */
  const takeRef = useRef<(to: 'reply' | 'session') => boolean>(() => false);
  takeRef.current = (to) => {
    if (to === 'session' && !onSendTo) return false;
    const max = to === 'reply' ? MAX_QUOTE_CHARS : MAX_SEND_TO_CHARS;
    const quote = listRef.current ? selectedQuote(listRef.current, max) : null;
    if (!quote) return false;
    if (quote === 'too long') onTooLong(max);
    else {
      setAt(null);
      if (to === 'reply') onQuote(quote.text, quote.own);
      else onSendTo?.(quote.text);
    }
    return true;
  };

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let dragging = false;
    const place = () => {
      const end = dragging || isLeftBehind(list) ? null : selectionEnd(list);
      const box = list.getBoundingClientRect();
      // Scrolled out of sight: the button would point at other text.
      if (!end || end.bottom < box.top || end.top > box.bottom) return setAt(null);
      const below = end.bottom - box.top + BUTTON.gap;
      const fits = below + BUTTON.height <= box.height;
      setAt({
        left: Math.max(0, Math.min(end.right - box.left, box.width - BUTTON.width - 12)),
        top: fits ? below : Math.max(0, end.top - box.top - BUTTON.height - BUTTON.gap),
      });
    };
    const onDown = () => {
      dragging = true;
    };
    const onUp = () => {
      dragging = false;
      // After the click has settled the selection: a click inside one clears it.
      setTimeout(place, 0);
    };
    // The button names keys that are none after the window was left.
    const onBlur = () => setTimeout(place, 0);
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const to = isPlainKey('q', e) ? 'reply' : isPlainKey('t', e) ? 'session' : null;
      if (
        !to ||
        t?.closest?.('input, textarea, select, [contenteditable]') ||
        isCovered(list) ||
        isLeftBehind(list)
      )
        return;
      if (!takeRef.current(to)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('selectionchange', place);
    list.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    window.addEventListener('resize', place);
    window.addEventListener('blur', onBlur);
    list.addEventListener('scroll', place, { passive: true });
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('selectionchange', place);
      list.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('blur', onBlur);
      list.removeEventListener('scroll', place);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  if (!at) return null;
  const button = (label: string, key: string, title: string, to: 'reply' | 'session') => (
    <button
      {...{ [to === 'reply' ? 'data-quote-button' : 'data-send-to-button']: true }}
      tabIndex={-1}
      title={title}
      // The press must leave the selection as it is.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => takeRef.current(to)}
      style={{ height: '100%', padding: '0 8px', display: 'flex', alignItems: 'center', gap: '6px', background: 'transparent', border: 'none', color: TEXT.primary, fontSize: FONT.sm, cursor: 'pointer', whiteSpace: 'nowrap' }}
    >
      {label} <span style={{ color: RAISED_HINT_TEXT_COLOR }}>{key}</span>
    </button>
  );
  return (
    <div
      style={{
        position: 'absolute',
        left: at.left,
        top: at.top,
        height: BUTTON.height,
        display: 'flex',
        background: SURFACE.raised,
        border: `1px solid ${LINE.strong}`,
        borderRadius: RADIUS.control,
        userSelect: 'none',
        boxShadow: '0 2px 8px rgba(0,0,0,0.45)',
      }}
    >
      {button('Quote', 'q', 'Add the selected text to your reply, as the next quote (q)', 'reply')}
      {onSendTo && <span style={{ width: '1px', background: LINE.strong }} />}
      {onSendTo && button('To…', 't', 'Put the selected text into the reply of another session (t). Nothing is sent.', 'session')}
    </div>
  );
};
