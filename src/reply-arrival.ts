/**
 * Did a reply arrive? The one rule for every way a text goes into a session:
 * **it is sent when that session's transcript shows it.** Until then its draft
 * stays, and nobody says "Sent".
 *
 * Text is pasted into a terminal and Enter pressed, and both can go nowhere: in
 * the transcript view (`⌃O`) the keys are thrown away, in a search or a menu
 * the text stays in the input box, and after a lone `!` it runs as a shell
 * command. Neither the session's registration nor CodeV's hooks know these. A
 * message that did arrive is in the transcript within half a second, also in
 * the middle of a turn, where it is queued (measured with 2.1.358).
 *
 * The same look finds what went out in front of the reply: text that somebody
 * had left unsent in the input box is submitted with it, as one message.
 *
 * Reads only; no Electron imports.
 */
import * as fs from 'fs';

import { completeEnd, scanBackwardFrom } from './cli/transcript-pages';
import { piecesOfRecord, timeOfRecord } from './cli/transcript-record';
import { isLong, type Span } from './written-text';

/** Claude Code wraps a longer paste in a tag of its own when it records the message. */
const withoutPasteTags = (text: string): string => text.replace(/<\/?pasted_content\b[^>]*>/g, '');

/** Its characters without blanks: the box, the paste and the record break lines differently. */
const letters = (text: string): string => text.replace(/\s+/g, '');

/** A reply this short can be the end of another word: "ok" in "playbook". */
const SHORT = 8;

/**
 * What `message` says before `reply`: '' when it is the reply alone, null when
 * it does not end with it and so is another message. Pure.
 */
export const beforeReply = (message: string, reply: string): string | null => {
  const text = withoutPasteTags(message);
  const sent = letters(withoutPasteTags(reply));
  const got = letters(text);
  if (!sent || !got.endsWith(sent)) return null;
  let end = text.length;
  for (let n = sent.length; n > 0; end--) if (!/\s/.test(text[end - 1])) n--;
  if (sent.length < SHORT && /[a-z0-9]$/i.test(text.slice(0, end)) && /^[a-z0-9]/i.test(sent)) return null;
  return text.slice(0, end).trim();
};

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any;

/** Stands for a line that Claude wrote, or that ends a turn: only that it is there counts. */
const WROTE = 'wrote';

/** A record that can hold what the user sent; most lines cannot, and are not parsed. */
const parse = (line: Buffer, clipped: boolean): Json => {
  const text = clipped ? '' : line.toString('utf-8');
  if (/"type":"assistant"|"subtype":"turn_duration"/.test(text)) return { type: WROTE };
  if (!/"type":"user"|"type":"queue-operation"|"queued_command"|"local_command"/.test(text)) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** When it was sent: a queued message is recorded when a turn takes it. */
const sentAtOf = (r: Json): number => (typeof r.sentAtMs === 'number' ? r.sentAtMs : Date.parse(timeOfRecord(r)));

/** A text on its way: what was typed, and which parts of it came in at once (`ReplyTarget.foreign`). */
export interface SentText {
  text: string;
  foreign?: readonly Span[];
  /** Epoch ms, before its first byte was written. */
  sentAt: number;
}

export type Arrival =
  /**
   * `before`: what stood in the input box and went out in front of it; '' for nothing, or when that cannot be told.
   * `at`: when, epoch ms. `goneOn`: something happened since (Claude wrote, the person interrupted or said
   * something else, the queue was emptied), so the same words can be meant anew.
   */
  | { kind: 'arrived'; before: string; at?: number; goneOn?: boolean }
  /** The input box was in shell mode: it ran as a command, and is no message. */
  | { kind: 'ran' }
  /** The transcript was read to its end, and it is not there. */
  | { kind: 'not-seen' }
  | { kind: 'cannot-tell'; why: string };

/**
 * What `message` has in front of the reply; null when it is another message.
 * Claude Code records longer pastes behind the words around them, so a reply
 * with one is also known by its parts. Pure.
 */
const inFrontOf = (message: string, { text, foreign = [] }: SentText): string | null => {
  const before = beforeReply(message, text);
  if (before !== null || !foreign.some(([a, b]) => isLong(text.slice(a, b)))) return before;
  const cuts = [0, ...foreign.flat(), text.length];
  const parts = cuts.slice(1).map((to, i) => letters(withoutPasteTags(text.slice(cuts[i], to))));
  const got = letters(withoutPasteTags(message));
  return parts.every((part) => got.includes(part)) ? '' : null;
};

/** After a reply arrived: did anything happen that is not that reply being taken from the queue? Pure. */
const isNews = (r: Json, sent: SentText): boolean =>
  r.type === WROTE ||
  (r.type === 'queue-operation'
    ? r.operation !== 'enqueue' && r.operation !== 'dequeue'
    : piecesOfRecord(r).some((p) => p.type === 'interrupted' || (((p.type === 'said' && p.role === 'user') || p.type === 'command') && inFrontOf(p.text, sent) === null)));

/** What these records say about the reply; undefined: not a word. `other`: the person said something, but not this. Pure. */
const verdict = (records: readonly Json[], sent: SentText): Arrival | 'other' | undefined => {
  let other = false;
  const arrived = (i: number, before: string): Arrival => ({
    kind: 'arrived',
    before,
    at: sentAtOf(records[i]),
    goneOn: records.slice(i + 1).some((r) => isNews(r, sent)),
  });
  for (const [i, r] of records.entries()) {
    if (r.type === WROTE || !(sentAtOf(r) >= sent.sentAt)) continue;
    // Written the moment a message is queued behind a running turn. Others'
    // messages are queued too, so only one that holds the reply counts.
    if (r.type === 'queue-operation') {
      const before = r.operation === 'enqueue' && typeof r.content === 'string' && !FROM_OTHERS.test(withoutPasteTags(r.content)) ? inFrontOf(r.content, sent) : null;
      if (before !== null) return arrived(i, before);
      continue;
    }
    const said = piecesOfRecord(r).find((p) => (p.type === 'said' && p.role === 'user') || p.type === 'command');
    if (!said || !('text' in said)) continue;
    const before = inFrontOf(said.text, sent);
    if (before === null) other = true;
    else return said.type === 'command' && said.text.startsWith('!') && !sent.text.trimStart().startsWith('!') ? { kind: 'ran' } : arrived(i, before);
  }
  return other ? 'other' : undefined;
};

/** Messages of others, as Claude Code queues them: one that ends like a short reply is not that reply. */
const FROM_OTHERS = /^\s*(?:<[a-z-]+[\s>]|Another Claude session)/;

const LOOK_BACK_BYTES = 1024 * 1024;

/** What was written to `file` since the reply went out, oldest first. */
const recordsSince = (file: string, sentAt: number): Json[] => {
  const records: Json[] = [];
  const fd = fs.openSync(file, 'r');
  try {
    const to = completeEnd(fd, fs.fstatSync(fd).size);
    scanBackwardFrom(fd, to, (line, start, _length, clipped) => {
      const r = parse(line, clipped);
      if (r) records.unshift(r);
      // Not by the time of what Claude wrote: it can have begun before the reply, and be written down after it.
      return to - start >= LOOK_BACK_BYTES || (!!r && r.type !== WROTE && Date.parse(timeOfRecord(r)) < sentAt);
    });
  } finally {
    fs.closeSync(fd);
  }
  return records;
};

export interface ArrivalDeps {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** How long a message may take to show, on a quiet Mac. */
export const ARRIVAL_MS = 15_000;
const LOCATE_EVERY_MS = 1000;

/** The session's transcript; null when none was found (one that was never prompted has none before its first message). */
type Where = () => string | null;

/** Looks until the transcript shows the reply, for `limitMs`; 0 looks once. */
export const watchArrival = (where: Where, sent: SentText, limitMs: number, deps: ArrivalDeps): Promise<Arrival> =>
  watch(where, sent.sentAt, (records) => verdict(records, sent), limitMs, deps);

/**
 * The same for a message from another session (`codev session send`), which
 * carries an id of its own. Claude Code queues it at once, also for an idle
 * session; one in a bypass mode holds it back until its user accepts.
 */
export const watchMessage = (where: Where, messageId: string, sentAt: number, limitMs: number, deps: ArrivalDeps): Promise<Arrival> =>
  watch(where, sentAt, (records) => (records.some((r) => sentAtOf(r) >= sentAt && JSON.stringify(r).includes(messageId.slice(0, 8))) ? { kind: 'arrived', before: '' } : undefined), limitMs, deps);

const watch = async (
  where: Where,
  sentAt: number,
  look: (records: readonly Json[]) => Arrival | 'other' | undefined,
  limitMs: number,
  deps: ArrivalDeps,
): Promise<Arrival> => {
  const start = deps.now();
  let file: string | null = null;
  let locatedAt = -Infinity;
  let other = false;
  for (;;) {
    const at = deps.now();
    try {
      // Looking for the file can go through many folders.
      if (!file && at - locatedAt >= LOCATE_EVERY_MS) {
        file = where();
        locatedAt = at;
      }
      const said = file ? look(recordsSince(file, sentAt)) : undefined;
      if (said && said !== 'other') return said;
      other = said === 'other';
    } catch (err) {
      return { kind: 'cannot-tell', why: `its transcript could not be read (${(err as Error)?.message ?? String(err)})` };
    }
    const waited = at - start;
    if (waited >= limitMs) break;
    await deps.sleep(Math.min(limitMs - waited, waited < 2000 ? 150 : waited < 10_000 ? 500 : 1000));
  }
  if (!file) return { kind: 'cannot-tell', why: 'no transcript of it was found' };
  return other ? { kind: 'cannot-tell', why: 'its transcript shows a message since then, but not these words' } : { kind: 'not-seen' };
};
