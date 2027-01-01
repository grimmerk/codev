/**
 * The words around a turn, the same in every view: what a running one is
 * doing and for how long, and how long a finished one took and when it was
 * done. Pure (no Electron, no React, no fs): the renderer, the phone page and
 * the CLI all use it.
 */
import type { TranscriptItem } from './transcript-pages';

/** "6 s", "1m 20s", "1h 5m". Self-contained: the phone page embeds its source. */
export const formatDuration = (ms: number): string => {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return s + ' s';
  if (s < 3600) return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
  return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
};

/** The time, with the date when it is not today; '' when unknown. */
export const clockTime = (iso: string, now: Date = new Date()): string => {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === now.toDateString()
    ? hm
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
};

/** "Worked for 6 s · done 18:40" */
export const turnEndLine = (durationMs: number, at: string, now?: Date): string => {
  const done = clockTime(at, now);
  return `Worked for ${formatDuration(durationMs)}${done ? ` · done ${done}` : ''}`;
};

/**
 * "Working · 1m 20s · 14 tools · Bash 0:42 · yarn test": the turn, its calls
 * so far, and the one that runs now with its own time. The command comes last,
 * because it is what gets cut in a narrow window. Between two calls, `step`.
 *
 * The phone page embeds its source: nothing from outside may be named in it,
 * and it is given its own copy of `formatDuration` (a default is not evaluated
 * when the argument is there).
 */
export const workingLine = (
  turn: { startedAt: number; tools?: number; call?: { name: string; what: string; since: number } },
  step: string,
  now: number,
  duration: (ms: number) => string = formatDuration,
): string => {
  const parts = ['Working', duration(Math.max(0, now - turn.startedAt))];
  if (turn.tools) parts.push(turn.tools + (turn.tools === 1 ? ' tool' : ' tools'));
  if (turn.call) {
    const s = Math.max(0, Math.floor((now - turn.call.since) / 1000));
    const two = (n: number) => (n < 10 ? '0' : '') + n;
    const m = Math.floor(s / 60) % 60;
    parts.push(turn.call.name + ' ' + (s < 3600 ? m : Math.floor(s / 3600) + ':' + two(m)) + ':' + two(s % 60));
    if (turn.call.what) parts.push(turn.call.what);
  } else if (step) parts.push(step);
  return parts.join(' \u00b7 ');
};

const oneLine = (text: string): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 160 ? `${t.slice(0, 159)}…` : t;
};

/**
 * The newest thing a running turn did, for the time between two calls: its
 * last progress message, or its last tool call ("after Bash yarn test"). What
 * others write into the turn meanwhile is not its step, and a reply is not one
 * either: it stands right above. The phone page has the same rule.
 */
export const newestStep = (items: readonly TranscriptItem[]): string => {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'note' || (item.kind === 'user' && item.midTurn)) continue;
    if (item.kind === 'tool') return oneLine(`after ${item.name} ${item.summary}`);
    return item.kind === 'assistant' && item.interim ? oneLine(item.text) : '';
  }
  return '';
};

/** Two turn ends with nothing shown between them read as one said twice: the later stays. */
export const withoutRepeatedEnds = (items: readonly TranscriptItem[]): TranscriptItem[] =>
  items.filter((item, i) => item.kind !== 'turn' || items[i + 1]?.kind !== 'turn');
