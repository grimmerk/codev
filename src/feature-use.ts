/**
 * How often each feature is used, per day: `feature-use.json` in this
 * instance's store directory (Settings → General → **Count feature use**, off
 * by default). It answers one question, "is this worth keeping?", for the
 * person who uses CodeV, and nobody else ever sees it: the file stays on this
 * Mac, and nothing reads it but a person.
 *
 * Written: a day, a name from `FEATURES`, a number. A name can only come from
 * that list, so no title, path, prompt or search can end up in the file.
 * Deleting the file starts again. No Electron import.
 */
import { mutateStoreFile } from './atomic-json-store';

export const FEATURE_USE_FILENAME = 'feature-use.json';

/** What is counted. Add a name here, and `countUse(name)` where it happens. */
export const FEATURES = [
  'quote.text', // selected text put into a reply
  'quote.question', // an open question, or a choice, put into a reply
  'quote.all', // all open questions at once
  'quote.handover', // text of one session put into the reply of another
  'questions.unfold', // the list of open questions opened
  'conversation.open', // ⌘O
  'conversation.hit', // the conversation opened at a search hit
  'panel.session', // a session read in the side panel
  'reply.conversation', // a reply that was sent, by where it was typed
  'reply.panel',
  'reply.row',
  'reply.several', // one per message to several sessions
  'reply.phone',
  'waiting.open', // "Waiting for you"
  'reference.copy', // ⌃⌘I
  'palette.command',
] as const;
export type Feature = (typeof FEATURES)[number];

const isFeature = (name: unknown): name is Feature => (FEATURES as readonly unknown[]).includes(name);

/** `{ "2026-12-25": { "quote.text": 12 } }` */
export type FeatureUse = Record<string, Partial<Record<Feature, number>>>;

const KEEP_DAYS = 180;

/** Only days, known names and counts. Pure. */
export const normalizeUse = (raw: unknown): FeatureUse => {
  const out: FeatureUse = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [day, counts] of Object.entries(raw)) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || !counts || typeof counts !== 'object') continue;
    const known = Object.entries(counts).filter(([name, n]) => typeof n === 'number' && n > 0 && (isFeature(name) || /^[a-z]+\.[a-z]+$/.test(name)));
    if (known.length) out[day] = Object.fromEntries(known);
  }
  return out;
};

/** The day where the person is, not in Greenwich. */
const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

export interface FeatureUseDeps {
  file: () => string;
  isOn: () => boolean;
  now?: () => number;
  /** Runs `fn` a little later; the counts of a few seconds are one write. */
  later?: (fn: () => void) => void;
}

export const createFeatureUse = ({ file, isOn, now = Date.now, later = (fn) => void setTimeout(fn, 5000) }: FeatureUseDeps) => {
  const waiting = new Map<string, Map<Feature, number>>();
  let due = false;
  const flush = (): void => {
    due = false;
    if (!waiting.size) return;
    const counts = new Map(waiting);
    waiting.clear();
    if (!isOn()) return;
    try {
      // A file that cannot be read is left alone: these few counts are lost.
      mutateStoreFile(file(), normalizeUse, () => ({}), (use) => {
        for (const [day, names] of counts) for (const [name, n] of names) (use[day] ??= {})[name] = (use[day][name] ?? 0) + n;
        return Object.fromEntries(Object.entries(use).sort(([a], [b]) => (a < b ? -1 : 1)).slice(-KEEP_DAYS));
      });
    } catch (error) {
      console.error('[feature-use]', (error as Error).message);
    }
  };
  return {
    /** Any other name than those in `FEATURES` is dropped. */
    count: (name: unknown): void => {
      if (!isOn() || !isFeature(name)) return;
      const day = dayOf(now());
      const names = waiting.get(day) ?? new Map<Feature, number>();
      names.set(name, (names.get(name) ?? 0) + 1);
      waiting.set(day, names);
      if (due) return;
      due = true;
      later(flush);
    },
    flush,
  };
};
