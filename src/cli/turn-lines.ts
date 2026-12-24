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

/** "Working · 1m 20s · Bash yarn test". */
export const workingLine = (elapsedMs: number, step: string): string =>
  `Working · ${formatDuration(elapsedMs)}${step ? ` · ${step}` : ''}`;

const oneLine = (text: string): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 160 ? `${t.slice(0, 159)}…` : t;
};

/**
 * The newest thing a running turn did: its last tool call or progress message.
 * What others write into the turn meanwhile is not its step, and a reply is
 * not one either: it stands right above. The phone page has the same rule.
 */
export const newestStep = (items: readonly TranscriptItem[]): string => {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'note' || (item.kind === 'user' && item.midTurn)) continue;
    if (item.kind === 'tool') return oneLine(`${item.name} ${item.summary}`);
    return item.kind === 'assistant' && item.interim ? oneLine(item.text) : '';
  }
  return '';
};

/** Two turn ends with nothing shown between them read as one said twice: the later stays. */
export const withoutRepeatedEnds = (items: readonly TranscriptItem[]): TranscriptItem[] =>
  items.filter((item, i) => item.kind !== 'turn' || items[i + 1]?.kind !== 'turn');
