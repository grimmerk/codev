/**
 * The words of the two lines under a conversation (SessionWork.tsx) and of
 * the phone page. Pure.
 */
import type { ShownWork } from '../session-work-service';
import { clockTime, formatDuration } from '../cli/turn-lines';

const isOpen = (w: Pick<ShownWork, 'state'>): boolean => w.state === 'running' || w.state === 'waiting';

/** "2 running, 12 finished, 1 failed". What runs is said also when it is only one; what never happened is not. */
export const workCounts = (work: readonly Pick<ShownWork, 'state'>[]): { running: string; rest: string } => {
  const n = (is: (w: Pick<ShownWork, 'state'>) => boolean) => work.filter(is).length;
  const said = (count: number, word: string): string[] => (count ? [`${count} ${word}`] : []);
  return {
    running: said(n(isOpen), 'running').join(''),
    rest: [
      ...said(n((w) => w.state === 'finished'), 'finished'),
      ...said(n((w) => w.state === 'failed'), 'failed'),
      ...said(n((w) => w.state === 'stopped' || w.state === 'unknown'), 'stopped'),
    ].join(', '),
  };
};

const time = (ms: number | null, now?: Date): string => (ms ? clockTime(new Date(ms).toISOString(), now) : '');

/** How it stands: a word, the time that belongs to it, and what else is known. */
export const stateOf = (w: ShownWork): { word: string; at: number | null; more: string } => {
  const at = w.startedAt;
  switch (w.state) {
    case 'running':
      return { word: at ? 'since' : 'running', at, more: '' };
    case 'waiting':
      return { word: `waits for work of its own${at ? ' · since' : ''}`, at, more: '' };
    case 'unknown':
      return { word: `its session closed before it ended${at ? ' · began' : ''}`, at, more: '' };
    default:
      return { word: w.state, at: w.endedAt, more: w.why };
  }
};

/** "since 02:38", "finished 02:20", "failed 02:20 · exit code 1". The phone page puts the same together in its own clock. */
export const stateWords = (w: ShownWork, now?: Date): string => {
  const { word, at, more } = stateOf(w);
  return [`${word} ${time(at, now)}`.trim(), more].filter(Boolean).join(' · ');
};

/** What a running one did last, and when; '' when nothing is known. */
export const lastWords = (w: ShownWork, now?: Date): string => {
  if (!w.last) return '';
  const at = time(w.last.at, now);
  return [w.last.text || (w.kind === 'command' ? 'no output yet' : ''), at].filter(Boolean).join(' · ');
};

/** For a tooltip: how long its last run took. */
export const tookWords = (w: ShownWork): string =>
  w.startedAt && w.endedAt && !isOpen(w) ? `took ${formatDuration(w.endedAt - w.startedAt)}` : '';

/** The name of a thing that was handed over, without where it is. */
export const nameOf = (target: string): string => {
  if (!/^https?:/.test(target)) return target.split('/').filter(Boolean).pop() ?? target;
  const pull = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(target);
  if (pull) return `${pull[1]}#${pull[2]}`;
  return target.replace(/^https?:\/\//, '').replace(/^(claude\.ai\/(?:code\/)?(?:public\/)?artifacts?\/[\w-]{6})[\w-]*.*$/, '$1…');
};
