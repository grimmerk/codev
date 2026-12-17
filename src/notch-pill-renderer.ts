/**
 * The notch pill's page (issue #118): draws what main sends, reports clicks
 * and whether the pointer is over the pill. Text only, never markup — titles
 * and the program's line come from transcripts and terminals.
 */
import { type PillView, waitedFor } from './notch-pill';

const hit = document.getElementById('hit') as HTMLDivElement;
const pill = document.getElementById('pill') as HTMLDivElement;
const list = document.getElementById('list') as HTMLDivElement;

let view: PillView = { visible: false, label: '', items: [], more: 0 };

const el = (tag: string, cls: string, text?: string): HTMLElement => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const draw = (): void => {
  hit.classList.toggle('visible', view.visible);
  pill.replaceChildren();
  list.replaceChildren();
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

window.electronAPI.notchPill.onState((next: PillView) => {
  view = next;
  draw();
});

window.electronAPI.notchPill.onPlacement((p: { notched: boolean }) => {
  document.body.classList.toggle('notched', !!p?.notched);
});

// The "waited for" times age while the list is open.
setInterval(() => {
  if (view.visible && hit.matches(':hover')) draw();
}, 15_000);
