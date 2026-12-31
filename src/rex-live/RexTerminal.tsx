/**
 * One Rex pane, live, in CodeV's Term tab. The picture is xterm.js with its
 * input switched off: it answers no question a program asks (Rex already
 * did) and reports no mouse. What you type goes through a text field of its
 * own, and only while the bar says so (typing-guard.ts).
 */
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/xterm';
import { CSSProperties, FC, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { ACCENT, FONT, LINE, RADIUS, STATE, SURFACE, TEXT } from '../ui-tokens';
import { fitFont, Fitted, ZOOMS } from './fit';
import { planKey } from './keys';
import { followView, newViewId } from './live-client';
import type { LiveMessage, OpenAnswer, OpenTarget, PaneSession } from './live-service';
import type { RexPaneAddress } from '../terminals/rex';
import type { PaneInput } from './pane-view';
import { createTypingGuard, watchKey } from './typing-guard';

const FONT_FAMILY = '"Meslo LG S for Powerline", "MesloLGS NF", "Hack Nerd Font", Menlo, Monaco, "Courier New", monospace';
/** xterm.js would report the mouse to the program, and stop scrolling and selecting. */
const MOUSE_MODES = new Set([9, 1000, 1001, 1002, 1003, 1005, 1006, 1015, 1016]);
const HISTORY_LINES = 5000;
const HINT_MS = 3000;
/** After the last change of the letters' size, such as while a window is being dragged larger. */
const SETTLED_MS = 150;

const chip: CSSProperties = {
  flexShrink: 0,
  padding: '1px 7px',
  borderRadius: RADIUS.control,
  fontSize: FONT.xs,
  lineHeight: '16px',
};
const button: CSSProperties = {
  ...chip,
  border: `1px solid ${LINE.default}`,
  background: 'transparent',
  color: TEXT.secondary,
  cursor: 'pointer',
};

/** What is in the pane, and which pane it is. */
export interface ShownPane {
  name: string;
  claude: PaneSession | null;
  /** Which of the programs in front it is (live-service.ts). */
  front: number;
  address: RexPaneAddress;
}

type State = { kind: 'opening' } | { kind: 'live' } | { kind: 'over'; message: string };

export const RexTerminal: FC<{
  target: OpenTarget;
  /** The tab is in front. Without it, and in a hidden window, nothing is connected. */
  visible: boolean;
  /** Where its line goes: beside the list, so that the picture has the rest. */
  slot: HTMLElement | null;
  /** What the pane is, once Rex has said it: the list above shows it. */
  onIs?: (is: ShownPane | null) => void;
}> = ({ target, visible, slot, onIs }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const viewRef = useRef(0);
  const guardRef = useRef(createTypingGuard(() => performance.now()));
  const zoomRef = useRef(0);
  /** The part of a larger picture that is shown goes along with the cursor, until you move it yourself. */
  const followRef = useRef(true);
  const ownScrollRef = useRef(false);
  const fittedRef = useRef<Fitted | null>(null);
  /** A picture from Rex is being drawn: what changes now is its doing. */
  const drawingRef = useRef(false);
  const [state, setState] = useState<State>({ kind: 'opening' });
  const [is, setIs] = useState<ShownPane | null>(null);
  const [typing, setTyping] = useState(false);
  const [old, setOld] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [larger, setLarger] = useState(false);
  const [seen, setSeen] = useState(!document.hidden);
  const isRef = useRef(is);
  isRef.current = is;
  const stateRef = useRef(state);
  stateRef.current = state;
  const title = is ? (is.claude?.title ?? is.name) : '';

  const say = useCallback((message: string) => setHint(message), []);
  useEffect(() => {
    if (!hint) return undefined;
    const t = setTimeout(() => setHint(null), HINT_MS);
    return () => clearTimeout(t);
  }, [hint]);

  // --- the picture ---

  /**
   * A picture larger than its place (150 × 120 in a small window, or made larger with ⌘+): what is shown of it is
   * around the cursor, where a question stands.
   */
  const showCursor = useCallback(() => {
    const term = termRef.current;
    const box = boxRef.current;
    const screen = hostRef.current?.querySelector<HTMLElement>('.xterm-screen');
    if (!term || !box || !screen || !followRef.current) return;
    const into = (at: number, size: number, margin: number, from: number, room: number, all: number) => {
      const first = Math.min(from, at - margin);
      return Math.max(0, Math.min(Math.max(first, at + size + margin - room), all - room));
    };
    const w = screen.offsetWidth / term.cols;
    const h = screen.offsetHeight / term.rows;
    const { cursorX, cursorY } = term.buffer.active;
    const top = into(cursorY * h, h, 3 * h, box.scrollTop, box.clientHeight, box.scrollHeight);
    // The beginning of a row says more than its end.
    const left = into(cursorX * w, w, 8 * w, 0, box.clientWidth, box.scrollWidth);
    if (Math.abs(top - box.scrollTop) < 1 && Math.abs(left - box.scrollLeft) < 1) return;
    ownScrollRef.current = true;
    box.scrollTo(left, top);
  }, []);

  /** The text field stands at the cursor, so that an input method opens its list there. */
  const placeField = useCallback(() => {
    const term = termRef.current;
    const screen = hostRef.current?.querySelector<HTMLElement>('.xterm-screen');
    const field = fieldRef.current;
    if (!term || !screen || !field) return;
    const h = screen.offsetHeight / term.rows;
    field.style.left = `${(term.buffer.active.cursorX * screen.offsetWidth) / term.cols + 4}px`;
    field.style.top = `${term.buffer.active.cursorY * h + 2}px`;
    field.style.height = field.style.lineHeight = `${h}px`;
    field.style.fontSize = `${term.options.fontSize}px`;
    showCursor();
  }, [showCursor]);

  /**
   * xterm.js keeps its scroll position in pixels of the size before (6.0.0, `Viewport._sync`): the scrollbar would be
   * off, and the first turn of the wheel would do nothing. A picture drawn at the new size puts it right.
   */
  const redrawTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const redrawWhenSettled = useCallback(() => {
    if (redrawTimerRef.current) clearTimeout(redrawTimerRef.current);
    redrawTimerRef.current = setTimeout(() => {
      // Left meanwhile: coming back draws it anew.
      if (!viewRef.current) return;
      if (stateRef.current.kind === 'opening') redrawWhenSettled();
      else window.electronAPI.rexLiveRedraw(viewRef.current);
    }, SETTLED_MS);
  }, []);
  useEffect(
    () => () => {
      if (redrawTimerRef.current) clearTimeout(redrawTimerRef.current);
    },
    [],
  );

  const fit = useCallback(() => {
    const term = termRef.current;
    const box = boxRef.current;
    const screen = hostRef.current?.querySelector<HTMLElement>('.xterm-screen');
    if (!term || !box || !screen || !screen.offsetWidth) return;
    // The outer size: that of the inside changes with the scrollbars.
    const input = {
      width: box.offsetWidth - 16,
      height: box.offsetHeight - 6,
      cols: term.cols,
      rows: term.rows,
      cellWidth: screen.offsetWidth / term.cols,
      cellHeight: screen.offsetHeight / term.rows,
      font: term.options.fontSize,
      zoom: ZOOMS[zoomRef.current],
    };
    fittedRef.current = fitFont(input, fittedRef.current);
    const size = fittedRef.current.font;
    if (size !== term.options.fontSize) {
      term.options.fontSize = size;
      redrawWhenSettled();
    }
    setLarger(screen.offsetWidth + 8 > box.offsetWidth + 1 || screen.offsetHeight + 4 > box.offsetHeight + 1);
    placeField();
  }, [placeField, redrawWhenSettled]);

  /** The size of a cell is known only after a font was drawn, so the first answer is looked at again. */
  const fitSoon = useCallback(() => {
    let left = 3;
    const again = () => {
      fit();
      if (--left) requestAnimationFrame(again);
    };
    requestAnimationFrame(again);
  }, [fit]);

  const terminal = useCallback(
    (cols: number, rows: number): Terminal => {
      const has = termRef.current;
      if (has) return has;
      const term = new Terminal({
        cols,
        rows,
        fontSize: 12,
        fontFamily: FONT_FAMILY,
        theme: { background: SURFACE.base, foreground: '#e9e9e9', cursor: '#C0C0C0', selectionBackground: 'rgba(0, 188, 212, 0.3)' },
        disableStdin: true,
        // Without one, a click on a link that a program printed asks in CodeV's name whether to open its address.
        linkHandler: { activate: () => undefined },
        cursorBlink: false,
        cursorInactiveStyle: 'outline',
        scrollback: HISTORY_LINES,
        allowProposedApi: true,
      });
      // Rex and the programs count an emoji as two cells; xterm.js by itself as one.
      term.loadAddon(new Unicode11Addon());
      term.unicode.activeVersion = '11';
      term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => params.every((p) => typeof p === 'number' && MOUSE_MODES.has(p)));
      term.open(hostRef.current);
      // The keyboard belongs to the field, never to the picture.
      term.textarea?.setAttribute('tabindex', '-1');
      term.textarea?.addEventListener('focus', () => fieldRef.current?.focus({ preventScroll: true }));
      term.attachCustomWheelEventHandler((e) => {
        const box = boxRef.current;
        // A picture larger than its place is moved first, its history after that.
        const more = e.deltaY < 0 ? box.scrollTop > 0 : box.scrollTop + box.clientHeight < box.scrollHeight - 1;
        const atEnd = term.buffer.active.viewportY >= term.buffer.active.baseY;
        if (more && (e.deltaY < 0 || atEnd)) return false;
        return term.buffer.active.type === 'normal';
      });
      term.onCursorMove(placeField);
      // A full-screen program ended. If it was there before this view, what lies under it was never in a picture.
      term.buffer.onBufferChange((now) => {
        if (now.type === 'normal' && !drawingRef.current) window.electronAPI.rexLiveRedraw(viewRef.current);
      });
      termRef.current = term;
      return term;
    },
    [placeField],
  );

  const stopTyping = useCallback(() => {
    guardRef.current.stop();
    setTyping(false);
    if (fieldRef.current) fieldRef.current.value = '';
  }, []);

  const take = useCallback(
    (messages: LiveMessage[]) => {
      for (const m of messages) {
        if (m.kind === 'paint') {
          const term = terminal(m.cols, m.rows);
          let back = 0;
          // Both in the order of the output that is still being read, like the text itself.
          term.write('', () => {
            back = term.buffer.active.baseY - term.buffer.active.viewportY;
            drawingRef.current = true;
          });
          term.write('\x1bc', () => term.resize(m.cols, m.rows));
          // Synchronized output: one picture, not the lines running by.
          term.write(`\x1b[?2026h${m.text}\x1b[?2026l`, () => {
            drawingRef.current = false;
            if (back > 0) term.scrollLines(-back);
            fitSoon();
            placeField();
          });
        } else if (m.kind === 'output') {
          termRef.current?.write(m.bytes);
        } else if (m.kind === 'size') {
          const { cols, rows } = m;
          termRef.current?.write('', () => {
            termRef.current?.resize(cols, rows);
            fitSoon();
          });
        } else if (m.kind === 'is') {
          // Another program in front: what is typed was meant for the one before.
          if (isRef.current?.front !== m.front) {
            if (guardRef.current.typing()) say('Another program is in this pane now. Typing was stopped.');
            stopTyping();
          }
          setIs((was) => was && { ...was, name: m.name, claude: m.session, front: m.front });
        } else if (m.kind === 'old') {
          // A question that is not on screen must not be answered.
          if (m.old) stopTyping();
          setOld(m.old);
        } else if (m.kind === 'ended') {
          stopTyping();
          setState({ kind: 'over', message: m.message });
        }
      }
    },
    [fitSoon, placeField, say, stopTyping, terminal],
  );

  // --- the connection: only while somebody can see it ---

  useEffect(() => {
    const look = () => setSeen(!document.hidden);
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  const active = visible && seen;
  const targetKey = JSON.stringify(target);
  useEffect(() => {
    if (!active) return undefined;
    const view = newViewId();
    viewRef.current = view;
    followRef.current = true;
    setState({ kind: 'opening' });
    setOld(false);
    const leave = followView(view, take);
    window.electronAPI
      // Coming back is to the same pane, also when the session it was opened for has ended there.
      .rexLiveOpen(view, isRef.current ? { address: isRef.current.address } : (JSON.parse(targetKey) as OpenTarget))
      .then((answer: OpenAnswer) => {
        if (viewRef.current !== view) return;
        if (answer.ok) {
          setIs({ name: answer.name, claude: answer.claude, front: answer.front, address: answer.address });
          setState((s) => (s.kind === 'over' ? s : { kind: 'live' }));
        } else {
          // The pane may be gone, and the session in another one by now.
          setIs(null);
          setState({ kind: 'over', message: (answer as { message: string }).message });
        }
      })
      .catch(() => setState({ kind: 'over', message: 'CodeV could not open it' }));
    return () => {
      viewRef.current = 0;
      stopTyping();
      leave();
    };
  }, [active, targetKey, attempt, take, stopTyping]);

  useEffect(() => onIs?.(is), [is, onIs]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    const observer = new ResizeObserver(fitSoon);
    observer.observe(box);
    return () => {
      observer.disconnect();
      termRef.current?.dispose();
      termRef.current = null;
    };
  }, [fitSoon]);

  // --- the keyboard ---

  useEffect(() => {
    if (active) fieldRef.current?.focus({ preventScroll: true });
    // Coming back is not typing: a click or ⌘↩ says so again.
    window.addEventListener('blur', stopTyping);
    return () => window.removeEventListener('blur', stopTyping);
    // `attempt`: the button that was pressed has the focus, and is another button now.
  }, [active, attempt, stopTyping]);

  useEffect(() => {
    if (termRef.current) termRef.current.options.cursorInactiveStyle = typing ? 'block' : 'outline';
  }, [typing, state]);

  const send = useCallback(
    (input: PaneInput) => {
      const view = viewRef.current;
      followRef.current = true;
      showCursor();
      window.electronAPI
        .rexLiveType(view, isRef.current?.front ?? -1, input)
        .then((r) => {
          if (r.ok || viewRef.current !== view) return;
          stopTyping();
          say('message' in r ? r.message : 'It was not sent.');
        })
        .catch(() => undefined);
    },
    [say, showCursor, stopTyping],
  );

  const startTyping = useCallback(() => {
    if (stateRef.current.kind !== 'live') return;
    if (!guardRef.current.typing()) guardRef.current.start();
    setTyping(true);
    setHint(null);
    fieldRef.current?.focus({ preventScroll: true });
  }, []);

  const zoom = (step: number) => {
    zoomRef.current = step === 0 ? 0 : Math.min(Math.max(zoomRef.current + step, 0), ZOOMS.length - 1);
    followRef.current = true;
    fitSoon();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const guard = guardRef.current;
    if (e.metaKey && !e.ctrlKey && !e.altKey && ['=', '+', '-', '0'].includes(e.key)) {
      e.preventDefault();
      zoom(e.key === '0' ? 0 : e.key === '-' ? -1 : 1);
      return;
    }
    const plan = planKey({ ...pick(e), isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode });
    if (plan.kind === 'copy') {
      const text = termRef.current?.getSelection();
      e.preventDefault();
      if (text) window.electronAPI.copyText(text).then((ok) => say(ok ? 'Copied' : 'Could not copy'));
      return;
    }
    if (!guard.typing()) {
      const verdict = watchKey(pick(e));
      if (verdict === 'pass') return;
      e.preventDefault();
      if (verdict === 'start') startTyping();
      else if (stateRef.current.kind === 'live') say(`Nothing was sent. To type into “${title}”, click it or press ⌘↩.`);
      return;
    }
    if (plan.kind === 'app') return;
    if (plan.kind === 'stop') {
      e.preventDefault();
      stopTyping();
      return;
    }
    if (!guard.allows(pick(e))) {
      e.preventDefault();
      if (e.key === 'Enter' && !e.repeat) say('↩ was not sent: it came right after typing began. Press it again.');
      return;
    }
    if (plan.kind === 'field') return;
    e.preventDefault();
    termRef.current?.scrollToBottom();
    send(plan.input);
  };

  const takeText = () => {
    const field = fieldRef.current;
    if (!field) return;
    const text = field.value.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ''); // eslint-disable-line no-control-regex
    field.value = '';
    field.style.opacity = '0';
    if (!text || !guardRef.current.typing()) return;
    termRef.current?.scrollToBottom();
    // Several lines at once (dictation, a snippet) are a paste: typed, each line break would be a ↩.
    send({ kind: text.includes('\n') ? 'paste' : 'text', text });
  };

  const down = useRef({ x: 0, y: 0 });
  const over = state.kind === 'over';
  const line = (
    <>
      {state.kind === 'live' && (
        <span
          data-rex-mode={typing ? 'typing' : 'watching'}
          style={{ ...chip, backgroundColor: typing ? ACCENT.base : SURFACE.raised, color: typing ? TEXT.onAccent : TEXT.raisedHint, fontWeight: 600 }}
        >
          {typing ? 'TYPING' : 'WATCHING'}
        </span>
      )}
      <span aria-live="polite" data-rex-line style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: hint || over || old ? STATE.warn.text : undefined }}>
        {over
          ? state.message
          : (hint ??
            (state.kind === 'opening' ? (
              'Connecting to Rex …'
            ) : old ? (
              'This picture may be old: Rex did not give a new one. CodeV goes on trying.'
            ) : typing ? (
              <>
                Your keys go to <b style={{ color: TEXT.primary }}>{title}</b> · ⌘. stops
              </>
            ) : (
              <>
                <b style={{ color: TEXT.primary }}>{title}</b> · click it or press ⌘↩ to type
              </>
            )))}
      </span>
      {typing && (
        <button style={button} onMouseDown={(e) => e.preventDefault()} onClick={stopTyping}>
          Stop
        </button>
      )}
      {over ? (
        <button style={button} onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      ) : (
        <button
          style={button}
          title="Draw it anew, when something looks wrong. ⌘+ and ⌘− change the size of the letters."
          aria-label="Draw anew"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => window.electronAPI.rexLiveRedraw(viewRef.current)}
        >
          ⟳
        </button>
      )}
    </>
  );
  return (
    <div style={{ width: '100%', height: '100%', backgroundColor: SURFACE.base }} data-rex-live={state.kind}>
      {slot && createPortal(line, slot)}
      <div
        ref={boxRef}
        data-rex-box
        onScroll={() => {
          if (ownScrollRef.current) ownScrollRef.current = false;
          else followRef.current = false;
        }}
        onMouseDown={(e) => {
          down.current = { x: e.clientX, y: e.clientY };
        }}
        onMouseUp={(e) => {
          // Selecting text is reading, not typing.
          const moved = Math.abs(e.clientX - down.current.x) + Math.abs(e.clientY - down.current.y) > 4;
          if (e.button === 0 && !moved && !termRef.current?.hasSelection()) startTyping();
          else fieldRef.current?.focus({ preventScroll: true });
        }}
        style={{
          height: '100%',
          // `clip` while all of it fits, since with `hidden` the text field can still move it.
          overflow: larger ? 'auto' : 'clip',
          position: 'relative',
          opacity: over ? 0.45 : 1,
          boxShadow: typing ? `inset 0 0 0 1px ${ACCENT.base}` : undefined,
        }}
      >
        <div ref={hostRef} style={{ position: 'relative', padding: '2px 4px', width: 'max-content' }} />
        <textarea
          ref={fieldRef}
          data-rex-field
          aria-label={title ? `Terminal ${title}` : 'Terminal'}
          // Watching: an input method could otherwise begin a word here that ends as typed text.
          readOnly={!typing}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          rows={1}
          onKeyDown={onKeyDown}
          onBlur={(e) => {
            // To the list or a button. The picture takes the focus for a moment at each click, and gives it back.
            if (e.relatedTarget !== termRef.current?.textarea) stopTyping();
          }}
          onInput={(e) => {
            const { inputType, isComposing } = e.nativeEvent as InputEvent;
            // ⌘Z and ⇧⌘Z bring back letters that were sent long ago.
            if (inputType?.startsWith('history')) e.currentTarget.value = '';
            else if (!isComposing) takeText();
          }}
          onCompositionStart={(e) => {
            if (guardRef.current.typing()) e.currentTarget.style.opacity = '1';
          }}
          onCompositionEnd={takeText}
          onPaste={(e) => {
            e.preventDefault();
            const text = e.clipboardData.getData('text/plain');
            if (!guardRef.current.typing()) say('Nothing was pasted: you are only watching.');
            else if (text) send({ kind: 'paste', text });
          }}
          style={{
            position: 'absolute',
            left: 4,
            top: 2,
            width: '40%',
            padding: 0,
            border: 'none',
            outline: 'none',
            resize: 'none',
            overflow: 'hidden',
            whiteSpace: 'pre',
            opacity: 0,
            pointerEvents: 'none',
            fontFamily: FONT_FAMILY,
            color: TEXT.bright,
            backgroundColor: SURFACE.base,
            zIndex: 5,
          }}
        />
      </div>
    </div>
  );
};

const pick = (e: React.KeyboardEvent) => ({
  key: e.key,
  code: e.code,
  repeat: e.repeat,
  metaKey: e.metaKey,
  ctrlKey: e.ctrlKey,
  altKey: e.altKey,
  shiftKey: e.shiftKey,
});
