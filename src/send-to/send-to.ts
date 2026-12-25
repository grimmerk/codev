/**
 * "To…": selected text of one session, put into the reply draft of another
 * (docs/quote-reply-design.md, "To another session"). Pure parts: what is
 * written, which sessions the picker offers, and what it says about accounts.
 */
import type { Receiver } from '../multi-reply/multi-reply';

/** More than a quote may have: a whole message is a fair thing to hand over. */
export const MAX_SEND_TO_CHARS = 12_000;

export interface SendToSource {
  sessionId: string;
  title: string;
  accountLabel?: string;
}

const oneLine = (text: string, max: number): string => {
  const points = Array.from(text.replace(/\s+/g, ' ').replace(/"/g, "'").trim());
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : points.join('');
};

/**
 * The item for the draft, up to where the person's own words go. By title,
 * because that is the name by which a session finds another one.
 */
export const fromSession = (source: SendToSource, text: string): string => {
  const title = oneLine(source.title, 120);
  return `From ${title ? `the "${title}" session` : `session ${source.sessionId.slice(0, 8)}`}: "${text}" `;
};

export interface SendToTarget extends Receiver {
  running: boolean;
  /** Epoch ms of its last activity. */
  lastTimestamp: number;
}

/**
 * The sessions to offer: the last ones chosen, then the running ones, then
 * the rest, newest first in each. Every word of the query must stand in the
 * title, the folder or the account. The source is not offered. Pure.
 */
export const offered = (all: readonly SendToTarget[], query: string, recent: readonly string[], sourceId: string, max = 50): SendToTarget[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const seen = new Set<string>();
  const rank = (t: SendToTarget): number => {
    const at = recent.indexOf(t.sessionId);
    return at >= 0 ? at - recent.length : t.running ? 0 : 1;
  };
  return all
    .filter((t) => {
      const key = `${t.accountLabel ?? ''}/${t.sessionId}`;
      if (t.sessionId === sourceId || seen.has(key)) return false;
      seen.add(key);
      const text = `${t.title} ${t.project.split('/').pop()} ${t.accountLabel ?? ''}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => rank(a) - rank(b) || b.lastTimestamp - a.lastTimestamp)
    .slice(0, max);
};

/** Said when the text crosses to another account; null when it does not, or when one of them is not known. */
export const accountNote = (from: string | undefined, to: string | undefined): string | null =>
  from && to && from !== to ? `This quotes a session of the account “${from}”; this session belongs to “${to}”.` : null;

const RECENT_KEY = 'codev-send-to-recent';
const RECENT_MAX = 6;

export const readRecent = (storage: Pick<Storage, 'getItem'>): string[] => {
  try {
    const ids = JSON.parse(storage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
};

export const rememberRecent = (storage: Pick<Storage, 'getItem' | 'setItem'>, id: string): void => {
  try {
    storage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent(storage).filter((r) => r !== id)].slice(0, RECENT_MAX)));
  } catch {
    // Best effort, like the row density.
  }
};
