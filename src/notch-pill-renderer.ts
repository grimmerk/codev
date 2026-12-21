/**
 * The notch pill's page (issue #118): draws what main sends, reports clicks
 * and whether the pointer is over the pill. Text only, never markup — titles
 * and the program's line come from transcripts and terminals.
 */
import { type PillView, waitedFor } from './notch-pill';
import type { RequestCard } from './notch-pill-window';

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
 * The oldest pending permission request as a card: whose, which tool, the
 * input (shortening always said), Allow / Deny / Open. One card at a time;
 * the rest are counted. Text only — the input is the model's.
 */
/** The card's input scroll, kept across redraws of the same request. */
let scrolled: { id: string; top: number } | null = null;

const drawCards = (): void => {
  const oldInput = cards.querySelector('.input') as HTMLElement | null;
  if (oldInput && scrolled) scrolled.top = oldInput.scrollTop;
  cards.replaceChildren();
  const r = requests[0];
  if (!r) return;
  const card = el('div', 'card');
  const head = el('div', 'head');
  head.append(el('span', 'who', r.title), el('span', 'tool', r.toolName));
  const left = el('span', 'left', remaining(r.expiresMs));
  left.title = 'Then the terminal prompt decides';
  head.append(left);
  const summary = el('div', 'summary', r.preview.summary);
  summary.title = r.preview.summary;
  card.append(head, summary);
  if (r.preview.lines.length > 0) card.append(el('pre', 'input', r.preview.lines.join('\n')));
  const notes: string[] = [];
  if (r.preview.hiddenLines > 0) {
    notes.push(`… ${r.preview.hiddenLines} more line${r.preview.hiddenLines === 1 ? '' : 's'} not shown`);
  }
  if (r.preview.clipped) notes.push('long lines shortened (…)');
  if (notes.length) {
    card.append(el('div', 'note', notes.join(' · ') + " — the session's own prompt shows all of it"));
  }
  const actions = el('div', 'actions');
  const open = el('button', 'open', 'Open') as HTMLButtonElement;
  open.title =
    'Switch to the session; its prompt stays open. A background session with no viewer: copies its attach command';
  open.addEventListener('click', (e) => {
    e.stopPropagation();
    window.electronAPI.notchPill.openRequest(r.sessionId);
  });
  const deny = el('button', 'deny', 'Deny') as HTMLButtonElement;
  const allow = el('button', 'allow', 'Allow') as HTMLButtonElement;
  const send = (behavior: 'allow' | 'deny') => (e: Event) => {
    e.stopPropagation();
    deny.disabled = true;
    allow.disabled = true;
    window.electronAPI.notchPill.decide(r.id, r.sessionId, r.nonce, behavior);
  };
  deny.addEventListener('click', send('deny'));
  allow.addEventListener('click', send('allow'));
  actions.append(open, el('span', 'spacer'), deny, allow);
  card.append(actions);
  if (requests.length > 1) {
    card.append(el('div', 'note', `+${requests.length - 1} more waiting`));
  }
  cards.append(card);
  // The window republishes on its recheck: keep the reader's place in the
  // same request; a different request starts at the top.
  const input = card.querySelector('.input') as HTMLElement | null;
  if (scrolled?.id === r.id && input) input.scrollTop = scrolled.top;
  else scrolled = { id: r.id, top: 0 };
};

const draw = (): void => {
  hit.classList.toggle('visible', view.visible || requests.length > 0);
  pill.classList.toggle('visible', view.visible);
  hit.classList.toggle('has-cards', requests.length > 0);
  pill.replaceChildren();
  list.replaceChildren();
  drawCards();
  if (!view.visible) return;
  // "● 2 need you · title": the dot blinks, the rest is plain text.
  const [dot, ...rest] = Array.from(view.label);
  pill.append(el('span', 'dot', dot), document.createTextNode(rest.join('')));
  pill.title = view.label;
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

// The pill itself switches to the newest waiting session.
pill.addEventListener('click', () => {
  const first = view.items[0];
  if (first) window.electronAPI.notchPill.open(first.sessionId);
});

// The window ignores the mouse except over the pill and its list; main
// needs to hear when the pointer arrives and leaves (moves are forwarded).
hit.addEventListener('mouseenter', () => window.electronAPI.notchPill.setInteractive(true));
hit.addEventListener('mouseleave', () => window.electronAPI.notchPill.setInteractive(false));
// macOS 27 makes CodeV the active app on this mouse-down (pill-handback.ts):
// say whether the press switches to a session (Open, a row, the pill) or
// stays (Allow, Deny, the card), so main gives the front back only for the
// second kind.
hit.addEventListener('mousedown', (e) => {
  const t = e.target as Element | null;
  const opens = !!t?.closest('button.open, .row, #pill');
  window.electronAPI.notchPill.press(opens ? 'open' : 'stay');
});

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
      if (left && requests[0]) left.textContent = remaining(requests[0].expiresMs);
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
