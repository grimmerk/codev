/**
 * Did a reply take a forgotten draft along?
 *
 * A reply is pasted into the session's input box and submitted. Text that was
 * waiting there unsent goes out in front of it, as one message, and nothing
 * outside the terminal shows such a draft beforehand. The transcript shows it
 * afterwards: the message Claude got is longer than the reply. This module
 * finds that message and says what was in front (or behind).
 *
 * Reads only; no Electron imports.
 */
import { readTranscriptPage, readTranscriptTail, TranscriptItem } from './cli/transcript-pages';

/** Claude Code wraps a longer paste in a tag of its own when it records the message. */
const withoutPasteTags = (text: string): string => text.replace(/<\/?pasted_content\b[^>]*>/g, '');

/** Its characters without blanks: the box, the paste and the record break lines differently. */
const letters = (text: string): string => text.replace(/\s+/g, '');

/** The part of `text` up to its `count`th character that is no blank. */
const upTo = (text: string, count: number): number => {
  let i = 0;
  for (let n = 0; n < count && i < text.length; i++) if (!/\s/.test(text[i])) n++;
  return i;
};

/**
 * What `message` says beyond `reply`: '' when it is the reply alone, null when
 * it is another message. Pure.
 */
export const beyondReply = (message: string, reply: string): string | null => {
  const text = withoutPasteTags(message);
  const got = letters(text);
  const sent = letters(withoutPasteTags(reply));
  // Pasted behind the draft, so its last place in the message is the reply.
  const at = sent ? got.lastIndexOf(sent) : -1;
  if (at < 0) return null;
  const before = text.slice(0, upTo(text, at)).trim();
  const after = text.slice(upTo(text, at + sent.length)).trim();
  return [before, after].filter(Boolean).join(' … ');
};

/** The first thing the user said since the reply was sent: the reply, or it did not arrive yet. Pure. */
const firstSaid = (items: readonly TranscriptItem[], sentAt: number): string | null => {
  const said = items.find((i) => i.kind === 'user' && Date.parse(i.timestamp) >= sentAt);
  return said?.kind === 'user' ? said.text : null;
};

export interface WentAlongDeps {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** A session in the middle of a turn takes the message when a step ends. */
export const WATCH_MS = 90_000;
const QUICK_MS = 5_000;

/**
 * Waits until the transcript shows the reply sent at `sentAt` (epoch ms) and
 * returns what went along with it; '' when nothing did, null when the message
 * did not show up in time.
 */
export const whatWentAlong = async (file: string, reply: string, sentAt: number, deps: WentAlongDeps): Promise<string | null> => {
  let { items, end } = readTranscriptPage(file, { maxItems: 20, maxBytes: 1024 * 1024 });
  for (;;) {
    const said = firstSaid(items, sentAt);
    if (said !== null) return beyondReply(said, reply);
    const waited = deps.now() - sentAt;
    if (waited >= WATCH_MS) return null;
    await deps.sleep(waited < QUICK_MS ? 400 : 3000);
    const tail = readTranscriptTail(file, end);
    if (tail.reset) return null;
    ({ items, end } = tail);
  }
};
