/**
 * What was pasted into CodeV's reply boxes, per session.
 *
 * Claude Code marks a longer paste as `<pasted_content>`, and Claude treats
 * instructions in it with care: they may come from a web page, a mail, a log.
 * A reply typed in CodeV must not carry that mark, and text the person pasted
 * into CodeV must keep it. Only the box can tell the two apart, so it
 * remembers the pastes, and the reply says which they are
 * (`ReplyTarget.pasted`; `pasteParts` in session-reply.ts acts on it).
 *
 * Memory only, like the drafts (reply-drafts.ts). Nothing is forgotten when
 * the box is emptied: undo brings the text back.
 */
import type { ClipboardEvent, DragEvent } from 'react';

/** The newest pastes of one session. */
const KEEP = 20;
/** Shorter than any limit of Claude Code: typed or pasted, no terminal marks it. */
export const isLongPaste = (text: string): boolean => text.length > 400 || text.split('\n').length > 3;

/** A block as the box holds it, without blanks around it: those are easily edited away. */
const asInBox = (text: string): string => text.replace(/\r\n?/g, '\n').trim();

/** How many characters in a row make a piece of a block recognisable. */
const PIECE = 16;

/** Does `text` still hold a piece of `block`? Pure. */
export const sharesPiece = (text: string, block: string): boolean => {
  if (block.length < PIECE) return text.includes(block);
  const pieces = new Set<string>();
  for (let i = 0; i + PIECE <= text.length; i++) pieces.add(text.slice(i, i + PIECE));
  for (let i = 0; i + PIECE <= block.length; i++) if (pieces.has(block.slice(i, i + PIECE))) return true;
  return false;
};

export const createPastedStore = () => {
  const bySession = new Map<string, string[]>();
  return {
    add: (key: string, text: string): void => {
      const block = asInBox(text);
      if (!isLongPaste(block)) return;
      bySession.set(key, [...(bySession.get(key) ?? []).filter((b) => b !== block), block].slice(-KEEP));
    },
    /** What the reply of this box has to name; empty when nothing was pasted. */
    of: (key: string): string[] => bySession.get(key) ?? [],
    /** A reply went out and `left` stands in the box now: only what is in it still matters. */
    sent: (key: string, left: string): void => {
      const rest = (bySession.get(key) ?? []).filter((b) => sharesPiece(left, b));
      if (rest.length) bySession.set(key, rest);
      else bySession.delete(key);
    },
  };
};

export const pastedText = createPastedStore();

/** For a reply box: `<textarea {...rememberPastes(sessionId)} />`. */
export const rememberPastes = (key: string) => ({
  onPaste: (e: ClipboardEvent) => pastedText.add(key, e.clipboardData.getData('text/plain')),
  onDrop: (e: DragEvent) => pastedText.add(key, e.dataTransfer.getData('text/plain')),
});
