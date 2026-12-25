/**
 * Did a reply take a forgotten draft along?
 *
 * A reply is pasted into the session's input box and submitted. Text that was
 * waiting there unsent goes out in front of it, as one message, and nothing
 * outside the terminal shows such a draft beforehand. The transcript shows it
 * afterwards: the message Claude got ends with the reply and begins with
 * something else. This module finds that message and says what it began with.
 *
 * Reads only; no Electron imports.
 */
import * as fs from 'fs';

import { completeEnd, scanBackwardFrom, scanForwardFrom } from './cli/transcript-pages';
import { piecesOfRecord, timeOfRecord } from './cli/transcript-record';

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

/** A record that can hold what the user sent; most lines cannot, and are not parsed. */
const parse = (line: Buffer, clipped: boolean): Json => {
  const text = clipped ? '' : line.toString('utf-8');
  if (!/"type":"user"|"queued_command"|"enqueue"|"local_command"/.test(text)) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** When it was sent: a queued message is recorded when a turn takes it. */
const sentAtOf = (r: Json): number => (typeof r.sentAtMs === 'number' ? r.sentAtMs : Date.parse(timeOfRecord(r)));

/**
 * What the records say about the reply sent at `sentAt`: what stood before
 * it, null when it cannot be told, undefined when its message is not there
 * yet. Pure.
 */
const verdict = (records: readonly Json[], reply: string, sentAt: number): string | null | undefined => {
  for (const r of records) {
    if (!(sentAtOf(r) >= sentAt)) continue;
    // Written the moment a message is queued behind a running turn. Others'
    // messages are queued too, so only one that holds the reply counts.
    if (r.type === 'queue-operation') {
      const before = r.operation === 'enqueue' && typeof r.content === 'string' ? beforeReply(r.content, reply) : null;
      if (before !== null) return before;
      continue;
    }
    const said = piecesOfRecord(r).find((p) => (p.type === 'said' && p.role === 'user') || p.type === 'command');
    // The first thing the user sent since then is the reply, or cannot be compared.
    if (said && 'text' in said) return beforeReply(said.text, reply);
  }
  return undefined;
};

export interface WentAlongDeps {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Without the queue's record, a session in the middle of a turn shows the message when a step ends. */
export const WATCH_MS = 90_000;
const QUICK_MS = 5_000;
const LOOK_BACK_BYTES = 1024 * 1024;

const withFile = <T,>(file: string, read: (fd: number, size: number) => T): T => {
  const fd = fs.openSync(file, 'r');
  try {
    return read(fd, fs.fstatSync(fd).size);
  } finally {
    fs.closeSync(fd);
  }
};

/**
 * Waits until the transcript shows the reply sent at `sentAt` (epoch ms) and
 * returns what went out in front of it; '' when nothing did, null when that
 * cannot be told.
 */
export const whatWentAlong = async (file: string, reply: string, sentAt: number, deps: WentAlongDeps): Promise<string | null> => {
  let records: Json[] = [];
  let end = withFile(file, (fd, size) => {
    const to = completeEnd(fd, size);
    scanBackwardFrom(fd, to, (line, start, _length, clipped) => {
      const r = parse(line, clipped);
      if (r) records.unshift(r);
      return to - start >= LOOK_BACK_BYTES || (!!r && Date.parse(timeOfRecord(r)) < sentAt);
    });
    return to;
  });
  for (;;) {
    const before = verdict(records, reply, sentAt);
    if (before !== undefined) return before;
    const waited = deps.now() - sentAt;
    if (waited >= WATCH_MS) return null;
    await deps.sleep(waited < QUICK_MS ? 400 : 3000);
    records = [];
    const next = withFile(file, (fd, size) =>
      // Shorter than before: another file by now.
      size < end ? null : scanForwardFrom(fd, end, size, (line, _start, _length, clipped) => {
        const r = parse(line, clipped);
        if (r) records.push(r);
      }),
    );
    if (next === null) return null;
    end = next;
  }
};
