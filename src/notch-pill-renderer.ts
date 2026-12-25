/**
 * The notch pill's page (issue #118): draws what main sends, reports clicks
 * and whether the pointer is over the pill. Text only, never markup — titles
 * and the program's line come from transcripts and terminals.
 */
import { moveDots } from './dot-motion';
import { createHoverReport, type PillView, topLine, waitedFor } from './notch-pill';
import type { RequestCard } from './notch-pill-window';
import {
  buildAnswers,
  type Choice,
  currentRequest,
  foldedAfter,
  MAX_ANSWER_TEXT,
  noChoice,
  pickOption,
  type Question,
  QUESTION_TOOL,
  stepRequest,
  typeText,
  usedChoice,
} from './pill-question';

const hit = document.getElementById('hit') as HTMLDivElement;
const pill = document.getElementById('pill') as HTMLDivElement;
const list = document.getElementById('list') as HTMLDivElement;
const cards = document.getElementById('cards') as HTMLDivElement;

let view: PillView = { visible: false, label: '', items: [], more: 0 };
let requests: RequestCard[] = [];

const el = (tag: string, cls: string, text?: string): HTMLElement => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** "1:42" — how long until the request goes back to the terminal. */
const remaining = (expiresMs: number): string => {
  const s = Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * One pending request as a card, built once and kept while the request waits:
 * main republishes every few seconds, and a redraw must not lose the choices,
 * the text being typed, the keyboard or the scroll position. Text only — the
 * input is the model's.
 */
interface Card {
  root: HTMLElement;
  /** What changes while the card stays: its title, its place among the others. */
  update: (r: RequestCard) => void;
}
/**
 * A card that comes up by itself takes no decision for this long: Send and
 * Allow sit in the same corner, so the second click of a double click on one
 * card, or a click aimed at a card that has just gone, would hit the next.
 */
const SETTLE_MS = 500;
let settledAt = 0;

const built = new Map<string, Card>();
/** The request on screen, and the order (oldest first) it was chosen from. */
let current: string | null = null;
let order: string[] = [];
let folded = false;

const button = (cls: string, text: string, title = ''): HTMLButtonElement => {
  const b = el('button', cls, text) as HTMLButtonElement;
  if (title) b.title = title;
  return b;
};

/** The input of a permission request: what is approved, with every cut said. */
const permissionBody = (r: RequestCard): HTMLElement[] => {
  const out: HTMLElement[] = [];
  const summary = el('div', 'summary', r.preview.summary);
  summary.title = r.preview.summary;
  out.push(summary);
  if (r.preview.lines.length > 0) out.push(el('pre', 'input', r.preview.lines.join('\n')));
  const notes: string[] = [];
  if (r.preview.hiddenLines > 0) {
    notes.push(`… ${r.preview.hiddenLines} more line${r.preview.hiddenLines === 1 ? '' : 's'} not shown`);
  }
  if (r.preview.clipped) notes.push('long lines shortened (…)');
  if (notes.length) {
    out.push(el('div', 'note', notes.join(' · ') + " — the session's own prompt shows all of it"));
  }
  if (!r.canAllow) out.push(el('div', 'note', 'This one can only be answered in the session: Open'));
  return out;
};

/** The questions with their options and an own-text field; `changed` after every choice. */
const questionBody = (
  id: string,
  questions: Question[],
  choices: Choice[],
  changed: () => void,
  send: () => void,
): HTMLElement => {
  const box = el('div', 'questions');
  questions.forEach((q, n) => {
    const block = el('div', 'question');
    const line = el('div', 'ask');
    if (q.header) line.append(el('span', 'chip', q.header));
    line.append(document.createTextNode(q.question));
    block.append(line);
    if (q.multiSelect) block.append(el('div', 'note', 'Choose one or more'));
    const rows = q.options.map((o, i) => {
      const row = el('div', 'option');
      row.setAttribute('role', q.multiSelect ? 'checkbox' : 'radio');
      const words = el('div', 'words');
      words.append(el('div', 'label', o.label));
      if (o.description) words.append(el('div', 'description', o.description));
      row.append(el('span', 'mark'), words);
      row.addEventListener('click', () => {
        choices[n] = pickOption(q, choices[n], i);
        sync();
      });
      block.append(row);
      return row;
    });
    const own = document.createElement('textarea');
    own.className = 'own';
    own.rows = 1;
    own.maxLength = MAX_ANSWER_TEXT;
    own.placeholder = q.multiSelect ? 'Other: add your own text' : 'Other: type your own answer';
    own.title = '⌘↩ sends, Esc gives the keyboard back';
    // The pill never takes the keyboard by itself: only this click does.
    own.addEventListener('mousedown', () => window.electronAPI.notchPill.setKeyboard(true, id));
    own.addEventListener('input', () => {
      choices[n] = typeText(q, choices[n], own.value);
      sync();
    });
    own.addEventListener('keydown', (e) => {
      if (e.isComposing) return; // an input method is still choosing characters
      if (e.key === 'Escape') {
        own.blur();
      } else if (e.key === 'Enter' && e.metaKey) {
        e.preventDefault();
        send();
      }
    });
    block.append(own);
    if (q.hasPreviews) block.append(el('div', 'note', 'Its options have previews: Open shows them'));
    const sync = () => {
      rows.forEach((row, i) => {
        const on = choices[n].picked.includes(i);
        row.classList.toggle('on', on);
        row.setAttribute('aria-checked', String(on));
        (row.firstChild as HTMLElement).textContent = q.multiSelect ? (on ? '☑' : '☐') : on ? '◉' : '○';
      });
      if (own.value !== choices[n].text) own.value = choices[n].text;
      own.classList.toggle('on', usedChoice(q, choices[n]).text.trim() !== '');
      own.style.height = 'auto';
      if (own.scrollHeight > 0) own.style.height = `${Math.min(own.scrollHeight + 2, 90)}px`;
      changed();
    };
    sync();
    box.append(block);
  });
  return box;
};

const buildCard = (r: RequestCard): Card => {
  const root = el('div', 'card');
  const head = el('div', 'head');
  const left = el('span', 'left');
  left.title = 'Then only the terminal prompt is left';
  const place = el('span', 'place');
  const nav = el('span', 'nav');
  const step = (by: 1 | -1) => (e: Event) => {
    e.stopPropagation();
    current = stepRequest(order, current, by);
    draw();
    settledAt = 0; // the user asked for this card
  };
  const prev = button('step', '‹', 'The request before this one');
  const next = button('step', '›', 'The next request');
  prev.addEventListener('click', step(-1));
  next.addEventListener('click', step(1));
  nav.append(prev, place, next);
  nav.title = 'Requests waiting, oldest first';
  const who = el('span', 'who');
  head.append(who, el('span', 'tool', r.questions ? 'question' : r.toolName), nav, left);

  const actions = el('div', 'actions');
  const open = button(
    'open',
    'Open',
    'Switch to the session; its prompt stays open. A background session with no viewer: opens one in a new terminal tab',
  );
  open.addEventListener('click', (e) => {
    e.stopPropagation();
    window.electronAPI.notchPill.openRequest(r.sessionId);
  });
  const isQuestion = r.toolName === QUESTION_TOOL;
  const deny = isQuestion
    ? button('deny', 'Stop turn', 'Like Esc in the terminal: the question goes away and the session stops and waits for you')
    : button('deny', 'Deny', 'The session is told no, and goes on');
  const buttons = [deny];
  let sent = false;
  let ready = true;
  const refresh = () => {
    deny.disabled = sent;
    for (const b of buttons.slice(1)) b.disabled = sent || !ready;
  };
  const decide = (behavior: 'allow' | 'deny' | 'answer', choices?: Choice[]) => {
    if (sent || performance.now() < settledAt || (behavior !== 'deny' && !ready)) return;
    sent = true;
    refresh();
    window.electronAPI.notchPill.decide(r.id, r.sessionId, r.nonce, behavior, choices);
  };
  deny.addEventListener('click', (e) => {
    e.stopPropagation();
    decide('deny');
  });
  actions.append(open, el('span', 'spacer'), deny);

  const body: HTMLElement[] = [];
  if (r.questions) {
    const questions = r.questions;
    const choices = questions.map(noChoice);
    const used = () => questions.map((q, n) => usedChoice(q, choices[n]));
    const answer = () => decide('answer', used());
    const go = button('allow', 'Send', 'Send your answer to the session');
    go.addEventListener('click', (e) => {
      e.stopPropagation();
      answer();
    });
    buttons.push(go);
    actions.append(go);
    body.push(
      questionBody(
        r.id,
        questions,
        choices,
        () => {
          // The same rule main applies to what arrives.
          ready = buildAnswers(questions, used()) !== null;
          refresh();
        },
        answer,
      ),
    );
  } else {
    body.push(...permissionBody(r));
    if (r.canAllow) {
      const allow = button('allow', 'Allow');
      allow.addEventListener('click', (e) => {
        e.stopPropagation();
        decide('allow');
      });
      buttons.push(allow);
      actions.append(allow);
    }
  }
  root.append(head, ...body, actions);
  return {
    root,
    update: (now) => {
      // The session may not have been found yet when the card was built.
      who.textContent = now.title;
      // Republished although it was decided: main did not take it.
      sent = false;
      refresh();
      left.textContent = remaining(r.expiresMs);
      nav.classList.toggle('many', order.length > 1);
      place.textContent = `${order.indexOf(r.id) + 1} of ${order.length}`;
    },
  };
};

const drawCards = (): void => {
  const ids = requests.map((r) => r.id);
  current = currentRequest(order, current, ids);
  folded = foldedAfter(folded, order, ids);
  order = ids;
  for (const id of [...built.keys()]) if (!ids.includes(id)) built.delete(id);
  const r = folded ? undefined : requests.find((x) => x.id === current);
  if (!r) {
    cards.replaceChildren();
    return;
  }
  let card = built.get(r.id);
  if (!card) {
    card = buildCard(r);
    built.set(r.id, card);
  }
  card.update(r);
  // Taking the card out and putting it back would lose the keyboard and the scroll.
  if (cards.firstChild !== card.root) {
    cards.replaceChildren(card.root);
    settledAt = performance.now() + SETTLE_MS;
  }
};

const hover = createHoverReport((over) => window.electronAPI.notchPill.setInteractive(over));

/**
 * The pill never has the focus, so its dot moves whenever there is one. This
 * page is not told when its window is hidden (`backgroundThrottling` is off),
 * so without a dot there must be no timer.
 */
let stopDot: (() => void) | null = null;

const draw = (): void => {
  const asking = requests.length > 0;
  if (!view.visible && !asking) hover.hidden();
  const card = cards.firstChild;
  drawCards();
  // A text field that leaves the page fires no event of its own.
  if (cards.firstChild !== card) settleKeyboard();
  const label = topLine(view.label, requests);
  hit.classList.toggle('visible', view.visible || asking);
  pill.classList.toggle('visible', label !== '');
  hit.classList.toggle('has-cards', asking && !folded);
  pill.replaceChildren();
  list.replaceChildren();
  if (!label) {
    stopDot?.();
    stopDot = null;
  } else {
    stopDot ??= moveDots(document, { onlyInFront: false });
    // "● 2 need you · title": the dot blinks, the rest is plain text.
    const [dot, ...rest] = Array.from(label);
    const moving = el('span', 'dot', dot);
    moving.dataset.moves = 'waiting';
    pill.append(moving, document.createTextNode(rest.join('')));
    if (asking) pill.append(el('span', 'fold', folded ? ' ▸' : ' ▾'));
    pill.title = asking ? `${label} — click to ${folded ? 'show' : 'fold away'} the request` : label;
  }
  if (!view.visible) return;
  const now = Date.now();
  for (const item of view.items) {
    const row = el('div', 'row');
    row.dataset.sessionId = item.sessionId;
    const line = el('div', 'line');
    line.append(el('span', 'title', item.title), el('span', 'ago', waitedFor(item.since, now)));
    row.append(line);
    if (item.detail) row.append(el('div', 'detail', item.detail));
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      window.electronAPI.notchPill.open(item.sessionId);
    });
    list.append(row);
  }
  if (view.more > 0) list.append(el('div', 'more', `+${view.more} more`));
};

// The pill itself switches to the newest waiting session; while a request
// waits it folds the card away and back instead (the card has Open).
pill.addEventListener('click', () => {
  if (requests.length > 0) {
    folded = !folded;
    draw();
    return;
  }
  const first = view.items[0];
  if (first) window.electronAPI.notchPill.open(first.sessionId);
});

// Whenever no text field has the focus, the keyboard goes back: after Esc, a
// Tab, a click beside the field, its card going away. While the mouse button
// is down it waits for the release: giving the keyboard back takes the window
// off screen for a moment, and the click on Send would be lost.
let pressed = false;
const settleKeyboard = (): void => {
  setTimeout(() => {
    if (!pressed && !(document.activeElement instanceof HTMLTextAreaElement)) {
      window.electronAPI.notchPill.setKeyboard(false);
    }
  }, 0);
};
window.addEventListener('pointerdown', () => { pressed = true; }, true);
for (const end of ['pointerup', 'pointercancel']) {
  window.addEventListener(end, () => { pressed = false; settleKeyboard(); }, true);
}
document.addEventListener('focusout', settleKeyboard);
// The window can leave the screen between press and release.
window.addEventListener('blur', () => { pressed = false; });

// The window ignores the mouse except over the pill and its list; main
// needs to hear when the pointer arrives and leaves (moves are forwarded).
hit.addEventListener('mousemove', hover.move);
hit.addEventListener('mouseleave', hover.leave);

window.electronAPI.notchPill.onState((next: PillView) => {
  view = next;
  draw();
});

window.electronAPI.notchPill.onRequests((next: RequestCard[]) => {
  requests = Array.isArray(next) ? next : [];
  draw();
  syncCountdown();
});

// The countdown on a card: ticks only while a request is shown.
let countdown: ReturnType<typeof setInterval> | null = null;
const syncCountdown = (): void => {
  if (requests.length > 0 && !countdown) {
    countdown = setInterval(() => {
      const left = cards.querySelector('.left');
      const shown = requests.find((r) => r.id === current);
      if (left && shown) left.textContent = remaining(shown.expiresMs);
    }, 1000);
  } else if (requests.length === 0 && countdown) {
    clearInterval(countdown);
    countdown = null;
  }
};

window.electronAPI.notchPill.onPlacement((p: { notched: boolean }) => {
  document.body.classList.toggle('notched', !!p?.notched);
});

// The "waited for" times age while the list is open.
setInterval(() => {
  if (view.visible && hit.matches(':hover')) draw();
}, 15_000);
